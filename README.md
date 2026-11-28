# Relay

An AI-native PRM. Off-portal partner activation for the long tail of a channel programme.

Built from `intent.md` → `spec.md` → `plan.md`. Where this README and those files disagree, they
are right and this is a bug.

```
npm install
npm run seed:reset     # builds the §12 world: 412 partners, 12,360 accounts, planted conflicts
npm run demo           # runs all nine steps of spec.md §13 and prints what a reviewer would see
npm test               # the acceptance tests, named for the journeys
npm run dev            # the vendor app on http://localhost:3000
```

`npm run demo` needs no network, no credentials and no database server. That is deliberate: it is
plan.md §8's local replay mode, and it is also how you rehearse.

---

## 1. What state this is in

**Phases 0–5 of `plan.md` are implemented and their acceptance tests pass.** Phase 6 (rehearsal,
freeze, recording) is a calendar activity, not code.

| | |
|---|---|
| Acceptance tests | 66 passing across 10 files — J1–J6, the guardrails, sync integrity, and §13 end to end |
| `npm run verify` | boundaries + typecheck + tests, green |
| `npm run build` | Next.js builds; 14 routes |
| Seed | full §12 world in ~8s, deterministic |

What is **not** done is everything that needs an account someone has to pay for or authorise:
a Vercel project, a Salesforce org, a Slack app in a second workspace, an email provider, and an
LLM key. Those are §5 below, with what each one unblocks.

---

## 2. What is real, what is stubbed

`plan.md` §5 is emphatic that this table has to be honest, and that a reviewer who finds an
undisclosed stub discounts everything else. So:

| Component | State | Notes |
|---|---|---|
| Conflict engine, audit log, outbox, reconciliation | **Real** | Phase 1 in full. No AI anywhere in it. |
| Registration lifecycle, autonomy tiers 0–2 | **Real** | Tier 3 is structurally unreachable — see §4. |
| Signals S1, S2, S4 | **Real** | Detectors run against the seeded CRM mirror. |
| Signals S3, S5, S6 | **Declared, not implemented** | Marked `implemented: false` in the catalogue and shown as *seeded* in the vendor app. The demo discloses its own stubs. |
| Recommendation contract: evidence, grounding, abstention | **Real** | Enforced in `/core`, not in a prompt. |
| Contact budget, decay, quiet hours, opt-out | **Real** | |
| Tenant/partner isolation | **Real** | Enforced in the evidence resolver; negative test is mandatory and passes. |
| Slack and email rendering, parity, signed links, inbound parsing | **Real** | Transport is pluggable; see below. |
| Vendor app (activation, queue, rules, content, audit) | **Real** | Next.js, reading real read models. |
| Zero-touch onboarding, J5 batch of 50 | **Real** | Reports `manualStepsRequired` so the claim is falsifiable. |
| CRM adapter contract + second adapter | **Real** | Mock adapter with deliberately different capability flags. |
| Salesforce adapter | **Written, not exercised** | Full JWT-bearer + REST implementation. Never run against a live org — no credentials in this environment. |
| Slack / email transports | **Written, not exercised** | Real HTTP clients. Tests and `npm run demo` use a recording transport. |
| LLM | **Interface real, hosted client written, not exercised** | `DeterministicLlmClient` runs offline. See §3. |
| Database | **Real Postgres** | PGlite locally and in tests; Neon in production. Same schema, same SQL, same constraints. |
| Vercel deployment | **Not done** | `vercel.json` has the cron schedule; nothing has been deployed. |

### The one that deserves a sentence of its own

**The LLM has never been called.** `HostedLlmClient` is a real OpenAI-compatible client and the
prompts in `ai/prompts.ts` are the real prompts, but every test and the demo run through
`DeterministicLlmClient`, which returns templated copy with no network.

