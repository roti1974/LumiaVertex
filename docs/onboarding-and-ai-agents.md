# Company onboarding and AI agents

This design covers the flow from connection to a company-specific roadmap. Start with one CRM and one freight-forwarding operations source. The Base Company reference and the super-admin library supply starting knowledge and examples. Company evidence comes from approved, read-only sources and confirmed company answers.

See the [implementation status](implementation-status.md) for what the application supports today and the remaining work.

## What the company sees

**Connect** opens provider consent for a supported source. After consent, show the selected account, access summary, and a checked **Mask sensitive record values** setting before **Start discovery**. Only a company admin can change this setting or start the onboarding run.

> On by default. Vertex requests only approved fields and masks or excludes protected values, such as ID numbers, email addresses and phone numbers, before they enter Vertex. Turn this off to let Vertex and its AI provider use original values from fields your company has approved. Connections stay read-only. Connector credentials stay in secure storage and stay out of AI prompts and run logs.

When upstream masking is unavailable, exclude the protected field with masking enabled and show which checks are affected. Freeze the approved data scope and masking policy for each run. A changed policy requires a new run or a fresh attempt of affected steps after the previous run stops. A custom operations source needs a pre-approved typed API adapter, optionally exposed through MCP. An approved read-only identity and a server-enforced allowlist are required for every source. Remove write opt-ins from this flow before release.

| Step shown | Status and result details |
| --- | --- |
| Check connections | Account, source access, read permissions, masking policy and any unavailable objects |
| Identify industry | Suggested industry and sub-industry, basis, owner confirmation where needed, and selected library versions |
| Profile connected data | Sources and objects inspected, fields available, time window, sample or aggregate coverage and access gaps |
| Prepare dictionaries and align sources | Per-source dictionary drafts, query instructions, business definitions, join candidates and unresolved questions |
| Run validation queries | Checks being run, passed and failed checks, query evidence, coverage and impact of gaps |
| Run Overall Discovery | Processes and handoffs reviewed, observed findings, areas where data is missing, and questions for the owner |
| Assess and tailor cards | Per-card assessment state, completed count, evidence, drafted skill and review required |
| Publish Summary | Approved priority cards, ranking rationale, measurable outcomes, assumptions and blocked opportunities |

Show an ordered timeline with a spinner beside each actively working step and text describing the current action. Once a step has finished or is waiting for input, replace the spinner with a status and timestamp. Use **Queued**, **Running**, **Needs your input**, **Pause requested**, **Paused**, **Passed**, **Partial**, **Blocked**, **Failed**, and **Skipped** as applicable. Show completed and total checks when the total is known. Display the sanitized event log with who acted, when, the step or card, relevant version, outcome and evidence link. Status remains visible after refresh, navigation or sign-in.

**Feedback needed** shows the decision, why it affects the result, the work it blocks, and who can answer. Offer clear choices or free text, and show any evidence that led to the question. Save the confirmed answer with its scope so other cards can reuse it. Unrelated steps may continue. A timeout leaves the decision unresolved.

**Pause** is available throughout an active run. Stop dispatching work immediately, then finish or cancel permitted in-flight reads at a safe checkpoint. Show **Pause requested** until the checkpoint is reached. **Resume** uses the saved checkpoint and revalidates the connection and permissions. **Reset** asks for confirmation, then ends the active run and starts a fresh draft workflow from the selected connections. Preserve the audit history, connection credentials and previously approved company artifacts. Ask whether to reuse or revisit prior answers. A failed stage can be retried independently. Discard late results from cancelled or reset attempts.

## AI agents and their skills

A skill is versioned investigation guidance. An agent is a defined model task with inputs, allowed tools and a structured output. Each task is accountable for its own findings and can return a question for the company owner.

| Agent | What it does and produces | Skills and context |
| --- | --- | --- |
| **Industry Classifier** | Suggests an industry and sub-industry from available company evidence and the allowed taxonomy. Returns the basis and requests confirmation when uncertain. | Classification and disambiguation. Uses permitted public company information and the industry catalog. |
| **Source Profiler** | Interprets an approved schema and bounded profiling results. Highlights likely business objects, missing fields and gaps for mapping. | Source schema interpretation. Uses provider dictionary and metadata. The connector performs reads and calculates profile counts. |
| **Dictionary Builder** | Drafts a company-specific dictionary and query instructions for one source. Flags uncertain fields, grain and relationships. | Sub-industry business guide and investigation instructions, source dictionary and provider instructions, company terminology and permitted profiling evidence. |
| **Cross-System Mapper** | Proposes shared concepts, candidate joins, ownership per metric and questions for the company. | Sub-industry guide, source dictionaries and instructions, grain and key validation, approved company answers. |
| **Validation Planner** | Proposes tests for mapping, coverage, duplicate keys, unmatched records, reconciliation and a representative business question. Explains pass, partial and blocked outcomes. | Reviewed dictionaries, metric definitions, approved join rules and query validation. The application executes reads and decides whether assertions pass. |
| **Overall Discovery** | Builds a company brief covering services, segments, ownership, workflows, handoffs, strengths, bottlenecks and gaps. Provides a cited finding or a focused question for each material claim. | Full business guide, stage investigator, confirmed company assumptions, approved dictionaries, mappings and validation results. |
| **Card Assessor** | Reviews every default card, checks relevance and evidence readiness, and drafts a company skill plus a proposed localization. | Default card skill, relevant guide sections, Overall Discovery findings, card acceptance criteria, validated source and coverage information. The company approves material definitions and dismissals. |
| **Stage Investigator** | Investigates a chosen process stage after onboarding and proposes additional evidence-backed cards for review. | Stage investigation skill, company and industry guidance, approved metrics and sources. |
| **Summary Curator** | Explains prioritization of reviewed cards and highlights material gaps. Uses the published scoring policy for impact, urgency, evidence quality and effort. | Ranking and evidence guidance, localization outcomes and verified or company-confirmed assumptions. The application applies the ranking rule. |
| **Card Coach** | **Play** proposes an evidence-backed draft. **Chat** answers card questions, explains the evidence and asks for missing facts. | Shared card coach, company skill, relevant industry guidance, and the card's approved company skill. Uses validated, permitted evidence. |
| **Skill Drafting Assistant** | Suggests edits to an editable skill. A human reviews and saves changes. | Existing skill text, scope-specific examples, evidence and privacy rules. |

