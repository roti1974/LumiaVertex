# Phase 2: evidence-gated company card assessment

## Goal

Play and Chat must not turn industry examples into claims or recommendations about a customer. A company must connect at least one CRM or operations system and complete an initial, read-only assessment of its industry/sub-industry reference cards against that company's permitted data before card coaching is enabled.

## First-run flow

1. The company chooses its industry and sub-industry, then connects at least one CRM (HubSpot or Salesforce) or approved operations system.
2. A company admin tests the connection and chooses the read tools and field masking rules. No write tools are used. PII and excluded free text stay out of the assessment.
3. The company starts **Assess cards against company data**. The service reads a bounded, dated sample using only enabled read tools and unmasked fields. It records which systems, objects, fields, sample window, row coverage, and approved dictionary versions were used. It never treats the Base Company workbook or industry guide as customer evidence.
4. The service compares every card in the selected industry/sub-industry default set with the observed data and approved data dictionary. It produces a company-specific card skill draft only when the system can cite supporting objects and fields. It does not update the company's card or skills automatically.
5. The company admin reviews the results and explicitly accepts or edits each localization. Re-running after a schema, connection, mask, dictionary, card, or industry change invalidates affected assessments and requires review again.

## Required card assessment states

- **Data found — review mapping:** relevant objects and populated fields were observed, but this alone does not prove a business process or KPI. Show the exact source system, object, field, sample coverage, and what still needs validation.
- **No matching data found:** the bounded scan did not find the fields or populated records the card needs. Name the missing fields and the systems/objects scanned. Do not say the business does not perform the process.
- **Not relevant — admin confirmed:** only an authorized company admin can mark a card irrelevant and record a short reason. The model may suggest this state, but cannot apply it.
- **Unclear — needs mapping:** schema, labels, coverage, or approved instructions are insufficient. Ask a focused question or request a mapping; do not guess.
- **Assessment stale / not run:** show why the assessment must be rerun. Play and Chat remain unavailable for that card.

## Play and Chat contract

- The API enforces the same gate as the UI. No client-side-only disabling.
- Before a reviewed assessment exists for the current card and data snapshot, Play/Chat returns a clear readiness state and does not call the language model.
- Card responses separate **observed facts** (with evidence references), **unverified hypotheses**, and **next data needed**. A model cannot present a hypothesis as an observed company fact.
- Findings, metrics, or process claims without a cited customer-specific evidence item are rejected. If evidence cannot support an answer, return “not enough verified data” and a specific next step.
- Company card skills can refine the approved default card skill, but cannot weaken evidence, privacy, permission, or tool rules.
- Reference cards and Base Company sample figures teach investigation methods only. They are never evidence about a customer.

## UI requirements

- A company-level checklist shows connection, profile/sample scan, and card-review progress.
- Every board card shows its assessment state and a short reason. Open the card to see supporting fields, coverage, freshness, and the reviewable localized skill.
- **Not relevant**, **No matching data**, and **Unclear** are distinct. Each tells the user what was checked and what to do next.
- Play/Chat buttons show the unmet requirement and link to the right setup or review screen.
- Company admins may review and edit localized skills; regular company users see the approved skill and evidence status but cannot alter the assessment.

## Completion criteria

1. With no successfully tested CRM/operations connection, both UI and API block assessment and Play/Chat.
2. With a connection but no permitted data profile/sample, the service reports that data could not be inspected; it does not substitute the Base Company sample.
3. The first run assesses every reference card in the selected industry/sub-industry and saves a source snapshot and a distinct state for each card.
4. A missing field or empty sample never becomes a claim that the business process is absent or irrelevant.
5. Model-generated localizations are drafts until admin review. A stale source snapshot disables Play/Chat until reassessment and review.
6. Tests cover these gates, evidence citations, company isolation, approval, masking, stale assessments, and all assessment states.

## Current state

The existing profile endpoint stores schema/count/fill aggregates, and a separate operations-MCP dictionary analysis can make a one-off read. There is not yet a persisted cross-card assessment or a company-specific live evidence snapshot for Play/Chat. This specification describes the missing Phase 2 workflow; it must be implemented before enabling card coaching for connected companies.