That is less of a compromise than it sounds, and worth being able to explain: the guardrails this
product claims — evidence must resolve, grounding must be in scope, abstention is a valid output,
no cross-partner data — are all enforced in `/core`, *after* generation, against whatever the model
returned. The tests prove them by handing the contract a lying generator (`tests/j6` has one that
cites an asset it was never given; it gets discarded). Swapping in a real model changes the prose
and nothing else. Set `LLM_ENDPOINT`, `LLM_API_KEY` and `LLM_MODEL` to find out.

---

## 3. Running it

| Command | What it does |
|---|---|
| `npm run seed:reset` | Drops and rebuilds the world; writes `seed/manifest.json` with the demo partners and planted conflicts |
| `npm run demo` | The nine steps of §13, printed, with pass/fail per claim |
| `npm test` | Acceptance tests |
| `npm run verify` | `check:boundaries` + `typecheck` + `test` — what CI runs |
| `npm run check:boundaries` | Fails if `/core` imports an adapter or names a CRM vendor |
| `npm run db:generate` | Regenerates migrations from the Drizzle schema and bundles them |
| `npm run dev` | Vendor app |

`SEED_SCALE=0.1 npm run seed:reset` for a small world. Tests use `0.06`.

---

## 4. How it is put together

```
/app        Next.js — vendor UI, Slack/email webhooks, cron entry points, the action page
/core       Domain. Pure. Imports nothing but /core, node builtins and zod.
/adapters   /crm (contract, salesforce, mock) /surfaces (slack, email, router) /store (Drizzle)
/ai         prompt assembly, generation, grounding checks, J6 enablement
/jobs       composition root, outbox worker, signal scan, reconciliation, batch onboarding
/seed       deterministic generator, fixtures, reset
/tests      acceptance tests named for spec.md journeys
```

Four decisions carry most of the weight:

**1. `/core` has no CRM port.** Core never calls an adapter. It writes an intent to the outbox and
`/jobs` drains it through the §8 interface. That is what makes "a function can die mid-flight"
survivable on a serverless host, and it is why `npm run check:boundaries` can be as strict as it is.

**2. Evidence is bound by the pipeline, never by the model.** The generator receives the evidence
set the signal produced and returns prose. Nothing it returns is read as an evidence reference.
Fabricated evidence is not caught downstream — it is unrepresentable.

**3. The conflict decision has no confidence parameter.** `submitRegistration` takes a tenant, a
registration, a confirming partner user and a surface. J3's "never auto-approved, under any
confidence score" is true because there is nothing to pass that could make it false. A test asserts
the parameter list.

**4. Partner-facing conflict text can only be built by a function that throws.**
`buildPartnerExplanation` assembles the explanation from `partnerSafeReason` alone and then scans
the result for every token the rule marked as identifying. If a future contributor puts a partner
name into the "safe" string, it throws in their face rather than shipping.

### Degradation by capability flag

`describeCapabilities()` is the whole CRM-agnosticism story. The mock adapter declares
`customFields.signalId: false`, so attribution degrades to a parseable activity note; Salesforce
declares `true`, so it goes in a custom field. The decision lives in one function
(`attributionStrategyFor`) and names no vendor. §13 step 9 runs the same journey against both and
asserts `signal_id` survives either way.

`subscribeChanges` declares `poll`, not `stream`, because the platform has no persistent
connection. That is the contract doing its job rather than a compromise — and it is a good answer
if a reviewer asks.

---

## 5. What each missing credential unblocks

| Set this | Unblocks | Effort |
|---|---|---|
| Vercel project + `DATABASE_URL` (Neon) | A live URL; the cron schedule in `vercel.json` starts running | An afternoon |
| `SALESFORCE_*` (Developer org, connected app, JWT cert) | §13 step 5 against a real CRM record. Needs `Deal_Registration__c` with `Relay_Registration_Id__c` (external id), `Relay_Signal_Id__c`, `Relay_Source__c`, `Relay_Idempotency_Key__c` | A day, mostly org setup |
| `SLACK_*` (app in a second workspace, HTTP mode) | Steps 3–4 in a real partner workspace | Half a day |
| `RESEND_API_KEY` + inbound webhook | Step 6 as real email | A few hours |
| `LLM_*` | Real generation. Nothing else changes | Minutes |

