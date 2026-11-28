import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * spec.md §6 J2 — signed, single-use action links, 7-day TTL, and no login wall ever.
 *
 * The signature covers the token id, the action and the expiry, so a link cannot be edited into a
 * different action or a longer life. Single use is enforced by `action_tokens.used_at` in the
 * database, not by the signature — a signature can be replayed, a row cannot.
 */
export const ACTION_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface ActionLinkClaims {
  tokenId: string;
  action: string;
  partnerUserId: string;
  expiresAt: number;
}

export function signActionLink(claims: ActionLinkClaims, secret: string): string {
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

export type VerifyResult =
  | { valid: true; claims: ActionLinkClaims }
  // Expiry is a distinct outcome from tampering, because the product responds differently:
  // an expired link offers a fresh one; a bad signature is simply refused.
  | { valid: false; reason: 'expired'; claims: ActionLinkClaims }
  | { valid: false; reason: 'malformed' | 'bad_signature' };

export function verifyActionLink(token: string, secret: string, now: Date): VerifyResult {
  const parts = token.split('.');
  if (parts.length !== 2) return { valid: false, reason: 'malformed' };
  const [payload, signature] = parts as [string, string];

  const expected = createHmac('sha256', secret).update(payload).digest('base64url');
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { valid: false, reason: 'bad_signature' };

  let claims: ActionLinkClaims;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as ActionLinkClaims;
  } catch {
    return { valid: false, reason: 'malformed' };
  }

  if (claims.expiresAt <= now.getTime()) return { valid: false, reason: 'expired', claims };
  return { valid: true, claims };
}

export function actionUrl(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/$/, '')}/a/${token}`;
}
