# Agent delegation, independent review, and guided decisions

This implementation plan extends the [onboarding design](onboarding-and-ai-agents.md) and its [freight pilot release gates](freight-pilot-release-gates.md). Start with one verified booking-to-shipment card across one CRM and one independent operations source. The workflow below is planned.

## Automate the work between agents

- An agent can request a specialist task through the Vertex workflow. Each request declares the proposed task, expected output, evidence references, required access, and what decision the result will unblock. The application validates the request, checks the task is allowed, and dispatches it with the minimum approved company context. The same rules apply to follow-up requests made by the specialist.
- Run independent work in parallel where dependencies allow. For example, profile the two sources separately, then give their approved profiles to the Cross-System Mapper. An agent may ask the Validation Planner for a targeted check when a relationship is ambiguous.
- Add an **independent reviewer** task with its own Super Admin skill. It reviews material mappings, test plans, facts, and ranking claims. Where feasible, ask it to derive an expected result from the approved definition and source evidence before showing the producer's conclusion. Give it explicit options to pass, request a named check, or report a discrepancy. Record both outputs and the reason for the final disposition.
- An agent's agreement is quality feedback. The application must enforce permissions, execute approved queries, calculate metrics, and decide pass/fail from recorded evidence and approved thresholds. Two agents agreeing cannot publish a claim or approve a new business definition. If the check or evidence is inconclusive, mark the result blocked or partial.
- Make room for multiple model passes, independent review, and deeper investigation where they can materially improve the result. Do not cut those passes to save tokens. Set workload limits for source protection, runaway delegation, and recovery. Stop repeated attempts when they can no longer produce new evidence. Show the user which check is still running or what is blocked.

## Choose the orchestration mode per task

