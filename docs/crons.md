# Scheduling, and what the Hobby plan costs us

`plan.md` §1 flagged this as risk 1: **Vercel Cron on Hobby runs each job once a day, and allows
two of them.** The schedule this project wants is three jobs, the busiest every minute.

## What is deployed

`vercel.json` declares the two jobs that must not be skipped, daily:

| Job | Schedule | Why it is one of the two |
|---|---|---|
| `/api/cron/outbox` | `0 3 * * *` | The durability sweep. Anything stranded by a failed request-path drain is picked up here. |
| `/api/cron/reconcile` | `0 4 * * *` | Detects CRM divergence and quarantines it. Daily is a defensible cadence for this one anyway. |

`/api/cron/signals` is **not** scheduled. On Hobby it would get one run a day, which is worse than
useless for a demo — it would fire a batch of recommendations at 3am in the partner's timezone and
then abstain on quiet hours. It is triggered on demand instead:

```
curl -H "Authorization: Bearer $CRON_SECRET" "$RELAY_BASE_URL/api/cron/signals?limit=25"
```

## How delivery stays fast without a per-minute cron

The outbox is drained **opportunistically in the request path**, not only by cron. After a Slack
interaction, an email action or an inbound reply is handled, the route kicks a small bounded drain
inside `after()` — so it runs once the response has already gone back to Slack, and the 3-second
acknowledgement budget is untouched.

That keeps the architecture honest rather than working around it:

- The outbox is still the durable record of intent. Nothing writes to the CRM inline.
- The request-path drain is a **latency optimisation**, and it is allowed to fail.
- The daily cron is the **safety net**: anything the kick missed is swept up.
- Idempotency keys mean a row drained twice is a no-op, so the two paths cannot collide.

A reviewer asking "what happens if the kick fails?" gets a real answer: the row stays `pending`,
the sweep picks it up, and the CRM write still lands — late, but exactly once.

## On Pro

Swap `vercel.json` for the per-minute schedule and nothing else changes:

```json
{
  "crons": [
    { "path": "/api/cron/outbox", "schedule": "* * * * *" },
    { "path": "/api/cron/signals", "schedule": "*/5 * * * *" },
    { "path": "/api/cron/reconcile", "schedule": "*/15 * * * *" }
  ]
}
```

The request-path kick can stay — it only ever makes delivery sooner.