**Vercel Pro is still a hard requirement** for the reasons `plan.md` §1 gives: Hobby cron fires once
a day, which cannot produce "delivered within 5 minutes". The alternative is scheduling externally
from Inngest or QStash, which is `plan.md` §13 open item 2 and still undecided.

---

## 6. Deviations from the spec, and why

These are judgement calls I made rather than things the spec settled. Each is worth a look.

**§3's tail arithmetic does not close.** The table says 320 tail partners, 212 with nothing in 12
months, and 94 registrations in 12 months. 320 − 212 = 108 partners, and 108 partners cannot share
94 registrations without some of them being at zero. The seed honours the number the demo actually
shows on screen — §13 step 1's **212 dormant** — and gives the remaining partners 1–2 registrations
each. If the 94 matters more, change `targetDormant` in `seed/generator.ts` and the demo opens on a
different number.

**The partner base generates as 412, not 400.** 400 real partners plus 12 name variants, which are
the §12 "dozen partner-name variants" of deliberate dirt. They are separate rows because that is
what the dirt *is* — the same firm the data does not know is the same firm. The tail therefore
reads 332. Say that out loud if anyone asks; it is a better answer than a tidy 400.

**The tail auto-approve envelope is £120k, not the £50k I first wrote.** At £50k, almost every
seeded tail registration landed in the human queue, which makes the envelope decorative and defeats
P3 — a tail partner who cannot get an approval without a CAM is a tail partner who stops
registering. 120k auto-approves the ordinary case and still escalates the large ones. It is a
number for channel ops to argue with; it lives in `conflict_rule_versions`, not in code.

**Decay is applied at the delivery gate, not on a "not now" reply.** §10.4 counts consecutive
*ignores*. A partner who replies "not now" has told you the channel works. Treating that as an
ignore would mute your most responsive partners first.

**Enablement retrieval requires two content words, not one.** With a single-word threshold,
"who else is working this account?" retrieved *Working with the vendor channel team* and would have
been answered from it. J6's promise is that an unanswerable question produces a logged gap rather
than a plausible passage, so the bar for "we have material" has to be real.

**The seed anchors to 09:00 UTC today, not to `Date.now()`.** Phase 0 wants a byte-identical
world, but the world contains relative dates, so a wall-clock anchor differs between two resets a
minute apart. Anchoring to the start of the day makes resets identical within a day and keeps
"renews within 90 days" meaningful. `RELAY_DEMO_NOW` pins it absolutely for a rehearsal that has to
match a recording.

**The two scripted demo partners are pinned to Europe/London.** §10.4's quiet hours are real and
*will* abstain if the chosen partner is asleep. Pinning the two scripted partners means the demo
does not silently depend on which timezone the shuffle handed them. The rule still fires for
everyone else — which is exactly what you want a reviewer to be able to check.

**The `/core` purity rule bans CRM and infrastructure vendor names, not `slack` and `email`.**
§5 makes the two surfaces domain vocabulary — a partner user genuinely has a surface preference.
What core may not do is *talk* to Slack, which the import rule already prevents. §8's prohibition
is specifically on CRM vendor conditionals in core logic.

**Migrations are compiled into a TypeScript module.** Reading `.sql` off disk at runtime is a
serverless footgun: nothing imports the file, so the bundler does not trace it, and the first cold
start in production fails on a missing file. `npm run db:generate` regenerates both.

---

## 7. Deploying to Vercel

Relay runs on Vercel, but **not with the embedded database**. Vercel's filesystem is read-only
apart from `/tmp`, and `/tmp` is not shared between invocations — PGlite there hands every request
a fresh empty world. `assertDeployable()` turns that into a startup error rather than a mystery at
demo time, so a deploy without `DATABASE_URL` fails loudly.

### Steps

1. **Import the repo** into Vercel. Framework preset is detected (Next.js); leave build and output
   settings alone.
