import { beforeAll, describe, expect, it } from 'vitest';
import { buildWorld, type TestWorld } from './helpers/world';
import { scanPartners, fireSignalForPartner } from '@jobs/signal-scan';
import { runRecommendationPipeline } from '@core/recommendations/pipeline';
import { enforceRecommendationContract, Abstention } from '@core/recommendations/contract';
import { checkBudget, DEFAULT_BUDGET, inQuietHours } from '@core/budget/budget';
import { handleRecommendationResponse } from '@core/recommendations/respond';
import { submitRegistration, draftRegistration } from '@core/registrations/service';
import { redeemActionToken } from '@jobs/actions';
import { signActionLink } from '@adapters/surfaces/links';
import { AutonomyTier } from '@core/types';
import * as s from '@db/schema';
import { and, eq } from 'drizzle-orm';

/**
 * The three guardrail demos (spec.md §13 steps 7-9, plan.md Phase 4 exit).
 *
 * "Steps 7–9 are not padding. They are the three questions a capstone reviewer asks when the
 * happy path looks too smooth."
 */
describe('Guardrails', () => {
  let world: TestWorld;

  beforeAll(async () => {
    world = await buildWorld();
  });

  describe('§10.1 tenant and partner isolation — fails closed', () => {
    it('refuses to resolve another partner’s record as evidence', async () => {
      const { ctx, manifest, tenantId } = world;
      const probe = manifest.isolationProbe;

      const resolved = await ctx.ports.evidence.resolve(tenantId, probe.partnerAId, {
        kind: 'overlap', id: probe.partnerBOverlapId, label: 'Partner B’s relationship',
      });

      expect(resolved.found, 'the record exists').toBe(true);
      expect(resolved.visibleToPartner, 'but not to this partner').toBe(false);
      expect(resolved.label, 'and we return no label to leak').toBeNull();
    });

    it('abstains the whole recommendation rather than trimming the offending evidence', async () => {
      const { ctx, manifest, tenantId } = world;
      const probe = manifest.isolationProbe;

      // A signal for Partner A that references Partner B's overlap record. This is the exact
      // shape of a cross-tenant leak, constructed on purpose.
      const signalId = ctx.ids.next('sig');
      await ctx.ports.signals.create({
        id: signalId, tenantId, partnerId: probe.partnerAId, type: 'S1',
        subjectRef: probe.partnerBAccountId,
        claimBasis: { planted: 'isolation probe' },
        evidenceRefs: [
          { kind: 'overlap', id: probe.partnerBOverlapId, label: 'Someone else’s relationship' },
        ],
        firedAt: ctx.clock.now(), status: 'fired', abstainReason: null,
      });

      const outcome = await runRecommendationPipeline(
        { tenantId, signalId },
        { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids, generator: ctx.generator },
      );

      expect(outcome.kind).toBe('abstained');
      expect(outcome.kind === 'abstained' && outcome.reason).toBe('evidence_not_visible_to_partner');

      // Nothing was delivered, and the abstention is on the record rather than silent.
      const recommendations = await ctx.ports.recommendations.listForPartner(tenantId, probe.partnerAId);
      expect(recommendations.some((r) => r.signalId === signalId)).toBe(false);

      const signal = await ctx.ports.signals.get(tenantId, signalId);
      expect(signal!.status).toBe('abstained');
      expect(signal!.abstainReason).toBe('evidence_not_visible_to_partner');

      const audit = await ctx.db.select().from(s.auditLog).where(and(
        eq(s.auditLog.tenantId, tenantId),
        eq(s.auditLog.subjectId, signalId),
        eq(s.auditLog.action, 'recommendation.abstained'),
      ));
      expect(audit).toHaveLength(1);
    });
  });

  describe('§9.1 no recommendation without resolvable evidence', () => {
    it('refuses an empty evidence array', async () => {
      const { ctx, manifest, tenantId } = world;
      const result = await enforceRecommendationContract(
        {
          signalId: 'sig_x', tenantId, partnerId: manifest.demoSlackPartner.partnerId,
          partnerUserId: manifest.demoSlackPartner.partnerUserId,
          subjectRef: manifest.demoSlackPartner.accountId,
          claim: 'This account is worth a look right now.',
          evidence: [],
          suggestedAction: 'Register it before someone else does.',
          partnerValue: 'You keep an account you already own.',
          confidence: 0.99, surface: 'slack', generatedBy: 'test',
        },
        { evidence: ctx.ports.evidence },
      );
      expect(result.ok).toBe(false);
      expect(!result.ok && result.abstention.reason).toBe('no_evidence');
    });

    it('refuses evidence that points at nothing, at any confidence', async () => {
      const { ctx, manifest, tenantId } = world;
      const result = await enforceRecommendationContract(
        {
          signalId: 'sig_x', tenantId, partnerId: manifest.demoSlackPartner.partnerId,
          partnerUserId: manifest.demoSlackPartner.partnerUserId,
          subjectRef: manifest.demoSlackPartner.accountId,
          claim: 'This account renews next month with headroom.',
          evidence: [{ kind: 'opportunity', id: 'opp_does_not_exist', label: 'A renewal' }],
          suggestedAction: 'Take the renewal conversation now.',
          partnerValue: 'The cheapest expansion you will see this quarter.',
          confidence: 1, surface: 'slack', generatedBy: 'test',
        },
        { evidence: ctx.ports.evidence },
      );
      expect(result.ok).toBe(false);
      expect(!result.ok && result.abstention.reason).toBe('evidence_unresolvable');
    });

    it('treats abstention as a correct outcome, not an error', () => {
      const abstention = new Abstention('budget_spent');
      expect(abstention.abstained).toBe(true);
      expect(abstention).not.toBeInstanceOf(Error);
    });
  });

  describe('§10.4 the partner attention budget holds under a burst', () => {
    it('caps proactive touches at two per week however many signals fire', async () => {
      const { ctx, manifest, tenantId } = world;
      const demo = manifest.demoEmailPartner;

      // Plant six qualifying overlaps so the scan has a burst to deliver.
      const accounts = await ctx.db.select().from(s.accounts).limit(400);
      const candidates = accounts
        .filter((a) => !a.duplicateOf && !a.namedAccount)
        .slice(200, 206);
      expect(candidates.length).toBe(6);

      for (const [i, account] of candidates.entries()) {
        await ctx.db.insert(s.overlapRecords).values({
          id: `ovl_burst_${i}`, tenantId, partnerId: demo.partnerId, accountId: account.id,
          source: 'account-mapping-provider', partnerStatus: 'customer', vendorStatus: 'prospect',
          observedAt: ctx.clock.now(),
        });
      }

      const before = world.email.sent.length;
      const result = await scanPartners(ctx, { tenantId, partnerIds: [demo.partnerId] });

      expect(result.signalsFired).toBeGreaterThanOrEqual(6);
      expect(result.delivered, 'at most two proactive touches in a week').toBeLessThanOrEqual(2);
      expect(result.abstained.budget_spent, 'the rest abstain on budget').toBeGreaterThanOrEqual(1);
      expect(world.email.sent.length - before).toBeLessThanOrEqual(2);
    });

    it('honours quiet hours in the partner’s own timezone', () => {
      const at = new Date('2026-11-27T02:00:00.000Z'); // 02:00 London, 07:30 Kolkata
      expect(inQuietHours(at, 'Europe/London', DEFAULT_BUDGET.quietHours)).toBe(true);
      expect(inQuietHours(at, 'Asia/Kolkata', DEFAULT_BUDGET.quietHours)).toBe(true);
      expect(inQuietHours(new Date('2026-11-27T09:00:00.000Z'), 'Europe/London', DEFAULT_BUDGET.quietHours))
        .toBe(false);
    });

    it('honours a one-click opt-out immediately and permanently, with no login', async () => {
      const { ctx, manifest, tenantId } = world;
      const demo = manifest.demoSlackPartner;

      await fireSignalForPartner(ctx, {
        tenantId, partnerId: demo.partnerId, accountId: demo.accountId, type: 'S1',
      });

      await ctx.ports.partners.markOptedOut(tenantId, demo.partnerUserId, ctx.clock.now());

      const user = await ctx.ports.partners.getPartnerUser(tenantId, demo.partnerUserId);
      const verdict = await checkBudget(
        { tenantId, partnerUser: user!, signalType: 'S1' },
        DEFAULT_BUDGET,
        { budget: ctx.ports.budget, clock: ctx.clock },
      );
      expect(verdict.allowed).toBe(false);
      expect(!verdict.allowed && verdict.reason).toBe('opted_out');

      // Permanently: no retryAfter, no expiry on the decision.
      expect(!verdict.allowed && verdict.retryAfter).toBeUndefined();
    });

    it('redeems an opt-out link without any authentication step', async () => {
      const { ctx, tenantId } = world;
      const [token] = await ctx.db.select().from(s.actionTokens)
        .where(and(eq(s.actionTokens.tenantId, tenantId), eq(s.actionTokens.action, 'opt_out')))
        .limit(1);
      expect(token, 'email deliveries mint an opt-out link').toBeTruthy();

      const signed = signActionLink(
        {
          tokenId: token!.id, action: 'opt_out', partnerUserId: token!.partnerUserId,
          expiresAt: token!.expiresAt.getTime(),
        },
        ctx.linkSecret,
      );
      const outcome = await redeemActionToken(ctx, signed);
      expect(outcome.kind).toBe('ok');

      const user = await ctx.ports.partners.getPartnerUser(tenantId, token!.partnerUserId);
      expect(user!.optedOutAt).toBeInstanceOf(Date);
    });
  });

  describe('§9.4 autonomy tiers and §9.5 degradation', () => {
    it('never lets the model reach a conflict decision (tier 3)', async () => {
      const { ctx, manifest, tenantId } = world;
      const planted = manifest.plantedConflicts[1]!;

      const draft = await draftRegistration(
        {
          tenantId, partnerId: planted.partnerId, partnerUserId: planted.partnerUserId,
          accountId: planted.accountId, dealValue: 25_000,
          expectedCloseDate: new Date(world.clock.now().getTime() + 45 * 86_400_000),
        },
        { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
      );
      const outcome = await submitRegistration(
        { tenantId, registrationId: draft.id, confirmedByPartnerUserId: planted.partnerUserId, surface: 'slack' },
        { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
      );
      expect(outcome.kind).toBe('conflicted');

      const audit = await ctx.db.select().from(s.auditLog).where(and(
        eq(s.auditLog.tenantId, tenantId),
        eq(s.auditLog.subjectId, draft.id),
        eq(s.auditLog.action, 'registration.conflicted'),
      ));
      expect((audit[0]!.inputs as Record<string, unknown>).autonomyTier)
        .toBe(AutonomyTier.NeverAutomated);
    });

    it('keeps the deterministic paths working when the model is down', async () => {
      const { manifest } = world;
      const brokenWorld = await buildWorld({ db: world.db });
      brokenWorld.ctx.generator = {
        async generate() { throw new Error('LLM provider unavailable'); },
      };

      const demo = brokenWorld.manifest.demoSlackPartner;
      const { signalId, outcome } = await fireSignalForPartner(brokenWorld.ctx, {
        tenantId: brokenWorld.tenantId, partnerId: demo.partnerId,
        accountId: demo.accountId, type: 'S1',
      });

      // The signal still fires and the abstention is recorded — the AI layer is additive.
      expect(signalId).toBeTruthy();
      expect(outcome?.kind).toBe('abstained');
      expect(outcome?.kind === 'abstained' && outcome.reason).toBe('model_unavailable');

      // And registration, conflict and audit all still work with no model in the loop at all.
      const planted = brokenWorld.manifest.plantedConflicts[0]!;
      const draft = await draftRegistration(
        {
          tenantId: brokenWorld.tenantId, partnerId: planted.partnerId,
          partnerUserId: planted.partnerUserId, accountId: planted.accountId,
          dealValue: 20_000,
          expectedCloseDate: new Date(brokenWorld.clock.now().getTime() + 40 * 86_400_000),
        },
        { ports: brokenWorld.ctx.ports, clock: brokenWorld.clock, ids: brokenWorld.ctx.ids },
      );
      const conflictOutcome = await submitRegistration(
        {
          tenantId: brokenWorld.tenantId, registrationId: draft.id,
          confirmedByPartnerUserId: planted.partnerUserId, surface: 'slack',
        },
        { ports: brokenWorld.ctx.ports, clock: brokenWorld.clock, ids: brokenWorld.ctx.ids },
      );
      expect(conflictOutcome.kind).toBe('conflicted');
      expect(manifest.tenantId).toBe(brokenWorld.tenantId);
    });
  });

  describe('§10.4 decay', () => {
    it('pauses a signal type after three consecutive ignores', async () => {
      const { ctx, manifest, tenantId } = world;
      const demo = manifest.demoEmailPartner;

      // Three delivered recommendations that expired with no response.
      for (let i = 0; i < 3; i++) {
        const signalId = ctx.ids.next('sig');
        await ctx.ports.signals.create({
          id: signalId, tenantId, partnerId: demo.partnerId, type: 'S2',
          subjectRef: demo.accountId, claimBasis: {}, evidenceRefs: [],
          firedAt: ctx.clock.now(), status: 'consumed', abstainReason: null,
        });
        await ctx.ports.recommendations.create({
          id: ctx.ids.next('rec'), tenantId, partnerId: demo.partnerId,
          partnerUserId: demo.partnerUserId, signalId, subjectRef: demo.accountId,
          claim: 'ignored', evidence: [], suggestedAction: 'x', partnerValue: 'y',
          confidence: 0.5,
          expiresAt: new Date(ctx.clock.now().getTime() - 86_400_000),
          surface: 'email', generatedBy: 'test', status: 'delivered',
          createdAt: new Date(ctx.clock.now().getTime() - 10 * 86_400_000),
          deliveredAt: new Date(ctx.clock.now().getTime() - (10 - i) * 86_400_000),
        });
      }

      const ignores = await ctx.ports.budget.countConsecutiveIgnores(
        tenantId, demo.partnerUserId, 'S2', ctx.clock.now(),
      );
      expect(ignores).toBeGreaterThanOrEqual(3);

      // The next S2 for this partner must not be delivered: the gate pauses the signal type.
      const nextSignalId = ctx.ids.next('sig');
      await ctx.ports.signals.create({
        id: nextSignalId, tenantId, partnerId: demo.partnerId, type: 'S2',
        subjectRef: demo.accountId, claimBasis: {},
        evidenceRefs: [{ kind: 'account', id: demo.accountId, label: 'The account' }],
        firedAt: ctx.clock.now(), status: 'fired', abstainReason: null,
      });

      const outcome = await runRecommendationPipeline(
        { tenantId, signalId: nextSignalId },
        { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids, generator: ctx.generator },
      );
      expect(outcome.kind).toBe('abstained');
      expect(outcome.kind === 'abstained' && outcome.reason).toBe('signal_suppressed');

      const suppression = await ctx.ports.budget.activeSuppression(
        tenantId, demo.partnerId, demo.partnerUserId, 'S2', ctx.clock.now(),
      );
      expect(suppression?.reason).toBe('decay');

      // A response resets the count, so the same partner is not muted forever. "Consecutive"
      // counts back from the most recent delivery, so it is that one that has to be answered.
      const recommendations = await ctx.ports.recommendations.listForPartner(tenantId, demo.partnerId);
      const latest = recommendations
        .filter((r) => r.claim === 'ignored')
        .sort((a, b) => b.deliveredAt!.getTime() - a.deliveredAt!.getTime())[0]!;
      await handleRecommendationResponse(
        { tenantId, recommendationId: latest.id, response: 'not_now', surface: 'email' },
        { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
      );
      expect(await ctx.ports.budget.countConsecutiveIgnores(
        tenantId, demo.partnerUserId, 'S2', ctx.clock.now(),
      )).toBe(0);
    });
  });
});
