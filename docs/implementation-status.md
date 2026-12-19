# Vertex Lumia implementation status

This is the delivery checklist for the [onboarding and AI agent design](onboarding-and-ai-agents.md). The design describes the intended end-to-end experience. The checklist records what the application currently supports and what still needs to be built.

## Implemented

| Area | Available in the application |
| --- | --- |
| Connections and mapping | Supported CRM and approved operations connections, system profiles, bounded samples, per-field controls, dictionary drafts and review, and cross-system mapping drafts. Cross-system mappings document candidate relationships. |
| Sub-industry guides | Freight forwarding includes a Markdown business guide, investigation instructions and source templates. Super admins can edit guide text and instructions or load the business guide from a Markdown file. Source dictionaries have their own editor. |
| Guide use in AI | Matching guide content is provided to dictionary drafting, cross-system mapping, bounded query planning and card research. Company evidence is required for claims about the company. |
| Card assessment and skills | The existing assessment checks for populated candidate fields on supported cards and has an approval gate for Play and Chat. A card's Skill tab shows its investigation instructions and the current approved company skill when available. |
| Summary | Base Company displays the seven historical opportunities and estimate inputs from its archived roadmap. Other companies see up to five active cards ordered by saved priority and whether evidence and a source were recorded. |

## Still to implement

| Area | Remaining work |
| --- | --- |
| Connection setup and masking | One entry point that starts onboarding after authorization, a default-on masking choice before the run, upstream masking or field exclusion, and read-only enforcement through provider permissions and connector execution. Build the first operations adapter against a pilot source. |
| Visual onboarding and feedback | A durable per-company run with a timeline, working indicators, per-step results and audit events. Add stakeholder questions, scoped answers, pause, resume, reset, retry and recovery after interruption. |
| Automated interpretation and validation | Industry confirmation, connected-system discovery, company definitions, and repeatable validation queries with query-level evidence. Validate cross-system record keys, grain, duplicates, unmatched rows and reconciliation against known totals. |
| Overall Discovery | A cited company brief that covers processes, owners, handoffs, pain points, data coverage and unresolved questions, then informs card localization. |
| Full freight-forwarding card set | Author the reusable set against all 69 reference cards across 10 populated lanes. Add explicit data requirements, validation criteria and company-specific skills for every supported card. Keep historical customer facts in Base Company. |
| Company roadmap ranking | Rank approved company opportunities from verified impact, urgency, evidence quality and implementation effort. Show blockers, assumptions and sources for each recommendation. |

## Pilot acceptance

Authorize one CRM and one independent freight-forwarding operations source. Confirm an ambiguous business definition with the stakeholder, validate a booking-to-shipment join and reproduce a ranked card's metric from approved source results. Exercise the CRM-only path, unauthorized writes, protected fields, revocation, tenant isolation and pause, resume and reset while a run is in progress.
