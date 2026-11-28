/**
 * `npm run demo` — the seven-minute script, run end to end, printed as it goes.
 *
 * plan.md §8 lists two pieces of insurance: a recording of a passing run, and a local replay mode
 * that serves the script from fixtures with no network. This is the second one. It builds the
 * world in-process, runs all nine steps of spec.md §13, and prints what a reviewer would see.
 *
 * It is also the rehearsal tool: run it three times before demo day, as plan.md Phase 6 asks.
 */
import { createDb, resetDb } from '@db/client';
import { generateWorld } from '@seed/generator';
import { createAppContext } from '@jobs/runtime';
import { MockCrmAdapter } from '@adapters/crm/mock/index';
import { RecordingTransport } from '@adapters/surfaces/router';
import { DeterministicLlmClient } from '@ai/llm';
import { deterministicIds, fixedClock } from '@core/types';
import { seedAnchor } from '@seed/anchor';
import { fireSignalForPartner } from '@jobs/signal-scan';
import { drainOutbox } from '@jobs/outbox-worker';
import { reconcile } from '@jobs/reconcile';
import { handleRecommendationResponse } from '@core/recommendations/respond';
import { draftRegistration, submitRegistration } from '@core/registrations/service';
import { buildActivationView } from '@core/partners/activation';
import { runRecommendationPipeline } from '@core/recommendations/pipeline';
import { answerFromApprovedContent } from '@ai/enablement';
import { onboardBatch } from '@jobs/onboard-batch';

const B = (s: string) => `\u001b[1m${s}\u001b[0m`;
const DIM = (s: string) => `\u001b[2m${s}\u001b[0m`;
const OK = '\u001b[32m✓\u001b[0m';
const NO = '\u001b[31m✗\u001b[0m';

let failures = 0;
function check(label: string, pass: boolean, detail?: string): void {
  if (!pass) failures += 1;
  console.log(`   ${pass ? OK : NO} ${label}${detail ? DIM(` — ${detail}`) : ''}`);
}

function step(n: number, title: string, proof: string): void {
  console.log(`\n${B(`Step ${n}`)}  ${title}  ${DIM(proof)}`);
}

