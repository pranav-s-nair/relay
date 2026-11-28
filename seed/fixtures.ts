/** Name parts for the generated world. No real customer data (spec.md §12). */

export const PARTNER_PREFIXES = [
  'Northwind', 'Baytree', 'Harbour', 'Kestrel', 'Lattice', 'Ironwood', 'Clearhaven', 'Stonebridge',
  'Meridian Peak', 'Varga', 'Summit Row', 'Alder', 'Coppice', 'Drayton', 'Everlea', 'Falkirk',
  'Greylin', 'Hollis', 'Ingram', 'Juniper', 'Kettle', 'Larkspur', 'Mistral', 'Norbury', 'Orwell',
  'Pembroke', 'Quillon', 'Redfern', 'Saltmarsh', 'Thornbury', 'Upland', 'Vantage', 'Westgate',
  'Yarrow', 'Zephyr', 'Ashcroft', 'Brightwater', 'Cardinal', 'Dunmore', 'Eastvale',
];

export const PARTNER_SUFFIXES = [
  'Consulting', 'Partners', 'Technologies', 'Digital', 'Systems', 'Advisory', 'Group', 'Solutions',
  'Labs', 'Integration', 'Services', 'Collective',
];

export const ACCOUNT_PREFIXES = [
  'Aldermere', 'Belfort', 'Cromwell', 'Deverell', 'Eastbrook', 'Fairhaven', 'Glenmoor', 'Hartwell',
  'Inchcape', 'Jessop', 'Kinross', 'Langmere', 'Marchwood', 'Netherby', 'Oakhanger', 'Pevensey',
  'Quendon', 'Ravenhill', 'Sedgwick', 'Thurlow', 'Ulverton', 'Vellacott', 'Wendover', 'Xanthe',
  'Yelverton', 'Zennor', 'Amberley', 'Brackley', 'Calverton', 'Downside',
];

export const ACCOUNT_SUFFIXES = [
  'Holdings', 'Industries', 'Health', 'Logistics', 'Financial', 'Retail Group', 'Manufacturing',
  'Energy', 'Media', 'Foods', 'Insurance', 'Mobility', 'Education Trust', 'Analytics',
];

export const INDUSTRIES = [
  'Financial Services', 'Healthcare', 'Manufacturing', 'Retail', 'Logistics', 'Education',
  'Energy', 'Professional Services', 'Technology', 'Public Sector',
];

export const REGIONS = ['EMEA North', 'EMEA South', 'AMER East', 'AMER West', 'APAC', 'India'];

export const COUNTRIES = [
  'United Kingdom', 'Germany', 'France', 'Netherlands', 'United States', 'Canada',
  'India', 'Singapore', 'Australia', 'Spain',
];

export const TIMEZONES = [
  'Europe/London', 'Europe/Berlin', 'Europe/Paris', 'America/New_York', 'America/Los_Angeles',
  'Asia/Kolkata', 'Asia/Singapore', 'Australia/Sydney',
];

export const FIRST_NAMES = [
  'Amara', 'Ben', 'Carys', 'Dev', 'Elena', 'Farid', 'Greta', 'Hugo', 'Isla', 'Jonas', 'Kavya',
  'Liam', 'Maya', 'Niall', 'Oona', 'Priya', 'Quinn', 'Rohan', 'Saoirse', 'Tomas', 'Uma', 'Viktor',
  'Wren', 'Xiomara', 'Yusuf', 'Zara',
];

export const LAST_NAMES = [
  'Achebe', 'Bergman', 'Costa', 'Dubois', 'Eriksen', 'Ferreira', 'Grayson', 'Haugen', 'Iyer',
  'Jensen', 'Kowalski', 'Lindqvist', 'Moreau', 'Nakamura', 'Okafor', 'Pereira', 'Quintana',
  'Rasmussen', 'Silva', 'Tanaka', 'Ueda', 'Volkov', 'Whitfield', 'Yilmaz', 'Zhang',
];

export const CAM_NAMES = [
  'Dana Whitfield', 'Marcus Oyelaran', 'Siobhan Reilly', 'Tomas Bergman', 'Priya Raghunathan',
  'Elliot Vance',
];

export const OPPORTUNITY_STAGES = [
  'prospecting', 'qualification', 'proposal', 'negotiation', 'closed_won', 'closed_lost',
];

/**
 * The approved enablement corpus (spec.md §12 requires >= 40 assets).
 *
 * Deliberately *narrow*: it covers positioning, security, pricing mechanics and a few verticals,
 * and says nothing about roadmap, professional-services rates or competitor pricing. J6's content
 * gap is only demonstrable if there is something the corpus genuinely does not cover.
 */
