import type { SignalType } from '../types';

/**
 * spec.md §7 — the signal catalogue. "The Signal layer consumes; it does not invent."
 *
 * Each entry declares its source, its qualifying condition and the partner-side value it claims.
 * `implemented: true` means the detector runs against seeded CRM data; `false` means the signal is
 * pre-computed into the seed (plan.md §5 — S3–S6 prove breadth, S1/S2 carry P2). Which is which is
 * data, visible in the vendor app, so the demo discloses its own stubs.
 */
export interface SignalDefinition {
  id: SignalType;
  name: string;
  source: string;
  qualifyingCondition: string;
  partnerClaim: string;
  implemented: boolean;
}

export const SIGNAL_CATALOGUE: Record<SignalType, SignalDefinition> = {
  S1: {
    id: 'S1',
    name: 'Account overlap',
    source: 'Account-mapping data (Crossbeam-class), consumed not rebuilt',
    qualifyingCondition:
      'Partner holds a customer or open-opportunity relationship with an account the vendor is '
      + 'working, and the partner has no registration on it.',
    partnerClaim: 'You already have a relationship here and it is in play.',
    implemented: true,
  },
  S2: {
    id: 'S2',
    name: 'Renewal / expansion window',
    source: 'Vendor CRM',
    qualifyingCondition:
      'An account the partner is linked to has a renewal within 90 days and non-zero expansion headroom.',
    partnerClaim: 'Your account renews in 90 days and has expansion headroom.',
    implemented: true,
  },
  S3: {
    id: 'S3',
    name: 'Lookalike in territory',
    source: 'Vendor CRM closed-won + firmographics',
    qualifyingCondition: 'Account resembles the partner’s closed-won profile and sits in their region.',
    partnerClaim: 'This looks like the deals you already win.',
    implemented: false,
  },
  S4: {
    id: 'S4',
    name: 'Stalled registration',
    source: 'Relay',
    qualifyingCondition: 'A submitted registration has had no movement for 21 days.',
    partnerClaim: 'Your registration has had no movement in 21 days.',
    implemented: true,
  },
  S5: {
    id: 'S5',
    name: 'Displacement trigger',
    source: 'Vendor CRM + public signal',
    qualifyingCondition: 'An account in the partner’s patch became addressable.',
    partnerClaim: 'An account in your patch just became addressable.',
    implemented: false,
  },
  S6: {
    id: 'S6',
    name: 'Enablement gap',
    source: 'Relay usage',
    qualifyingCondition: 'Partner is entering a use case with no approved material behind it.',
    partnerClaim: 'You are entering a use case you have no material for.',
    implemented: false,
  },
};

export const STALL_DAYS = 21;
export const RENEWAL_WINDOW_DAYS = 90;
