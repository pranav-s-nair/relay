# Scheduling, and what the Hobby plan costs us

`plan.md` §1 flagged this as risk 1: **Vercel Cron on Hobby fires at most once a day, and
anywhere inside the scheduled hour.** The schedule this project wants has its busiest job running
every minute.

Note that the limit §1 describes has moved. The old per-account cap of two cron jobs on Hobby was
lifted — all plans now allow 100 per project. What has *not* changed is the frequency: on Hobby
the minimum interval is once per day, timing is only guaranteed within the hour, and schedules are
UTC. **Any expression that would fire more than once a day fails at deploy time**, so a `vercel.json`
carrying `* * * * *` does not deploy at all on Hobby — it is a build error, not a silent downgrade.

## What is deployed

All three jobs ship, each once a day, spread so they do not collide:

| Job | Schedule (UTC) | What it is for |
|---|---|---|
| `/api/cron/outbox` | `0 3 * * *` | The durability sweep. Anything stranded by a failed request-path drain is picked up here. |
| `/api/cron/reconcile` | `0 4 * * *` | Detects CRM divergence and quarantines it. Daily is a defensible cadence for this one anyway. |
| `/api/cron/signals` | `0 9 * * *` | Scans the tail for new signals. Daily is too slow to *demonstrate*, so the demo fires it by hand. |

Firing the signal scan on demand:

```
curl -H "Authorization: Bearer $CRON_SECRET" "$RELAY_BASE_URL/api/cron/signals?limit=25"
```

A caveat worth saying out loud rather than discovering live: the daily signal scan runs at 09:00
**UTC**, which is the middle of the night across the Americas. §10.4's quiet-hours rule will
correctly abstain for those partners. That is the guardrail working, but it means the unattended
scan on Hobby reaches only part of the base. On Pro, where the scan runs every five minutes, the
problem disappears.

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

Swap the schedules for the per-minute ones and nothing else changes:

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
