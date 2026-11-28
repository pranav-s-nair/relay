import type { EvidenceRef, Surface } from '@core/types';

/**
 * spec.md §5 — the surface parity rule: "no journey may be completable on one surface and not the
 * other. Rendering differs; capability does not."
 *
 * So both surfaces render from this one structure and must offer this exact action set. The
 * parity test compares the action ids produced by each renderer; it is not possible to add a
 * Slack-only action without failing it.
 */
export type PartnerActionId =
  | 'interested'
  | 'not_now'
  | 'not_my_account'
  | 'view_evidence'
  | 'confirm_registration'
  | 'edit_registration'
  | 'opt_out';

export interface PartnerAction {
  id: PartnerActionId;
  label: string;
  /** Email needs a URL; Slack needs a value. Both carry the same action id. */
  href?: string;
  value?: string;
  style?: 'primary' | 'default' | 'danger';
}

export interface PartnerMessage {
  kind: 'recommendation' | 'confirmation' | 'outcome' | 'answer';
  tenantId: string;
  partnerUserId: string;
  recommendationId?: string | null;
  registrationId?: string | null;
  headline: string;
  body: string[];
  evidence: Array<EvidenceRef & { label: string }>;
  actions: PartnerAction[];
  footer?: string;
}

export interface RenderedMessage {
  surface: Surface;
  /** What goes on the wire. Shape differs per surface; `actionIds` must not. */
  payload: Record<string, unknown>;
  actionIds: PartnerActionId[];
  plainText: string;
}

export interface SurfaceTransport {
  surface: Surface;
  send(rendered: RenderedMessage, target: { partnerUserId: string; address: string }): Promise<{ ok: boolean; ref?: string }>;
}