The shared platform skills live in **Console → Skills**. **Console → Base Company** holds separate Markdown for each sub-industry's business guide and investigation instructions. **Console → Data dictionaries** holds provider templates. **Console → Default cards** holds base cards and their skills. Opening a company card and choosing **Skill** shows the base card instructions and the current approved company card skill. Record the versions used by each run. Source records, notes and transcripts are data. They cannot change tool access or the system's instructions.

### Orchestration and continuous quality checks

- **Orchestration — the Vertex onboarding workflow.** Application code in the background worker and PostgreSQL decides which steps run, passes approved outputs between agents, and handles questions, pause, resume, and retry. There is no orchestrator agent or editable orchestration skill.
- **Test design — the Validation Planner agent and skill.** This agent proposes company-specific checks for source coverage, metric definitions, join keys and cardinality, duplicates, unmatched records, and reconciliation. The company can confirm business rules when evidence leaves them ambiguous.
- **Continuous quality gates — the application.** Before each dependent step, verify that its inputs and approvals are current. After each step, validate the output against its required structure and evidence. Recheck affected mappings and metrics when upstream data, permissions, or definitions change. Check that published card claims trace to approved evidence and that estimates identify their assumptions. Record the check, result, and reason. Block dependent work on a failed check or unresolved question while independent work can continue.

The workflow and these continuous quality gates are planned. An individual validation run alone does not establish that later outputs are still valid.

## Which agent uses each kind of default guidance?

| Guidance | Agent and how it uses it | Status |
| --- | --- | --- |
| Sub-industry business guide and investigation instructions, plus the default dictionary and provider instructions for the connected system | **Dictionary Builder** starts from these defaults after the company’s sub-industry is selected. It uses the permitted schema and samples to draft a dictionary and query instructions for that company’s connection. | Implemented |
| Full sub-industry business guide and investigation instructions | **Overall Discovery** uses these to understand the company’s operating model and decide what to investigate. Its brief draws on validated company data and stakeholder confirmations. | Planned |
| Each default card’s investigation skill and acceptance criteria | **Card Assessor** uses these as the starting point for that card. It combines them with the relevant sub-industry guidance, the Overall Discovery brief, and the card’s validated evidence to draft a company-specific skill. | Planned |

For freight forwarding, see the [business guide](dictionaries/freight-forwarding/business-guide.md) and [investigation instructions](dictionaries/freight-forwarding/instructions.md). The source defaults cover [HubSpot](dictionaries/freight-forwarding/hubspot.md), [Salesforce](dictionaries/freight-forwarding/salesforce.md), and [operations systems](dictionaries/freight-forwarding/operations.md).

## Workflow implementation

Use the existing TypeScript application and model SDK. Store per-company runs, steps, attempts, feedback, checkpoints and events in PostgreSQL. A background worker claims eligible steps and calls a model task only where interpretation, synthesis or question drafting is needed. The application owns credentials, allowed fields, query execution, calculations, approvals, retries and state transitions. Derive progress from persisted events. A separate agent framework is optional if the number of workflows or queues later makes orchestration difficult to maintain.

Use unique attempt identifiers and conditional writes so repeated execution cannot duplicate cards or overwrite approved results. A resumed run loads the persisted company decisions and read policy. A closed browser or worker restart leaves the run recoverable. Verify isolation, retry, pause, reset, revocation and incomplete coverage before using outside company data.

## Roadmap card baseline

Use the supplied **AI Automation Roadmap** as the freight-forwarding reference. It contains 69 cards across 10 populated lanes and seven Summary opportunities. The reference board contributes card coverage, useful detail and layout cues. Company-specific examples, findings and historical figures stay in the private Base Company reference. Shared cards use reviewed, reusable descriptions and source requirements.

The Summary view reads the seven historical opportunities from the archived roadmap in Base Company. It shows the original assumptions alongside the calculated estimates. For other companies, the current Summary shows up to five active cards ordered by saved priority, then by whether evidence and a source were recorded. The discovery ranking described above requires the onboarding workflow and verified company evidence.

- Preserve board, table, process flow and Summary views. Each board tile shows the title, priority, status and a useful description. Opening a card reveals the problem, proposed automation, examples, evidence and sources, KPIs, impact inputs and expected results, notes and the Skill tab.
- Preserve the Summary reference's depth for selected opportunities. Include issue, quantified baseline and coverage, examples, impact, AI intervention, time or cost effect, and revenue effect when there is a basis for estimating it. Expose assumptions behind the estimate and label which values are measured or projected.
- Cover all 10 populated reference lanes when authoring the full default set. Include ops inbox triage, tracking, quotes and vendor RFQs, lead routing, extra charges, document entry, and pricing conversion in the comparison against the seven original Summary opportunities. Rank actual company cards using company evidence and readiness.
- Treat a missing definition, KPI or source as a visible gap. Never use a default value from the reference as a finding about the company.
