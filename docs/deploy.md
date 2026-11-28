# Deploying Relay to Vercel

Written for the Hobby plan. Steps 1 and 3 onward are yours — they authenticate as you. Step 2 is
mine.

Vercel's dashboard moves its labels around, so the wording below may not match exactly. The
*order* is right, and each step says what you should end up with, so you can tell when it worked.

**Secrets are not in this file.** The two values are in the chat where they were generated, or
make your own with `openssl rand -base64 32`. Nothing secret belongs in a repo.

---

## Step 1 — Create an empty GitHub repo

Go to **github.com/new**:

- **Repository name:** `relay`
- **Visibility:** private is fine
- **Do not** tick "Add a README", a `.gitignore`, or a licence

Leave it empty. The push in step 2 carries all the files, and an initialising commit would collide
with it.

**Done when:** GitHub shows the "quick setup" page with the repo URL and no files.

---

## Step 2 — Push the code *(mine)*

Tell me the repo exists and I push it. This session has push rights on your account independently
of your browser, so nothing here depends on a browser sign-in.

**Done when:** refreshing the repo page shows the files and one commit.

---

## Step 3 — Import into Vercel

Go to **vercel.com/new**.

1. If this is the first time Vercel has seen your GitHub, it asks to install its GitHub app. Grant
   it access — either to all repos or just `relay`. **This one is deliberately yours to approve:**
   it gives Vercel read access to your code.
2. Pick `relay` from the list and click Import.
3. Framework should auto-detect as **Next.js**. Leave build command, output directory and install
   command alone — the defaults are correct.
4. Click **Deploy**.

**This first deploy is expected to fail**, and it should: with no database configured, `createDb`
throws `DATABASE_URL is not set…`. That is the guard doing its job rather than serving an empty
world. Carry on to step 4.

**Done when:** the project exists in your dashboard, even if the first build is red.

---

## Step 4 — Add Postgres

In the project, open the **Storage** tab → **Create Database** / Marketplace → **Neon**.

- The free plan is enough. **If any screen asks for a payment method or shows a charge, stop** —
  nothing in this build needs a paid tier.
- Connect it to the `relay` project, all environments.

The integration sets `DATABASE_URL` (and `DATABASE_URL_UNPOOLED`) on the project for you. Relay
reads `DATABASE_URL` and wants the pooled one, which is what the integration puts there.

**Done when:** Settings → Environment Variables lists `DATABASE_URL`.

---

## Step 5 — Add the three remaining variables

Settings → **Environment Variables**. Add each for **Production** (Preview too, if offered):

| Name | Value |
|---|---|
| `ACTION_LINK_SECRET` | the value from chat, or your own 32+ random bytes |
| `CRON_SECRET` | the value from chat, or your own |
| `RELAY_BASE_URL` | your deployment URL, e.g. `https://relay-xxxx.vercel.app` |

`RELAY_BASE_URL` is the origin that goes into the signed email action links, so it has to match the
real deployment or J2's links point nowhere. Everything else has a working default.

Nothing else is required. The Salesforce, Slack, email and LLM variables stay empty — Relay falls
back to its deterministic implementations and says so.

**Done when:** four variables are listed, counting `DATABASE_URL`.

---

## Step 6 — Redeploy

Deployments tab → the most recent one → **Redeploy**. The first build ran before the variables
existed, so it needs to run again with them.

**Done when:** the build is green.

---

## Step 7 — Seed the database, once

Nothing has created the tables or the world yet. From any terminal, with your secret in the
environment:

```bash
export CRON_SECRET='…the value from chat…'
export RELAY_URL='https://YOUR-DEPLOYMENT.vercel.app'

curl -X POST -H "Authorization: Bearer $CRON_SECRET" \
  "$RELAY_URL/api/admin/reset?scale=1"
```

It runs the migrations, builds the §12 world and returns the manifest — counts, the two demo
partners, the planted conflicts. Takes 10–30 seconds against a remote database.

This is also the T-30m step in the demo-day runbook. It is destructive and idempotent: run it
again whenever you want a clean world.

**Done when:** the response is JSON with `"ok": true` and a partner count around 412.

---

## Step 8 — Check it

Open `$RELAY_URL/activation`.

You should see the base, the tail and the dormant count — around 412 partners, 332 in the tail,
212 dormant. If those numbers are there, the deployment is live and seeded.

Then try `/registrations`, `/rules`, `/content` and `/audit`.

---

## What works on Hobby, and what doesn't

**Works:** the whole vendor app, the J1/J2 partner journeys end to end, conflict adjudication, the
guardrail demos, CRM writes through the outbox, the mock adapter.

**Doesn't:** unattended signal delivery within five minutes. On Hobby, cron fires at most once a
day and anywhere inside the scheduled hour, so `/api/cron/signals` runs daily at 09:00 UTC rather
than every five minutes. Fire it by hand instead:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" "$RELAY_URL/api/cron/signals?limit=25"
```

Partner *actions* are unaffected — Slack taps, email link clicks and inbound replies drain the
outbox in the request path, so the CRM write lands in seconds. See `docs/crons.md`.

If you upgrade to Pro, swap the three schedules in `vercel.json` for the per-minute ones in that
file and redeploy. Nothing else changes.

---

## If something goes wrong

| Symptom | Cause |
|---|---|
| Build fails: `DATABASE_URL is not set` | Step 4 hasn't run, or the variable isn't on Production |
| Build fails mentioning cron | A sub-daily schedule in `vercel.json`. Hobby rejects these at deploy time |
| `/activation` is empty, no error | Step 7 hasn't run |
| `/api/admin/reset` returns 401 | The `CRON_SECRET` in the header doesn't match the variable |
| `/api/admin/reset` returns 503 | `CRON_SECRET` isn't set at all — the endpoint refuses to exist without it |
| Email action links 404 | `RELAY_BASE_URL` doesn't match the deployment URL |
