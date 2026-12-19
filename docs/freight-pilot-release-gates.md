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

## 6. Guided card experience

Give each card one visible next action based on its state. Keep **Ask**, **Understand**, and **Test** available on the same card. Show the metric, selected period, result status and next action above the details. Preserve the selected card, question, filters and progress when the user opens evidence or returns later.

| Step | What the user sees and does |
| --- | --- |
| **1. Ask** | Offer two or three questions tailored to the card and a plain-language question box. For the booking handoff card, start with “How many confirmed bookings had a shipment?” and “Which bookings are still unmatched?” Show the proposed period and definition in plain language. Let the user adjust them before running if they affect the result. |
| **2. Resolve a question, if needed** | Put one business decision on screen at a time. Show what Vertex found, why the answer matters, and two or three choices when the evidence supports them. Include **Something else**, **I don’t know**, and **Send to data owner**. For example, “Does Closed Won mean accepted quote or confirmed booking? This decides which records count.” Show what will stay pending and keep independent work moving. |
| **3. Understand the answer** | Lead with the result and status, then explain the count in everyday language. Example: “Verified: 5 of 6 confirmed bookings had a shipment (83.3%). One booking had no match.” Show the reporting period, a short explanation of exclusions, and a **See what was counted** link. Use plain-language status labels for incomplete, sample-only, historical, estimated, and stale results. |
| **4. Test or reproduce it** | Offer **Run check** or **Rerun with different dates** from the answer. Preview in plain language what will be read and counted. Show **Expected**, **Actual**, and **Why this passed or failed** together. Put query details, source references, and the evidence download under **View evidence** for users who need them. Clearly label examples and what-if runs. |
| **5. Decide what to do next** | Offer **Review recommendation** for a verified card, **Provide missing input** for a blocked card, or **Rerun check** for a stale card. Tell the user what was saved and what will happen next. Link to a specific source or setup step when the card cannot resolve the issue itself. |

While work runs, show the current action in words, such as “Checking which bookings have shipments,” along with the status of completed checks. If a check fails, keep the question and filters visible and show a useful recovery action. If the stakeholder returns later, surface the next unanswered question or review task on the card.

**Usability pass:** A freight operations user unfamiliar with Vertex can start from the booking handoff card, ask a suggested question, answer or route the mapping question, explain the result and why it is trustworthy, and rerun the check without help from the project team or writing SQL. Test the same journey with incomplete source coverage and verify the user can tell what is missing, why it matters, and how to continue.

### Vertex leads the investigation

Opening a card starts with a recommended investigation and a clear **Investigate this card** action. Vertex generates most investigative questions itself. It directs those questions to approved sources and specialist agents, relates the answers to one another, and schedules the next useful check when a finding warrants it. For example, after detecting a high booking rate among leads logged as contacted late, Vertex checks which bookings happened before contact before interpreting the result. Progress shows the question being checked and what was learned, with agent details available on demand.

The stakeholder can contribute an answer, correct a definition, or change direction at any point. Offer a small set of relevant follow-up actions such as **Compare call attempts with real conversations**, **Show which records were excluded**, and **Ask your own question**. When Vertex needs a person, it explains what it already checked and why the decision changes the outcome. It offers supported options and a way to send the question to the owner.

**Pass:** A new user can start an investigation and get a verified answer without drafting intermediate prompts. Vertex generates, executes and connects useful follow-up checks on its own. If an unresolved business rule requires a person, one guided clarification unblocks the affected work. If the stakeholder chooses a suggested follow-up, Vertex keeps the approved evidence and definitions in scope.

## 7. End-to-end tests for multi-agent analysis

Run the same representative questions against each enabled execution mode on a fixed, authorized fixture. Compare the structured facts and evidence rather than the phrasing. Capture which mode ran, source access, model and skill versions, completed checks, and any human decisions. Include both common questions and held-out phrasings the agents do not receive as examples.

| Test | Expected behavior |
| --- | --- |
| Simple question with an approved query | Uses the approved query directly. Shows the answer, date range and evidence without requiring the user to select agents or confirm a settled definition. |
| One complex cross-system question | Starts the necessary specialist work automatically. All required branches reconcile against the fixture, independent checks reject wrong joins, and the user gets one detailed report with sources and limitations. |
| SDK or provider fails, omits evidence, or proposes an unauthorized tool | Block that result. Resume through Vertex-managed steps only when they can honor the same policy and data scope. Explain any unresolved gap without asking the user to pick an execution mode. |
| Suggested follow-up uses the same cohort | Offer a relevant question such as separating first attempts from two-way contacts. Keep the approved cohort and definitions and state the one change to the analysis. Reconcile results with the report and export. |
| Follow-up changes the cohort or access changes mid-run | Show the change in period, filters or definition before comparing results. Recheck permissions before reading, resuming, or exporting. Ensure previous or cached results cannot bypass current permissions. |
| Partial source failure, late response or duplicate retry | Clearly identify missing source coverage. Preserve completed authorized work without publishing a partial total as complete. Ensure late or repeated results cannot create duplicate cards or overwrite approved results. |
| CRM-coded loss reason conflicts with permitted communication evidence | Show the recorded reason separately from directly stated, inferred, and unknown reasons. Reconcile category counts and never treat missing transcripts as evidence of no reply. |

Treat any permission bypass, unsupported verified claim, or mismatched headline number across Chat, card, Summary and export as a failed release gate. The fixture and usability checks supplement the live pilot with an authorized company and two independent sources.