| Mode | When to use it | Who coordinates |
| --- | --- | --- |
| Direct execution | The question matches an approved query or calls for one bounded model task. | Vertex runs the approved query or calls one agent. |
| SDK or provider delegation | A complex question fits one approved data scope and a supported runtime can coordinate several specialists in a single run. | Vertex submits one scoped job. The runtime manages the internal task fan-out and returns a structured answer, evidence references, and the trace required for review. Use supported application integrations such as [Claude Agent SDK subagents](https://claude.com/resources/articles/skills-explained) or [OpenAI Agents SDK delegation](https://developers.openai.com/api/docs/guides/agents/orchestration). Verify the actual runtime's capabilities and hosting model before enabling it. |
| Vertex-managed workflow | The task spans sources with different access policies, needs a durable checkpoint or stakeholder approval, must resume after an interruption, or lacks adequate runtime controls or evidence. | Vertex owns the steps and can delegate an individual step to a supported runtime. |

In every mode, Vertex owns the company scope, current permissions, masking, connector allowlists, verified metrics, evidence retention, and publication decisions. Provider and SDK workers use only Vertex-approved read tools. A runtime that cannot enforce this scope or return enough evidence for the checks cannot handle the task directly. Claude Code and ChatGPT/Codex illustrate the user experience. Verify the supported API or SDK separately. The user asks once and sees one answer and progress display regardless of which mode runs.

## One question can start several agents

Apply delegation to individual user questions in Card Chat and Play as well as onboarding. The user asks once and receives one answer. A routine question can use an approved query directly. A complex, comparative or cross-system question can fan out automatically:

1. **Interpret the question.** Resolve approved definitions, period, grain, and access. Show the user the interpretation if it materially affects the result.
2. **Investigate in parallel.** Dispatch specialists for each relevant source or subquestion. For a Salesforce booking-to-shipment question, one branch can establish the eligible booking cohort, another can find shipment events in the operations source, and a third can check the approved join and look for duplicates or unmatched records. Reuse shared source reads where the approved filters and freshness match.
3. **Reconcile independently.** Use the application to execute read-only queries through the connector, including Salesforce MCP when that is the configured source. Calculate the result at the approved grain. Give the reviewer the definitions and permitted evidence to reproduce the result or request a targeted follow-up. Claim only what the sources support.
4. **Return a single answer.** Show the headline, scoped evidence, and useful breakdowns. Tell the user what remains unresolved and why. Offer **See what was counted**, **Correct this answer**, or **Rerun check**. During the run, show progress in business terms such as “Checking which confirmed bookings have shipments.” Keep the individual agent steps in the run log.

**Pass:** A single cross-system question starts independent specialist tasks without a separate user action. The answer reconciles to the approved fixture or returns a precise blocker. Ask the user only when approved definitions and permitted evidence cannot resolve a decision that would change the result.

## Full analysis from one request

A single request can produce a detailed, multi-part report and workbook. Start with the bottom line, then show breakdowns, source coverage, definitions, and recommendations. Follow-up questions reuse the same authorized dataset and definitions. Show what changed if the user requests a different cohort or calculation.

For a high-score lead investigation, confirm the threshold, reporting period, record grain, booking definition, and whether scoring history identifies when the lead first crossed the threshold. Label record creation as a proxy if score history is unavailable and the user approves that fallback. Agents can investigate enrichment and intent, contact attempts and channels, first two-way interactions, follow-ups, orders and cancellations, and permitted email and transcript evidence in parallel.

- Calculate counts, medians, rates, and joins in the application. Keep first outbound attempt, first two-way contact, and booking before outreach distinct. Show denominators, missing timestamps, and source coverage. Report observed associations without claiming outreach caused a booking.
- Compare CRM-coded loss reasons with reasons directly stated in communications, inferred themes, and unknowns. Keep no reply, unavailable history, and empty transcripts distinct. Preserve links to permitted evidence supporting each classification.
- If the user asks for all eligible leads, report eligible, processed, skipped, and unavailable counts for the cohort and each evidence stream. Ask about depth only when a scope, access, or practical run constraint requires a decision. Show progress and preserve the run and its versioned evidence for later follow-ups.
- Offer an export with findings, definitions, per-lead metrics, coverage and read logs, and recommendations. Keep raw correspondence and transcripts out of standard exports. Include them only through an explicitly approved export with appropriate access, masking, and retention.
- **Pass:** The user can request a new contact-channel breakdown, see its definitions and denominator, and reconcile the report with the export. If no operations orders or usable transcripts are accessible, the answer states precisely which conclusions are blocked.

## Give the workflow one approved business model

- Store company definitions, source ownership, grain, join rules, filters, and approved queries as versioned records. Allow agents to propose updates. Reuse an approved definition or stakeholder answer exactly within its scope, after checking freshness and access.
- Start with one approved booking-to-shipment query and a separate evaluation set. Run evaluation questions the answering agent has not seen as examples. Test expected results, valid refusal or clarification, permissions, and consistency across the card, Chat, Summary, and export.
- Save user corrections separately from approved definitions. A date-filter correction can rerun the current question immediately. A change to what counts as a confirmed booking goes to the data owner for confirmation, then triggers checks only for the affected results.

## Keep the user's path simple

1. **Start with one next action.** The card suggests a useful question or says what Vertex is checking. The stakeholder can see progress and return later. Keep agent-by-agent details under the run log.
2. **Resolve what can be resolved automatically.** Search approved definitions, previous answers, known reports and permitted source evidence before interrupting the user. Reuse a confirmed answer when its scope matches. Combine duplicate questions and continue independent work.
3. **Ask when the answer changes the result.** Show what Vertex checked, why the decision matters, the affected metric, and two or three supported choices. Offer **I don't know** and **Send to data owner**. Avoid asking the user to identify technical fields or write queries when Vertex can show likely candidates.
4. **Return a result people can verify.** Show the answer first, including its scope and any limitation. Offer **See what was counted**, **Correct this answer**, and **Rerun check** on the same card. Show whether a correction was applied to the current run or sent for a shared definition review.

## Pilot acceptance

Exercise a producer that proposes a wrong join and a reviewer that agrees with it. The application must still block publication when the independent source reconciliation fails. Then resolve one real ambiguity with the company owner and verify that the decision is reused on the next relevant card. Record time to first verified card, how many questions the user had to answer, which findings were corrected by review, and whether the same number is reproducible in every view.
