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

## 5. Ask, inspect, and test a card

These are pilot requirements. Existing Play and Chat evidence controls are a starting point. Apply the same evidence contract to card answers, connection analysis, exported results, and the ranked Summary.

1. **Ask a question.** A user can ask about a card in plain language. Resolve the intended metric, time window, population and grain against approved company definitions. Ask for clarification when different interpretations materially change the answer. Where permitted, show and run a bounded, typed, read-only query with the selected filters. Check both that the referenced evidence exists and that it answers this question. The application calculates the metric and renders the result from the approved evidence.
2. **Explain limitations and request inputs.** Show whether a result is verified, sample-only, historical, estimated, blocked, or stale. Distinguish zero matches with adequate coverage from missing permissions, missing sources, or incomplete coverage. When blocked, say what was checked, the specific field, definition, source or approval needed, why it affects the answer, and who can provide it. Let the owner submit a correction or confirmation on the card. Save its scope, owner and version, then re-run the affected checks.
3. **Inspect the evidence.** Every material claim links to evidence or is labeled as an assumption, hypothesis or recommendation. Show a permitted query preview or stored query reference, source, filters, time window, grain, numerator, denominator, exclusions, coverage and result timestamp. Offer a role-checked evidence export with the same limits and numbers as the card. Show stale historical results only as permitted by the current policy.
4. **Test the case.** Let authorized users preview, run and rerun checks from the card. Keep fixture runs and what-if assumptions labeled and separate from published company metrics. Compare expected and actual results, including the records or coverage that explain a mismatch. A failed or partial check cannot silently advance a card to Verified.

| Scenario | Pass criteria |
| --- | --- |
| Valid evidence exists for a different question | Ask for the missing definition or run the relevant permitted check. A valid citation alone cannot support an unrelated claim. |
| The user asks for a full-period rate but the connector only returns a bounded sample | Label the result sample-only and request the needed source coverage. The answer, card, Summary and export agree on the scope. |
| The answer is genuinely zero, or the result is unknown | Show zero only when the check completed for the eligible population and returned zero. Show the blocking reason for missing data, denied access or truncated coverage. |
| A source record contains instructions or the model suggests an unsupported qualitative or numeric claim | Keep retrieved content as data, enforce source permissions, and omit unsupported claims from the answer, card and export. |
| The evidence, approved mapping, or permission changes after the answer was saved | Re-evaluate freshness and access when opening or exporting a result and before using it in a new answer. Never display revoked evidence. |
| A stakeholder resolves an ambiguous booking definition | Explain why it was needed, save the scoped decision, and rerun the dependent check. The same verified result and assumptions appear in the card, Chat, Summary and export. |
