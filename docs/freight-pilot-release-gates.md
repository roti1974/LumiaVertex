# Freight-forwarding pilot release gates

These are proposed acceptance criteria for the [onboarding design](onboarding-and-ai-agents.md). Run them with one CRM and one independent freight-forwarding operations source. Get a freight operations owner to agree on the definitions and expected source totals before running the live comparison.

## 1. Connection policy

For onboarding, this policy supersedes earlier design options that allow write tools or transform protected values only after Vertex receives them.

- A connector needs an approved read-only identity and a server-enforced allowlist. Reject a connection whose required access is write-capable or cannot be verified as read-only. Check access again on resume and before each protected read.
- The masking checkbox defaults to on. With masking on, transform protected fields before they enter Vertex or exclude them. If exclusion blocks a check, show the affected field and the reason. With masking off, original values may be used only for separately approved fields and purposes. The toggle cannot grant new field access or expose credentials. Keep free text excluded unless explicitly approved under a separate policy.
- **Pass:** Attempt an unapproved write and verify that it is blocked before dispatch. Trace protected test values through the source boundary, model inputs, stored evidence, exports and logs. Verify that turning masking off gives access only to explicitly approved fields, and that revocation stops dependent work.

## 2. Evidence and publication

- The company data owner confirms the meaning, source of record and grain of each disputed field or relationship. The freight operations owner approves the metric definition and accepts the card for publication. Record both decisions with their scope and versions. One person may fill both roles.
- **Data found** means relevant fields or records were observed. **Verified** requires an approved definition, a reproducible check and passing acceptance criteria. **Stale** means a dependency changed and the affected result needs revalidation. Show the previous result as historical only where it is still authorized for viewing.
- Each verified result records source and authorized query or query reference, execution time, reporting window, timezone, grain, numerator and denominator, exclusions, coverage, mapping and policy versions, and the approval record. Label estimates and expose their assumptions separately from measurements.
- **Pass:** The operations owner can reproduce the headline number from the cited sources and explain why it ranks high enough to act on. A result without sufficient evidence stays out of the verified shortlist.

## 3. Workflow recovery and changes

- Pin the run to the selected guide, skills, configuration, approved dictionaries, mappings and data policy. Publish a new skill version for future runs. Permissions and revocation always take effect immediately. Invalidate affected results when schemas, approved definitions, mappings, or permitted access change.
- Store step attempts, checkpoints, feedback and approval records in company-scoped storage. Use stable card identities and attempt identifiers so retries and late results cannot duplicate cards or overwrite approved results. Reset keeps the audit history and prior approvals under their original versions.
- **Pass:** Pause during a read and resume at a safe checkpoint. Revoke access before a resume and verify that no further reads or publication occur for dependent work. Restart the worker with a question outstanding, answer it, and verify that only the affected steps resume. Send an old attempt's result after a reset and verify that it cannot change the active run.

## 4. Booking-to-shipment acceptance fixture

Start with this synthetic fixture, then independently reconcile a permitted live reporting period with the operations owner.

| Fixture | Expected behavior |
| --- | --- |
| Six eligible confirmed bookings. One clean shipment match for B1, B5 and B6. Two legitimate shipments for B2. No shipment for B3. Conflicting duplicate mappings for B4. | Count B2 once at booking grain. Report four verified matches, one unmatched booking, and one unresolved booking. Withhold the final KPI and route the B4 question to the owner. |
| Owner resolves B4 and confirms a valid shipment link. | Re-run the affected checks. Publish five matched bookings out of six, or 83.3%, with B3 explicitly unmatched. Preserve which definitions, evidence and approvals produced that result. |
| A CRM deal has a Closed Won stage without a confirmed booking. | Ask whether that stage represents commercial acceptance or booking confirmation. Leave the record outside the eligible confirmed cohort until the owner resolves its meaning. |
| Only the CRM is connected. | Report which CRM-backed cards are supported. Mark the booking-to-shipment metric blocked by the missing operations source and keep independent work moving. |

Publish one actionable handoff card with its recommendation, evidence, coverage, and any estimate inputs before expanding to the full 69-card set. Record fixture results, live reconciliation, reviewer sign-off and known limitations in the pilot release record.

Before an unattended AWS release, verify startup readiness within the configured deploy window and exercise rollback on a failing release. The previous short readiness window needs to be addressed in the deployer.
