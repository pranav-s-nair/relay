/**
 * spec.md §8: "every outbound write carries a deterministic idempotency key. A replayed write
 * must not create a duplicate registration."
 *
 * Deterministic means derived from the thing being written, never from a clock or a counter.
 * The uniqueness is then enforced by a unique index in Postgres, not by application memory —
 * which is what makes it survive the function ending mid-flight (plan.md §1).
 */
export function registrationUpsertKey(registrationId: string, revision = 1): string {
  return `registration.upsert:${registrationId}:r${revision}`;
}

export function activityWriteKey(subjectType: string, subjectId: string, kind: string): string {
  return `activity.write:${subjectType}:${subjectId}:${kind}`;
}

export function deliveryKey(recommendationId: string, partnerUserId: string): string {
  return `delivery.send:${recommendationId}:${partnerUserId}`;
}