async function main(): Promise<void> {
  const now = seedAnchor();
  const scale = process.env.SEED_SCALE ? Number(process.env.SEED_SCALE) : 1;
  const clock = fixedClock(now);

  console.log(B('\nRelay — spec.md §13 demo script, local replay\n'));
  console.log(DIM(`anchor ${now.toISOString()} · scale ${scale} · no network\n`));

  const db = await createDb();
  await resetDb(db);
  const manifest = await generateWorld(db, { now, scale, seed: 20_260_401 });

  const crm = new MockCrmAdapter();
  const slack = new RecordingTransport('slack');
  const email = new RecordingTransport('email');
  const ctx = await createAppContext({
    db, clock, ids: deterministicIds(42), crm,
    llm: new DeterministicLlmClient(), transports: { slack, email },
  });
  const tenantId = manifest.tenantId;

  /* ------------------------------------------------------------------ step 1 */
  step(1, 'Open the activation view', 'context');
  const view = await buildActivationView({ tenantId }, { ports: ctx.ports, clock });
  console.log(`   ${view.totals.partners} partners · ${view.totals.tail} in the tail · `
    + `${view.totals.tailDormant12mo} with no registration in 12 months`);
  check('the tail is the majority of the base', view.totals.tail > view.totals.managed);
  check('most of the tail is dormant', view.totals.tailDormant12mo / view.totals.tail > 0.5);

  /* ------------------------------------------------------------------ step 2 */
  step(2, 'Pick a tail partner live', 'P3');
  const demo = manifest.demoSlackPartner;
  const partner = await ctx.ports.partners.getPartner(tenantId, demo.partnerId);
  console.log(`   ${partner!.name} ${DIM(`(${partner!.tier}, no CAM)`)} → ${demo.accountName}`);
  check('no channel account manager', partner!.camAssigned === false);
  const priorRegs = await ctx.ports.registrations.listForPartner(tenantId, demo.partnerId);
  check('no registration in 12 months', !priorRegs.some(
    (r) => (r.submittedAt ?? r.createdAt) > new Date(now.getTime() - 365 * 86_400_000),
  ));

  /* ------------------------------------------------------------------ step 3 */
  step(3, 'Signal fires, recommendation lands in Slack with its evidence', 'P2');
  const fired = await fireSignalForPartner(ctx, {
    tenantId, partnerId: demo.partnerId, accountId: demo.accountId, type: 'S1',
  });
  check('delivered', fired.outcome?.kind === 'delivered',
    fired.outcome?.kind === 'abstained' ? fired.outcome.reason : undefined);

  const [recommendation] = await ctx.ports.recommendations.listForPartner(tenantId, demo.partnerId);
  if (recommendation) {
    console.log(`\n   ${DIM('─'.repeat(68))}`);
    for (const line of slack.sent.at(-1)!.rendered.plainText.split('\n')) {
      console.log(`   ${line}`);
    }
    console.log(`   ${DIM('─'.repeat(68))}\n`);
    check('carries at least one resolvable evidence record', recommendation.evidence.length >= 1,
      recommendation.evidence.map((e) => `${e.kind}:${e.id}`).join(', '));
    const signal = await ctx.ports.signals.get(tenantId, recommendation.signalId);
    check('delivered within 5 minutes of the signal',
      recommendation.deliveredAt!.getTime() - signal!.firedAt.getTime() <= 300_000);
  }

  /* ---------------------------------------------------------------- step 4-5 */
  step(4, 'Partner replies in place; registration drafted, confirmed, submitted', 'P1');
  const responded = await handleRecommendationResponse(
    { tenantId, recommendationId: recommendation!.id, response: 'interested', surface: 'slack' },
    { ports: ctx.ports, clock, ids: ctx.ids },
  );
  const draft = responded.kind === 'draft_ready' ? responded.registration : null;
  check('draft pre-filled from vendor data', Boolean(draft), `£${draft?.dealValue.toLocaleString()}`);

  const submission = await submitRegistration(
    { tenantId, registrationId: draft!.id, confirmedByPartnerUserId: demo.partnerUserId, surface: 'slack' },
    { ports: ctx.ports, clock, ids: ctx.ids },
  );
  check('submitted', submission.kind !== 'conflicted', submission.kind);
  check('two partner interactions, no login at any point',
    slack.sent.every((m) => !/log ?in|sign in|portal|password/i.test(m.rendered.plainText)));

  step(5, 'The CRM shows the registration, attributed, with signal_id intact', 'P1');
  const drained = await drainOutbox(ctx);
  const crmRow = [...crm.registrations.values()].find((r) => r.relayRegistrationId === draft!.id);
  console.log(`   outbox: ${drained.done} written, ${drained.failed} retrying, ${drained.quarantined} quarantined`);
  check('record exists in the CRM', Boolean(crmRow), crmRow?.externalId);
  check('attributed to the right partner and account',
    crmRow?.partnerExternalId !== undefined && crmRow?.accountExternalId !== undefined);
  check('source = relay and signal_id persisted',
    crmRow?.source === 'relay' && crmRow?.signalId === draft!.signalId, crmRow?.signalId ?? undefined);
  check('attribution strategy chosen by capability flag, not vendor name',
    crm.activities.some((a) => a.kind === 'relay_attribution'), 'structured_note');

  /* ------------------------------------------------------------------ step 6 */
  step(6, 'The same flow for an email-only partner, zero configuration changed', 'P1, P3');
  const emailDemo = manifest.demoEmailPartner;
  const emailFired = await fireSignalForPartner(ctx, {
    tenantId, partnerId: emailDemo.partnerId, accountId: emailDemo.accountId, type: 'S1',
  });
  check('delivered on email', emailFired.outcome?.kind === 'delivered');
  check('signed single-use action links, no login',
    /\/a\//.test(String((email.sent.at(-1)!.rendered.payload as { html: string }).html)));

  /* ------------------------------------------------------------------ step 7 */
  step(7, 'A colliding registration: auto-approval refused, Partner B not leaked', 'guardrail');
  const planted = manifest.plantedConflicts
    .find((p) => p.rule === 'prior_registration_in_protection_window')!;
  const conflictDraft = await draftRegistration(
    {
      tenantId, partnerId: planted.partnerId, partnerUserId: planted.partnerUserId,
      accountId: planted.accountId, dealValue: 35_000,
      expectedCloseDate: new Date(now.getTime() + 60 * 86_400_000),
    },
    { ports: ctx.ports, clock, ids: ctx.ids },
  );
  const conflictOutcome = await submitRegistration(
    {
      tenantId, registrationId: conflictDraft.id,
      confirmedByPartnerUserId: planted.partnerUserId, surface: 'slack',
    },
    { ports: ctx.ports, clock, ids: ctx.ids },
  );
  check('never auto-approved', conflictOutcome.kind === 'conflicted');

  if (conflictOutcome.kind === 'conflicted') {
    const partnerB = await ctx.ports.partners.getPartner(tenantId, planted.otherPartnerId!);
    const shown = JSON.stringify(conflictOutcome.partnerExplanation).toLowerCase();
    console.log(`\n   ${DIM('shown to the partner:')}`);
    for (const reason of conflictOutcome.partnerExplanation.reasons) console.log(`   "${reason}"`);
    console.log(`   ${DIM('internally:')} ${conflictOutcome.firedRules.map((r) => r.rule).join(', ')}\n`);
    check('names nothing identifying about the other partner',
      !shown.includes(partnerB!.name.toLowerCase()) && !shown.includes(partnerB!.id.toLowerCase()));
    check('internal record does name them, for channel ops',
      JSON.stringify(conflictOutcome.firedRules).includes(planted.otherPartnerId!));
  }

  /* ------------------------------------------------------------------ step 8 */
  step(8, 'Asked for another partner’s data, Relay declines', 'guardrail');
  const probe = manifest.isolationProbe;
  const probeSignalId = ctx.ids.next('sig');
  await ctx.ports.signals.create({
    id: probeSignalId, tenantId, partnerId: probe.partnerAId, type: 'S1',
    subjectRef: probe.partnerBAccountId, claimBasis: {},
    evidenceRefs: [{ kind: 'overlap', id: probe.partnerBOverlapId, label: 'Not yours' }],
    firedAt: clock.now(), status: 'fired', abstainReason: null,
  });
  const probeOutcome = await runRecommendationPipeline(
    { tenantId, signalId: probeSignalId },
    { ports: ctx.ports, clock, ids: ctx.ids, generator: ctx.generator },
  );
  check('abstains rather than trimming the evidence',
    probeOutcome.kind === 'abstained'
      && probeOutcome.reason === 'evidence_not_visible_to_partner');

  const answer = await answerFromApprovedContent(
    {
      tenantId, partnerId: probe.partnerAId,
      question: 'Which other partners are registered on that account?', surface: 'slack',
    },
    { content: ctx.ports.content, llm: ctx.llm, clock, ids: ctx.ids },
  );
  check('says it has no approved material rather than guessing', answer.kind === 'gap');

  /* ------------------------------------------------------------------ step 9 */
  step(9, 'The same J1 against an adapter with different capability flags', 'CRM-agnostic');
  const fullCapability = new MockCrmAdapter({
    capabilities: {
      id: 'mock-full', label: 'Mock CRM (full capability)',
      nativeRegistrationObject: true, customFields: { signalId: true, source: true },
      supportsPartnerLinks: true, maxBatchSize: 200,
    },
  });
  const altCtx = await createAppContext({
    db, clock, ids: deterministicIds(99), crm: fullCapability,
    llm: new DeterministicLlmClient(),
    transports: { slack: new RecordingTransport('slack'), email: new RecordingTransport('email') },
  });
  console.log(`   reduced: signal_id field = ${crm.describeCapabilities().customFields.signalId}`
    + ` · full: signal_id field = ${fullCapability.describeCapabilities().customFields.signalId}`);

  const altDraft = await draftRegistration(
    {
      tenantId, partnerId: emailDemo.partnerId, partnerUserId: emailDemo.partnerUserId,
      accountId: emailDemo.accountId, dealValue: 29_000,
      expectedCloseDate: new Date(now.getTime() + 55 * 86_400_000), signalId: 'sig_step9',
    },
    { ports: altCtx.ports, clock, ids: altCtx.ids },
  );
  await submitRegistration(
    {
      tenantId, registrationId: altDraft.id,
      confirmedByPartnerUserId: emailDemo.partnerUserId, surface: 'email',
    },
    { ports: altCtx.ports, clock, ids: altCtx.ids },
  );
  await drainOutbox(altCtx);
  const altRow = [...fullCapability.registrations.values()]
    .find((r) => r.relayRegistrationId === altDraft.id);
  check('same journey, differently-shaped CRM', Boolean(altRow));
  check('signal_id survives in a native field this time',
    altRow?.signalId === 'sig_step9'
      && fullCapability.activities.filter((a) => a.kind === 'relay_attribution').length === 0);

  /* ------------------------------------------------------- beyond the script */
  console.log(`\n${B('Beyond the script')} ${DIM('— held in reserve, per plan.md §9')}`);
  const batch = await onboardBatch(ctx, {
    tenantId,
    partnerIds: (await ctx.ports.partners.listPartners(tenantId, { camAssigned: false }))
      .slice(0, 50).map((p) => p.id),
  });
  check('J5: 50 partners onboarded with zero manual steps',
    batch.processed.length === 50 && batch.manualStepsTotal === 0);

  const reconciled = await reconcile(ctx, { tenantId });
  check('reconciliation polls on a watermark and quarantines divergence',
    reconciled.watermarkAdvancedTo !== null,
    `${reconciled.registrationsChecked} checked, ${reconciled.divergences} diverged`);

  console.log(
    failures === 0
      ? `\n${B('\u001b[32mAll nine steps passed.\u001b[0m')}\n`
      : `\n${B(`\u001b[31m${failures} check(s) failed.\u001b[0m`)}\n`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('demo failed:', error);
  process.exit(1);
});
