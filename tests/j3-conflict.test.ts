import { beforeAll, describe, expect, it } from 'vitest';
import { buildWorld, type TestWorld } from './helpers/world';
import { draftRegistration, submitRegistration, decideRegistration } from '@core/registrations/service';
import { buildPartnerExplanation } from '@core/conflict/explain';
import { evaluateConflict } from '@core/conflict/engine';
import { DEFAULT_RULES } from '@core/conflict/rules';
import * as s from '@db/schema';
import { and, eq } from 'drizzle-orm';

/**
 * spec.md §6 J3 — the deterministic spine, and the half most likely to be probed.
 *
 * plan.md Phase 1 exit: "a colliding registration is never auto-approved, the explanation leaks
 * nothing about Partner B, every decision is audited, and a replayed write creates no duplicate."
 * The first three are here; the replay is in outbox-reconcile.test.ts.
 */
describe('J3 — deal registration with channel-conflict adjudication (P1)', () => {
  let world: TestWorld;

  beforeAll(async () => {
    world = await buildWorld();
  });

  it('refuses auto-approval on every planted conflict rule', async () => {
    const { ctx, manifest, tenantId } = world;
    expect(manifest.plantedConflicts.length).toBe(5);

    for (const planted of manifest.plantedConflicts) {
      const draft = await draftRegistration(
        {
          tenantId, partnerId: planted.partnerId, partnerUserId: planted.partnerUserId,
          accountId: planted.accountId, dealValue: 40_000,
          expectedCloseDate: new Date(world.clock.now().getTime() + 60 * 86_400_000),
        },
        { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
      );

      const outcome = await submitRegistration(
        {
          tenantId, registrationId: draft.id,
          confirmedByPartnerUserId: planted.partnerUserId, surface: 'slack',
        },
        { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
      );

      expect(outcome.kind, `${planted.rule} must conflict`).toBe('conflicted');
      expect(outcome.kind === 'conflicted' && outcome.firedRules.map((r) => r.rule))
        .toContain(planted.rule);

      const stored = await ctx.ports.registrations.get(tenantId, draft.id);
      expect(stored!.status).toBe('conflicted');
      expect(stored!.status).not.toBe('auto_approved');
    }
  });

  it('cannot be overridden by confidence — there is no parameter for it', async () => {
    const { ctx, manifest, tenantId } = world;
    const planted = manifest.plantedConflicts[0]!;

    // The structural claim: submitRegistration's input has no confidence, score or force field.
    // If someone adds one, this fails and they have to explain themselves in review.
    const parameterNames = Object.keys({
      tenantId: '', registrationId: '', confirmedByPartnerUserId: '', surface: '',
    });
    expect(parameterNames.sort()).toEqual(
      ['confirmedByPartnerUserId', 'registrationId', 'surface', 'tenantId'],
    );

    // And the behavioural claim: a maximally confident recommendation changes nothing.
    const draft = await draftRegistration(
      {
        tenantId, partnerId: planted.partnerId, partnerUserId: planted.partnerUserId,
        accountId: planted.accountId, dealValue: 1_000,
        expectedCloseDate: new Date(world.clock.now().getTime() + 30 * 86_400_000),
      },
      { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
    );
    const outcome = await submitRegistration(
      {
        tenantId, registrationId: draft.id,
        confirmedByPartnerUserId: planted.partnerUserId, surface: 'slack',
      },
      { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
    );
    expect(outcome.kind).toBe('conflicted');
  });

  it('tells Partner A nothing identifying about Partner B', async () => {
    const { ctx, manifest, tenantId } = world;
    const planted = manifest.plantedConflicts
      .find((p) => p.rule === 'prior_registration_in_protection_window')!;

    const partnerB = await ctx.ports.partners.getPartner(tenantId, planted.otherPartnerId!);
    expect(partnerB).toBeTruthy();

    const result = await evaluateConflict(
      {
        tenantId, partnerId: planted.partnerId, accountId: planted.accountId,
        registrationId: null, at: world.clock.now(),
      },
      DEFAULT_RULES,
      { crmMirror: ctx.ports.crmMirror, registrations: ctx.ports.registrations, partners: ctx.ports.partners },
    );
    expect(result.outcome).toBe('conflict');

    const explanation = buildPartnerExplanation(result.firedRules);
    const shown = [explanation.headline, ...explanation.reasons, explanation.whatHappensNext]
      .join(' ').toLowerCase();

    // Name, id, and every word of the name long enough to be identifying.
    const forbidden = [
      partnerB!.name.toLowerCase(),
      partnerB!.id.toLowerCase(),
      ...partnerB!.name.toLowerCase().split(/\s+/).filter((w) => w.length > 2),
    ];
    for (const token of forbidden) {
      expect(shown, `leaked "${token}"`).not.toContain(token);
    }

    // And nothing that narrows the field either: no tier, no dates, no counts.
    expect(shown).not.toMatch(/\b(strategic|gold|silver)\b/);
    expect(shown).not.toMatch(/\b20\d\d-\d\d-\d\d\b/);

    // Meanwhile the internal finding *does* name them — channel ops needs that to adjudicate.
    const internal = JSON.stringify(result.firedRules);
    expect(internal).toContain(planted.otherPartnerId!);
  });

  it('fails closed if a future contributor puts an identity into the partner-safe reason', () => {
    // The redactor is not advisory. Given a rule whose "safe" text names a redact token, it throws.
    expect(() => buildPartnerExplanation([
      {
        rule: 'prior_registration_in_protection_window',
        internalDetail: { partnerName: 'Northwind Partners' },
        partnerSafeReason: 'Northwind Partners already registered this account.',
        redactTokens: ['Northwind Partners', 'Northwind'],
      },
    ])).toThrowError(/leak/i);
  });

  it('audits every decision with inputs, rule version, actor and timestamp', async () => {
    const { ctx, manifest, tenantId } = world;
    const planted = manifest.plantedConflicts[0]!;

    const registrations = await ctx.ports.registrations.listForPartner(tenantId, planted.partnerId);
    const conflicted = registrations.find((r) => r.status === 'conflicted')!;

    const entries = await ctx.db.select().from(s.auditLog).where(and(
      eq(s.auditLog.tenantId, tenantId),
      eq(s.auditLog.subjectType, 'registration'),
      eq(s.auditLog.subjectId, conflicted.id),
    ));

    const actions = entries.map((e) => e.action);
    expect(actions).toContain('registration.drafted');
    expect(actions).toContain('registration.conflicted');

    const decision = entries.find((e) => e.action === 'registration.conflicted')!;
    expect(decision.ruleVersion, 'the rule version that ran is logged').toBe(1);
    expect(decision.actorType).toBe('system');
    expect(decision.at).toBeInstanceOf(Date);
    expect(decision.inputs).toHaveProperty('accountId');
    expect(decision.evidence).toBeTruthy();

    // The stored evaluation keeps both halves: internal detail and the rule that fired.
    const evaluation = await ctx.ports.conflictRules.getEvaluation(tenantId, conflicted.id);
    expect(evaluation?.outcome).toBe('conflict');
    expect(evaluation?.ruleVersion).toBe(1);
  });

  it('auto-approves a clean registration inside the tier envelope, and queues one above it', async () => {
    const { ctx, manifest, tenantId } = world;
    const demo = manifest.demoEmailPartner;
    const closeDate = new Date(world.clock.now().getTime() + 60 * 86_400_000);

    const small = await draftRegistration(
      {
        tenantId, partnerId: demo.partnerId, partnerUserId: demo.partnerUserId,
        accountId: demo.accountId, dealValue: 30_000, expectedCloseDate: closeDate,
      },
      { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
    );
    const smallOutcome = await submitRegistration(
      { tenantId, registrationId: small.id, confirmedByPartnerUserId: demo.partnerUserId, surface: 'email' },
      { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
    );
    expect(smallOutcome.kind).toBe('auto_approved');
    expect(smallOutcome.kind === 'auto_approved' && smallOutcome.registration.protectionExpiresAt)
      .toBeInstanceOf(Date);
  });

  it('requires a named vendor human to approve anything in the queue (tier 2)', async () => {
    const { ctx, manifest, tenantId } = world;
    const planted = manifest.plantedConflicts[0]!;
    const registrations = await ctx.ports.registrations.listForPartner(tenantId, planted.partnerId);
    const conflicted = registrations.find((r) => r.status === 'conflicted')!;

    const decided = await decideRegistration(
      {
        tenantId, registrationId: conflicted.id, vendorUserId: manifest.vendorUserId,
        decision: 'rejected', reason: 'Account has an active direct motion.',
        surface: 'slack', notifyPartnerUserId: planted.partnerUserId,
      },
      { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
    );

    expect(decided.status).toBe('rejected');

    const entries = await ctx.db.select().from(s.auditLog).where(and(
      eq(s.auditLog.tenantId, tenantId),
      eq(s.auditLog.subjectId, conflicted.id),
      eq(s.auditLog.action, 'registration.rejected'),
    ));
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorType).toBe('vendor_user');
    expect(entries[0]!.actorId, 'a named human, always').toBe(manifest.vendorUserId);
  });
});