2. **Add Postgres.** Vercel's Marketplace Neon integration sets `DATABASE_URL` on the project for
   you. Any Postgres works — a plain connection string is all the app wants.
3. **Set the remaining environment variables** (Project → Settings → Environment Variables):

   | Variable | Required | Notes |
   |---|---|---|
   | `DATABASE_URL` | yes | Set by the Neon integration |
   | `ACTION_LINK_SECRET` | yes | Signs J2's action links. Any 32+ random bytes |
   | `CRON_SECRET` | yes | Guards the cron and admin endpoints |
   | `RELAY_BASE_URL` | yes | The deployment URL, e.g. `https://relay.vercel.app` |
   | `RELAY_TENANT_ID` | no | Defaults to `tenant_meridian` |
   | `SEED_SCALE` | no | `1` for the full §12 world |
   | `SALESFORCE_*`, `SLACK_*`, `RESEND_API_KEY`, `LLM_*` | no | Unset means the fallbacks in §2 |

4. **Deploy**, then **seed the database once**:

   ```
   curl -X POST -H "Authorization: Bearer $CRON_SECRET" \
     "$RELAY_BASE_URL/api/admin/reset?scale=1"
   ```

   It returns the seed manifest — counts, the two demo partners, the planted conflicts — which is
   the same thing `npm run seed:reset` prints locally. This is the runbook's T-30m reset.

   Alternatively, from a machine that can reach the database:
   `DATABASE_URL='postgres://…' npm run provision`.

5. Open `/activation`. If the numbers are there, the deployment is live.

### Scheduling

**On the Hobby plan, cron fires each job at most once a day, anywhere inside the scheduled hour.**
A `vercel.json` with a sub-daily expression fails at deploy time, so the committed one is daily.
The outbox is additionally drained in the request path, so delivery does not wait for a daily
tick. `docs/crons.md` has the design and the swap for Pro.

`plan.md` §1 called Vercel Pro a hard requirement for J1's "within 5 minutes". With the
request-path drain that is no longer strictly true for the *demo* path — a partner action writes
to the CRM within a second or two — but it remains true for **unattended** signal delivery, which
on Hobby only runs when `/api/cron/signals` is called by hand.

---

## 8. Where the spec lives in the code

| spec.md | Here |
|---|---|
| §6 J1 | `tests/j1-slack.test.ts` |
| §6 J2 | `tests/j2-email-parity.test.ts` |
| §6 J3 | `tests/j3-conflict.test.ts`, `core/conflict/` |
| §6 J4 | `tests/j4-activation.test.ts`, `core/partners/activation.ts` |
| §6 J5 | `tests/j5-zero-touch.test.ts`, `jobs/onboard-batch.ts` |
| §6 J6 | `tests/j6-enablement.test.ts`, `ai/enablement.ts` |
| §7 signals | `core/signals/` |
| §8 adapter contract | `adapters/crm/contract.ts`, `tests/outbox-reconcile.test.ts` |
| §9 AI contracts | `core/recommendations/`, `ai/` |
| §10 guardrails | `tests/guardrails.test.ts` |
| §11 vendor app | `app/(vendor)/` |
| §12 seed | `seed/` |
| §13 demo script | `tests/demo-script.test.ts`, `scripts/demo.ts` |

---

## 9. Still open

From `plan.md` §13, unchanged by this build:

1. **Capstone dates** — needed to fix the §11 timeline.
2. **Inngest vs QStash** — not needed yet: cron + the outbox covers everything built so far. It
   becomes a real decision the moment you want sub-minute delivery or Vercel Hobby.
3. **Second Slack workspace** — teammate's real one or a created demo workspace.
4. **Who owns the Vercel Pro account and the Salesforce org.**
5. **LLM provider and spend cap.** `HostedLlmClient` already caps tokens per call; the account-level
   cap is still a decision.

And one new one: **nobody has run this against a real Salesforce org.** The adapter is written to
the API and typed end to end, but "written correctly" and "works against a live org" are different
claims, and only the first one is true today.