export const ASSET_TOPICS: Array<{ title: string; topics: string[]; body: string }> = [
  { title: 'Platform overview for partners', topics: ['platform', 'overview', 'positioning'], body: 'The platform ingests operational data and returns scored workflows. Partners most often lead with the operations module, because it needs no data migration to show value.' },
  { title: 'Deal registration: how protection works', topics: ['registration', 'protection', 'programme'], body: 'A registration approved by the vendor protects the account for 90 days from the approval date. Protection covers the named account only, and does not extend to subsidiaries unless they are listed on the registration.' },
  { title: 'Margin bands by partner tier', topics: ['margin', 'pricing', 'programme', 'tier'], body: 'Registered partners earn a base margin band on a protected registration. Gold and Strategic tiers earn an uplift. Margin is calculated on net licence value and excludes professional services.' },
  { title: 'Security posture: data residency', topics: ['security', 'residency', 'compliance'], body: 'Customer data is processed in the region where the tenant is provisioned. Regions available are EU, US and APAC. Cross-region replication is opt-in and off by default.' },
  { title: 'Security posture: certifications', topics: ['security', 'certification', 'compliance'], body: 'The platform holds SOC 2 Type II and ISO 27001. Reports are available to partners under NDA through the vendor channel team.' },
  { title: 'Integration patterns: CRM', topics: ['integration', 'crm', 'technical'], body: 'The platform connects to major CRMs through a published adapter interface. Writes are queued and idempotent, so an outage delays a write but never duplicates it.' },
  { title: 'Integration patterns: identity', topics: ['integration', 'identity', 'sso', 'technical'], body: 'SAML and OIDC are both supported for single sign-on. SCIM provisioning is available on higher tiers.' },
  { title: 'Discovery questions that qualify', topics: ['discovery', 'sales', 'qualification'], body: 'The strongest qualifier is whether the prospect already has a named owner for the operational process. Where nobody owns it, deals stall regardless of budget.' },
  { title: 'Handling the build-versus-buy objection', topics: ['objection', 'sales', 'competition'], body: 'Prospects who propose building internally usually underestimate ongoing reconciliation work rather than initial build. Anchor on the second year, not the first.' },
  { title: 'Implementation timeline, typical', topics: ['implementation', 'services', 'delivery'], body: 'A standard implementation runs six to ten weeks. The longest pole is customer-side data access, not configuration.' },
  { title: 'Healthcare vertical brief', topics: ['healthcare', 'vertical', 'positioning'], body: 'Healthcare buyers lead with auditability. Lead with the audit log and the reversibility window rather than with automation volume.' },
  { title: 'Financial services vertical brief', topics: ['financial', 'services', 'vertical', 'positioning'], body: 'Financial services buyers require evidence of segregation of duties. The approval tiers map onto their existing controls.' },
  { title: 'Manufacturing vertical brief', topics: ['manufacturing', 'vertical', 'positioning'], body: 'Manufacturing buyers care about shop-floor latency and offline tolerance. Set expectations early on connectivity requirements.' },
  { title: 'Retail vertical brief', topics: ['retail', 'vertical', 'positioning'], body: 'Retail buyers evaluate during a seasonal freeze window. Plan the proof of value outside peak trading.' },
  { title: 'Public sector procurement notes', topics: ['public', 'sector', 'procurement'], body: 'Public sector purchases route through framework agreements. Confirm framework eligibility before investing in a bid.' },
  { title: 'What the platform does not do', topics: ['scope', 'limitations', 'positioning'], body: 'The platform is not a system of record and does not replace the CRM. It reads from the system of record and writes back decisions.' },
  { title: 'Partner support escalation path', topics: ['support', 'escalation', 'programme'], body: 'Partners raise issues through the channel team. Severity one issues are acknowledged within one hour during business hours in the tenant region.' },
  { title: 'Onboarding checklist for new partners', topics: ['onboarding', 'programme', 'enablement'], body: 'A new partner needs a signed agreement, a named technical contact and access to the shared enablement library. Nothing else is mandatory before the first registration.' },
  { title: 'Reference architecture: mid-market', topics: ['architecture', 'technical', 'midmarket'], body: 'Mid-market deployments run single-region with the standard connector set. No custom adapter work is typical.' },
  { title: 'Reference architecture: enterprise', topics: ['architecture', 'technical', 'enterprise'], body: 'Enterprise deployments add private networking and customer-managed keys. Expect a security review of four to six weeks.' },
  { title: 'Proof of value: how to scope one', topics: ['pov', 'pilot', 'sales'], body: 'Scope a proof of value to one process and one success metric agreed in writing. Open-ended pilots do not convert.' },
  { title: 'Commercial terms: contract length', topics: ['commercial', 'contract', 'pricing'], body: 'Standard term is twelve months with annual uplift capped at the published rate. Multi-year terms are available on request through the channel team.' },
  { title: 'Commercial terms: payment and invoicing', topics: ['commercial', 'invoicing', 'pricing'], body: 'Partners are invoiced on the resale model unless an agency arrangement is agreed in writing. Payment terms are thirty days from invoice.' },
  { title: 'Co-selling etiquette with vendor AEs', topics: ['coselling', 'programme', 'sales'], body: 'Where a registration is approved, the vendor account executive supports rather than leads. Escalate conflicts to channel operations, not to the account executive.' },
  { title: 'How conflict decisions are made', topics: ['conflict', 'registration', 'programme'], body: 'Conflict is decided by published deterministic rules, not by judgement calls. Partners can request the rule that applied to their registration.' },
  { title: 'Data the vendor shares with partners', topics: ['data', 'programme', 'privacy'], body: 'Partners see their own registrations, their own overlap records and the approved content library. Partners never see another partner’s records.' },
  { title: 'Migration from a competitor platform', topics: ['migration', 'competition', 'technical'], body: 'Migrations import historical configuration but not historical run data. Set expectations that reporting history starts at cutover.' },
  { title: 'Accessibility statement', topics: ['accessibility', 'compliance'], body: 'The product targets WCAG 2.1 AA. A current conformance report is available from the channel team.' },
  { title: 'Sandbox and demo environments', topics: ['sandbox', 'demo', 'enablement'], body: 'Partners get a persistent demo tenant with seeded data. Demo tenants reset monthly unless a reset is requested sooner.' },
  { title: 'Technical certification path', topics: ['certification', 'enablement', 'training'], body: 'There are two technical certifications: implementation and administration. Both are self-paced and free to registered partners.' },
  { title: 'Lead routing and response times', topics: ['leads', 'programme', 'routing'], body: 'Vendor-sourced leads routed to a partner expire after five business days without contact and return to the pool.' },
  { title: 'Marketing asset usage rules', topics: ['marketing', 'brand', 'programme'], body: 'Partners may co-brand approved assets. Editing claims or figures inside an approved asset removes approval.' },
  { title: 'Pricing mechanics: licence units', topics: ['pricing', 'licensing', 'commercial'], body: 'Licensing is per active workflow seat measured monthly. Inactive seats are not billed.' },
  { title: 'Renewal motion for partners', topics: ['renewal', 'programme', 'sales'], body: 'Partners holding the original registration lead the renewal by default. The vendor notifies the partner ninety days ahead.' },
  { title: 'Expansion plays that work', topics: ['expansion', 'sales', 'renewal'], body: 'The reliable expansion is a second process in the same department, not a second department. Buyers expand along ownership lines.' },
  { title: 'Common implementation pitfalls', topics: ['implementation', 'delivery', 'risk'], body: 'The most common failure is starting before data access is confirmed. Confirm credentials and scope in writing before kickoff.' },
  { title: 'Service level commitments', topics: ['sla', 'support', 'commercial'], body: 'The published availability commitment is 99.9 percent monthly, measured on the control plane.' },
  { title: 'Working with the vendor channel team', topics: ['programme', 'channel', 'support'], body: 'Channel operations owns rules, attribution and conflict. Channel account managers own relationships for managed partners only.' },
  { title: 'Reporting available to partners', topics: ['reporting', 'programme', 'data'], body: 'Partners see registration status, protection expiry and their own activation history. Vendor pipeline is not shared.' },
  { title: 'Glossary of programme terms', topics: ['glossary', 'programme', 'reference'], body: 'Registration, protection window, named account, tier, and uplift are defined in the partner agreement and used consistently across the programme.' },
  { title: 'Escalating a disputed registration', topics: ['conflict', 'escalation', 'programme'], body: 'A partner may ask channel operations to review a refused registration once. The review names the rule that applied, not the other party.' },
  { title: 'Territory and named account policy', topics: ['territory', 'named', 'programme'], body: 'A named account list is published annually and is not open for partner registration. The list is available from the channel team.' },
];
