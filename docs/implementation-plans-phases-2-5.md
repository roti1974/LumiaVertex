# VertexLumia implementation plans for Phases 2–5

[GitHub build order](https://github.com/roti1974/LumiaVertex/blob/main/docs/design.md#16-build-order)

## Phase 2 · Play, Chat, analysis, and Excel

1. Establish the reference tenant. Import the board and documents under a company ID. Tag the industry and sub-industry. Confirm that a second company cannot list the cards, originals, research history, or exports.
2. Add the skills hierarchy. Version shared platform skills, company defaults, and per-card instructions. Let authorized editors request AI suggestions, review them, and save manually. Record who saved approved changes and keep the skill versions used by each run.
3. Deliver the sample workflow. Use the quote-turnaround card as the first end-to-end case. Calculate the median from an identified worksheet column, show the eligible and total rows, save the draft with its starting card version, and reproduce the same figure in Excel. Test a competing card edit and a cancelled run.
4. Wire live read tools. Begin with one Salesforce or HubSpot object and one approved date or numeric field set. Resolve schemas through the reviewed dictionary. Enforce masks, connector tool permissions, timeouts, and request limits on each read. Persist the authorized query parameters and result coverage.
5. Add typed analysis. Start with counts, medians, rates, and date buckets on stored results. Introduce one reviewed cross-system join with approved keys, explicit row grain, match coverage, and duplicate handling. Keep rejected or missing relationships visible to the user.
6. Complete run operations. Verify concurrent token limits, retry idempotency, cancellation, and history access. Apply retention to raw query results and downloadable artifacts while retaining approved aggregate provenance. Add a deletion path for threads.
7. Validate against a known dataset and a permitted live account. Compare the saved evidence, the Chat explanation, and the exported workbook. Exercise masked fields, truncated reads, a missing field, a revoked connection, and cross-company access checks.

Exit when the same verified result is explainable in Play and Chat and reproducible in Excel. The sample path, manual draft review, and workbook export are the first increment. Live reads, joins, and retention are the remaining implementation work.

## Phase 3 · Auto-discovery

1. Add tenant-owned stage configuration. Seed the supply-chain stages from the board and allow an admin to reorder, rename, and disable them. For each stage, list its required and optional systems.
2. Enable the stage investigator. Combine the shared stage skill, the company skill, the stage definition, system coverage, and approved metric definitions. Start with one stage such as Quote and call the same verified analysis tools that power Phase 2.
3. Return candidate cards in a review inbox. Each candidate records the bottleneck, evidence IDs, proposed intervention, benefit, assumptions, and build effort. Show missing evidence and missing cost inputs inline.
4. Add the assumptions editor and persist the assumption versions used by each estimate. Prevent duplicate candidates when a user runs the same stage again. Keep accept, edit, and reject history.
5. Add Run all stages with per-company queueing, progress, cancellation, and a shared budget. Skip stages with missing connections and give the company admin a path to configure them.
6. Validate discovery on a known dataset, a missing connection, a budget-limited run, and a repeated run. Check that accepting one draft creates one board card under the correct lane and preserves the citations.

Exit when a company admin can run a stage, review sourced proposals, and accept a card without duplicating work or treating assumptions as measured facts.

## Phase 4 · Isolate each agent session

1. Freeze the runner contract used by Play, Chat, and discovery. Define its input, cancellation and completion events, allowed tool channel, usage reporting, and encrypted session artifacts.
2. Launch a separate worker container for each session. Run with a read-only image, a bounded writable scratch area, no shared mount, least-privilege credentials, and explicit network access to the model and approved tool gateway.
3. Move session persistence to encrypted company-scoped storage. Authorize each job and artifact by company and run ID. Define how a resumed Chat thread restores the approved session state.
4. Add worker quotas, deadlines, cleanup after cancellation, and cost and latency monitoring. Confirm that a failed worker leaves the job in a recoverable state.
5. Verify isolation by launching sessions for two companies in parallel and checking their inputs, tools, files, credentials, queues, and storage. Test resume, elapsed-time limits, cancellation, and emergency disablement.

Exit when the isolation and recovery checks pass in the target environment. This gate comes before onboarding an outside company.

## Phase 5 · AI twin

1. Write and approve the twin design. Choose what can be represented with synthetic or masked data, define allowed integrations, and document how the sandbox is isolated and destroyed. Select one narrow, approved automation as the pilot.
2. Define the input from an approved roadmap card. Specify its workflow, success criteria, edge cases, allowed test data, and acceptance owner. Specify the review points for any generated asset.
3. Implement a company-scoped sandbox that can run the generated automation against the approved fixtures. Record behavior, test results, side effects within the sandbox, and relevant operational metrics.
4. Add a human review and handover package with reproducible tests, expected behavior, required integrations, and deployment instructions for the company. Keep production deployment under the company's control.
5. Verify that the twin cannot reach production systems, another tenant's data, or production credentials. Run cleanup, export, and offboarding checks.

Exit when the approved pilot can be demonstrated and handed over with reproducible evidence while keeping the production workflow isolated.
