# VertexLumia: design

Date: 2026-12-16. Status: approved by the owner. Phase 0 (foundations) is built and merged; phases 1a (screens) and 1b (connections) are built on their branch; later phases follow their own plans.

## Mission and goal

**Mission.** Help supply-chain companies find where AI and automation will pay off, using their own live data, propose the solutions, quantify them, and turn each into a clear, evidence-backed roadmap card. In a later phase, build the solutions too.

**Goal.** One secure web app where each company connects its own systems (for example HubSpot, Salesforce, others) and gets, for its own business only:

- an AI that investigates every stage of its supply chain, from marketing and sales through quoting, shipping, tracking, fulfilment, trucking and customs, and surfaces bottlenecks and use cases with their impact;
- concrete automation and AI solutions offered for each finding, each quantified (expected savings, time or revenue effect, effort and cost, with its assumptions), so the company can rank and decide;
- **future phase:** automatically creating those solutions in an "AI twin": a separate copy that mimics the company's current environment, where a solution can be built, tested and visualised without touching production. Not in v1 (see section 3);
- a roadmap board where every card can be filled in from the company's data (Play) and worked through with a guiding assistant (Chat);
- numbers the company can trust, because each one traces to a stored query;
- a guarantee that no company ever sees or mixes with another company's data.

**Success looks like:** a company admin connects their systems, runs discovery, and within one session has a reviewed list of impact-ranked use cases backed by their own figures, with full history of who did what and when.

## 1. Intent and why

Turn the AI Automation Roadmap board into a secure multi-company web app on the owner's own AWS server. Each company that signs up connects its own business systems (for example HubSpot, Salesforce, others). An AI agent then does the investigative work for that company:

- **Auto-discovery** finds bottlenecks and proposes AI use cases per supply-chain stage.
- **Play** on a card fills that card in from the company's own data.
- **Chat** on a card lets people work through the card with an assistant that asks guiding questions.

Why: the company no longer hand-builds its roadmap each quarter. It refreshes from its live data, with every figure traceable to a query. It runs on infrastructure the owner controls because it handles customer business data.

## 2. Users and roles

- **Operator:** VertexLumia is the company that owns and runs the platform and signs the client terms. Its own company account (also named VertexLumia, section 11) is a normal tenant with no extra access; the operator's powers live only in the super admin role below.

- **Super admin** (the owner; first account ranvit1974@gmail.com). Sees all companies and all their users, creates companies, invites each company's first admin, can log in to any company on its behalf, and alone manages usage limits per company. Details in section 17.
- **Company admin.** Invites and removes that company's users, connects and disconnects systems, sees that company's login history and usage, deletes chats.
- **Member.** Uses the board, Play, Chat and Auto-discovery for their company.
- No public sign-up. Every account is created by invitation.

## 3. Goals, non-goals, anti-goals

**Goals**
- Strict isolation: no user ever sees or mixes another company's data.
- Strong login: username and password, then an emailed one-time code on every login.
- Per-company discovery, Play and Chat, built on that company's systems.
- Full history: login history, plus every chat and card state, per card per company.
- Every number the AI shows traces to a stored query.

**Non-goals (v1)**
- Billing and payments (usage is metered, not charged).
- Writing to a company's systems. Everything is read-only.
- The AI twin (building and testing solutions in a mimic of the company's environment). v1 recommends and quantifies only. Future phase. The twin never changes production, so the read-only rule above still holds; it will need its own design for what data it copies and how it stays isolated per company.
- Single sign-on, mobile apps, scheduled weekly discovery runs.
- Anthropic's Managed Agents (beta; the Agent SDK was chosen).

**Anti-goals (would make it a failure even if it works)**
- Any cross-company data visible to company users, even once. The only exception is the super admin's logged access (section 17).
- The AI deciding who may see what.
- A figure shown with no source query.
- Any action that changes data in a client's system.

## 4. Constraints and facts

- The Agent SDK needs an Anthropic API key. Claude.ai login is not allowed for products built on it. Cost is API token usage.
- The SDK saves sessions as files on the machine that runs them. A session can only be resumed where its file exists, unless a session store copies it elsewhere.
- The agent reads untrusted text (emails, notes, transcripts), so prompt injection is assumed. Access limits must hold even if the AI is fooled.
- Do not use the name "Claude Code" in the product. Use "Powered by Claude" if Claude is named.
- The company handles its clients' customer data and sends it to Anthropic's API. Terms and a data-processing agreement for clients are needed (legal check, see section 18).

## 5. Approaches considered

| Decision | Chosen | Why / what was rejected |
|---|---|---|
| Who runs the agent | Agent SDK inside the owner's own app (option 1) | Matches the request and keeps sessions and records on the owner's server. Rejected: separate worker services (more parts than needed now); Managed Agents (beta, history held by Anthropic, not the SDK asked for). |
| Data access | Live read-only access to each company's own systems | The owner chose live read-only. Rejected: nightly snapshots (older data, more to build). |
| Isolation | Start with shared app plus one agent process per session. Move to one container per session before the first outside company. Own company is first tenant. | Container-per-session is stronger but costs more and adds 20 to 40 s start-up. A separate stack per company is too heavy for now. |
| Skills | One shared "card coach" skill and one "stage investigator" skill, both generic | A skill per card is not needed because each card carries its own text. |

## 6. Architecture

- **Web app and API:** TypeScript on Node, the board UI ported from the existing page. Behind an AWS load balancer with HTTPS.
- **Databases:** two Postgres databases (encrypted, private network). The **control database** holds only companies, users, roles, login history, usage counters and limits. The **company data database** holds all company content (cards, chats, results, connector settings), with company ID on every table and row-level security. Company content is also encrypted with a separate key per company.
- **Agent runner:** a separate module with one job: run one agent session for one company with exactly that company's credentials and tools. Built as one replaceable piece so the container-per-session upgrade is a swap.
- **Storage:** S3 for session copies, one prefix and one encryption key per company.
- **Secrets:** AWS Secrets Manager and KMS, with a separate key per company for stored credentials.
- **Email:** AWS SES for one-time codes.
- **Deployment:** everything is defined as code (Terraform or CDK, my call), with separate dev and production environments, deployed from the GitHub repo.
- **Backups:** automated database backups and a tested restore, kept in the same region.
- **Hosting:** container (Fargate or EC2), CloudWatch logs, web application firewall.

## 7. Login and account security

- Password stored hashed with argon2id. Minimum length enforced, common passwords rejected.
- **Every login** requires a 6-digit emailed code after the password: single use, stored hashed, valid 10 minutes, 5 wrong tries then locked, resend limits.
- Session cookie is HttpOnly, Secure and SameSite strict. Idle timeout and absolute timeout. Protection against request forgery.
- Rate limiting per IP and per account. Temporary lockout after repeated failures, with an email notice to the user.
- Password reset needs a code sent to the registered email, and the old sessions are ended.
- Invitation links are single-use and expire.
- **Super admin login** needs a stronger second factor as well: an authenticator app or a security key, because that account reaches every company. Every company user (admins and members) can turn on an authenticator app for themselves; it then replaces the emailed code at their login.

## 8. Multi-company isolation

Isolation is enforced by code, database and credentials. It is never left to the AI.

- Every table carries `company_id`. The app connects to Postgres as a role that cannot bypass row-level security. A query without the company set returns nothing. The company is set per database transaction, so a pooled connection can never carry one company's setting into another request.
- Each agent session receives only: that company's connector credentials, tools restricted to read-only, a throwaway working folder, and that company's system profile. No shared memory, no shared files.
- Tool allowlist is explicit. No shell, no file read or write, no web access in sessions that touch company data. Only that company's approved read-only connector tools.
- Credentials are encrypted per company. They never appear in prompts, logs or the UI after saving.
- Session files live in a per-company folder and are copied to the company's own storage prefix, then removed from the server's disk after each run. The database is the source of truth for chat history.
- Automated tests run on every release and must pass: a user from company A cannot fetch any company B card, chat, session, connector, login record or file; an agent session for A, even when told to read B, has no route to B's data.
- Before the first outside company: each session runs in its own container receiving only that company's secrets.

## 9. History, state and audit

Saved per company, never shared across companies:

- **Login history:** user, company, time, IP, device, success or failure, code failures, lockouts, logout. Kept 24 months (my call). Visible to that company's admin and to the super admin.
- **Chats:** every message with company, card, thread, author, time, and the queries the AI ran. One session per thread, resumable. Threads belong to a card in a company, are shared with that company's users, and each message is tagged with its author. Only one message runs in a thread at a time; others queue, so two people writing together cannot corrupt the session.
- **Card state:** every edit keeps who, when and what changed. Play and discovery results are drafts until a person accepts them.
- **Agent runs:** status, duration, tokens and cost, which queries ran.
- **Deletion:** a company admin can delete a thread, which removes the database copy, the session copies and the stored query results. Company offboarding purges everything.
- **Super admin access:** the super admin can see all companies and users and can log in to a company on its behalf (section 17). Every such session is logged and shown in that company's login history.

## 10. Connecting systems

- v1 connectors: Salesforce (OAuth, read-only scopes), HubSpot (OAuth or private app token with read scopes), and an **Operations system** card.
- **Operations system card (v1):** CRM systems cover marketing, sales, quoting and support; shipments, fulfilment, trucking and customs live in the company's operations system. The company admin opens this card and enters its connection (a remote MCP server address or API, with read-only credentials). It stays "Pending approval" until the super admin checks and approves it, then it works like any other connection: tool allowlist, request budget, system profile. Until a company connects one, the operations stage cards in Auto-discovery say "Connect your operations system to investigate this stage" and link to the card.
- **"Other" systems** (beyond CRM and operations): the option is shown on the connections page but greyed out, with the note "Needs super admin approval". A company cannot connect a server address of its own. The super admin approves each new system type before it can be used. This stops anyone pointing the platform at addresses inside the owner's own network.
- For each connection the admin sees the list of available tools and marks which are allowed. Tools that look like they write are off by default. Only allowed read tools reach the agent.
- A connection test and status show on the settings page.
- **Request budget:** each connection has a limit on requests per minute and per day, kept below the company's own system quota (HubSpot and Salesforce cap daily API calls). Discovery and Play slow down or stop when the budget is used, and the settings page shows the usage, so the company's own staff are never locked out of their system.
- **System profile:** after connecting, the agent maps the system: which objects and fields exist, how full they are, stage names, picklist values, volumes. It saves only aggregate statistics and a few masked samples, per company, and refreshes on request. Discovery, Play and Chat all read this profile, since no schema is assumed.

## 11. Board and sample cards

- The existing Board, Table, Summary and Process flow views carry over.
- **No company-specific content anywhere:** the samples and skills are rewritten generically. Remove all names, case numbers, field names and figures from the current board. Keep industry examples that cite public sources.
- **Default card set, owned by the super admin:** the super admin decides which cards a newly created company starts with and what each card says (all card fields), in a "Default cards" editor in the console: add, edit, remove, reorder, preview. A new company's board starts as a copy of the default set at the moment the company is created, with its own state from then on.
- Changing the default set affects only companies created afterwards; existing companies are never changed (my call). The super admin can push a chosen card to an existing company only through "log in as", which is logged like any other action.
- The default set is shown to every new company, so the editor warns that it must not contain any one company's names, figures or customer details. The console still cannot read company boards, so copying a company's card into the default set is done by hand (my call).
- The first default set is the generic sample cards; the super admin edits it from there.
- The owner's own existing board is imported as data into the owner's company, named **"VertexLumia"**, when it becomes the first tenant. It is a normal company instance: only its own users can see it, and it is never part of the code, the skills or the sample cards.
- Card fields: title, what it is, examples, evidence, source or proof, KPIs, impact inputs and result, status, priority, notes.

## 12. Play

- Starts one agent session for that card. Inputs: the card, the company's system profile, and generic conventions.
- The agent plans read-only queries, runs them, and writes a draft of the card fields.
- Every number in the draft references the stored query that produced it. A number must appear in that result, or be computed from stored results by an analysis query (totals, averages, percentages), which is stored too. Unsupported numbers are removed.
- The user sees live progress, can cancel, and accepts or edits the draft. Each run counts against the company's token limits (section 17).

## 13. Chat

- Opens the card's chat thread, resuming that thread's session.
- The shared "card coach" skill asks guiding questions on the issue, root cause, data, impact and resolutions or AI fixes, and can run read-only queries to answer.
- Per card per company, history kept as in section 9.

## 14. Auto-discovery tab

- One card per supply-chain stage and sub-stage. Default list: Marketing, Sales, Quote, Pre-shipping, Support and tracking, Fulfilment, Trucking, Customs release, and others. Editable per company.
- **Run** on a stage: the "stage investigator" skill uses the company's profile and read-only queries to look for bottlenecks, quantifies the impact, and proposes AI use cases.
- Output goes to a **review inbox** as draft use-case cards with evidence (numbers with their queries), the impact estimate and its assumptions, and a proposed automation or AI solution with its quantified benefit and the effort and cost to build it. Accepting moves the card to the matching topic lane with a "discovered" badge.
- **Company assumptions:** estimates of savings and cost need inputs only the company knows (for example hourly staff cost, average order value, cost of an error). The company admin enters them on an assumptions page. Every estimate cites the assumptions it used, and a card with a missing assumption says which one is needed instead of guessing.
- "Run all stages" button. Spending is limited by the super admin's per-company token limits (section 17); there is no separate cap system.

## 15. Stored results, masking, analysis and Excel exports

- Each query result the agent runs is stored per company. The agent never receives a shell or file tools.
- **Connector wrapper:** the agent never calls a connector directly. The server runs each query, applies the row limit and masking, stores the full result, and gives the agent only a summary and a small sample. Large pulls therefore do not pass through the AI, which keeps runs fast and cheap and makes every figure traceable.
- **Retention:** full rows are kept for a default of 30 days (my call for the number), then deleted. Only aggregates remain after that. What expires is the rows: a card's evidence keeps the query text, the run time and the aggregate result, so it stays checkable after the rows are gone. The company admin can change the number of days (1 to 365, my call).
- **Masking happens before fetching, in the server, not in the skill.** A skill is only a request to the AI and could be talked out of it; the connector wrapper enforces masking in code, so masked values never reach the AI, Anthropic or storage.
- **Per-field settings:** for each connected system the company admin sees its fields, each with a "mask" switch. Defaults: on for names, IDs, user names, emails and phone numbers; off for addresses and for business fields (stages, dates, amounts, statuses, counts). Any field can be switched either way; every change is logged.
- **Masked fields are never stored in clear.** A masked field is either not requested at all, or turned into a stable code as it arrives (for example `CUST-7F3A`, made with a secret key per company) and the real value is discarded at once. The same customer gets the same code in every system, so joins across systems still work. No map from codes back to real values is kept, so nobody, including the super admin, can trace a code to a person.
- **Free text** (notes, email bodies) cannot be masked reliably. It is a field like any other: off-limits by default while any masked field exists in that system, and the company admin can allow it, with a warning that it may contain identifying details (my call).
- **Unmasked fields** are stored as fetched, kept for the retention period, and then deleted.
- With masking, exports and card text show codes for masked fields, never real values. A company that needs real values for a field switches its mask off.
- **Analysis tool (read-only):** lets the agent join and aggregate the stored results of several systems with SQL, so joins across systems are done by code and not by the model. It can only see that company's stored results.
- **Export tool (run by the server, not the AI):** the agent asks to export a stored result set as a workbook, naming columns and sheets. The server builds the .xlsx from the stored results and saves it under that company's own storage prefix. The file is logged and shown in the card's history.
- Every figure in an export traces to a stored query, as everywhere else.
- v1 limit: plain, clean workbooks. No AI-written formulas, charts or custom formatting. Richer output waits for the container-per-session sandbox (section 8).

## 16. Build order

0. Foundations: login, one-time codes, companies and roles, row-level security, history tables, isolation tests.
1. Board, generic sample cards, Salesforce, HubSpot and Operations system connections (with super admin approval), system profile.
2. Play and Chat, with the analysis tool and Excel export.
3. Auto-discovery.
4. Container per session, before the first outside company. Until then only the owner's own company ("VertexLumia") is a tenant.
5. Future: the AI twin. A sandbox copy that mimics the company's environment, in which approved solutions are built, tested and visualised. It never writes to production. Needs its own design before any start: which data it copies (masked or synthetic), per-company isolation, and how a tested solution is handed over for the company to deploy itself.

## 17. Super admin console

The super admin account has its own area, hidden from every company user.

- **See everything:** a list of all companies and all their users, with status, last login, connected systems and usage. Content (cards, chats) is viewable through "log in as" below.
- **Log in as a company:** the super admin picks a company and starts a session acting as a company admin of that company. The session is time-limited (60 minutes, my call), shows a clear "acting on behalf of" banner, and ends on logout or timeout. Every action is tagged "by super admin on behalf of" in the history, and each session appears in that company's login history so the company can see it. The super admin never gets a user's password or one-time codes, never sees stored connector secrets in clear, and cannot change or delete the audit records (audit tables are append-only for every application role).
- **Built so it cannot reach company content:** the console connects only to the control database (companies, users, last logins, usage, limits). It has no login to the company data database and no permission to use any company's encryption key. A bug in the console therefore has no company content to leak.
- **"Log in as" goes through the front door:** each company has a built-in support user, marked "Platform support" and visible to that company's admin. "Log in as" starts an ordinary session as that support user, under the same company setting and isolation as any user, with company-admin rights (the owner wants full rights for now, for testing and fine-tuning). The super admin confirms each "log in as" with their second factor. There is no special read-everything path anywhere.
- **Release checks (a failure blocks the release):** the console's role has zero permissions on the company data database; it cannot use any company key; a "log in as" session for company A cannot read company B.
- **Later, if a client demands it:** a separate database per company.
- **Default cards:** the editor for the starting cards of new companies (section 11). It stores the set in the control database, separate from every company's own data.
- **Usage limits per company (settings visible and editable only by the super admin):**
  - tokens: a limit per day, per week and per month;
  - rows: a maximum number of rows returned per query.
- **How limits work:** the agent runner checks the limits before every run and during it. When a token limit is reached the run stops with a clear message, and the company admin is told. When the row limit cuts a result short, the result is marked "truncated", and any figure built from it is flagged so it is never presented as complete (my call). The super admin is warned at 80% of a limit, and a new company starts from default limits the super admin sets (my call).
- **AI settings (super admin only):**
  - **Anthropic API key:** pasted once, stored encrypted (Secrets Manager in production); afterwards the screen shows only the last 4 characters. It can be replaced or removed but never read back, and it never appears in logs, prompts or company screens.
  - **Model:** a platform default model, with an optional different model per company. The agent runner reads the company's model, else the default, at the start of each run.
  - Every change is logged with who and when.
- **Consumption view:** per company, tokens used today, this week and this month (and the cost estimate) against its limits, plus a total across all companies.
- **Company view of usage:** company admins can see their own usage against the limits, read-only (my call).
- Because this access exists, client terms must disclose it (section 18).

## 18. Needed from the owner

- An Anthropic API key under the owner's commercial account, plus review of retention and data terms.
- AWS account details and the AWS region (it matters for client data terms), a domain, and a verified sender address for email. Ask AWS early to move email out of its test mode (it can take days), or one-time codes will reach only a few verified addresses.
- Client terms and a data-processing agreement, checked by a lawyer. They must disclose the super admin's ability to log in to a company, and the limits of masking free text.
- Which operations system to connect first for the VertexLumia company account, and which "other" systems to support later.
- Confirm retention periods (login history, chats, stored query results).
- Product name: VertexLumia (chosen). Still needs a domain check and a trademark search before launch.

## 19. My calls to check

- Login history kept 24 months.
- Chat threads shared within a company, not private per user.
- Super admin console uses its own control database and cannot reach company content; "log in as" works through a per-company support user. Super admin can log in to a company with full company-admin rights, time-limited, fully logged and visible to the company (section 17). The owner wants full rights for now, to test and fine-tune with companies; a view-only default can be revisited later.
- Retention default 30 days. Masking set per field, enforced in the server before fetching; addresses unmasked by default; no code-to-name map kept.
- "Other" systems greyed out until the super admin approves them.
- No web access in data sessions.
- Numbers without a source query are removed from drafts.
- System profile stores aggregates and masked samples only.
- TypeScript, Postgres and Fargate or EC2; infrastructure as code with separate dev and production.
- Connector calls go through a server wrapper that stores results and shows the AI only a summary and sample.
- Request budgets per connection, a queue per chat thread, and an assumptions page per company.
- Excel export is built by the server from stored results, not by the AI. Plain workbooks in v1.
- Default card set: edited by the super admin, copied into a company only at creation; later edits don't change existing companies.
# Connection data dictionaries

Each connection has a company settings record and a super-admin dictionary record. Company admins control the industry, sub-industry, and sample size. Company users can edit the connection's own instructions. The public classification request uses the company name and the available industry labels. AI suggestions are presented for confirmation and do not write the company's settings automatically.

The super-admin library keys a base template by industry, sub-industry, and system. Freight forwarding includes reviewed [Salesforce](dictionaries/freight-forwarding/salesforce.md), [HubSpot](dictionaries/freight-forwarding/hubspot.md), and [operations MCP](dictionaries/freight-forwarding/operations.md) starting points with [common and provider-specific instructions](dictionaries/freight-forwarding/instructions.md). Base edits apply to future drafts and template copies. A connection's existing approved text stays available when a new draft is generated. Changing credentials invalidates the review and clears the pending draft. Disconnecting removes both the connection dictionary and its settings.

Draft generation combines the selected base, discovered schema, company instructions, and bounded sample evidence. The default sample size is 20 and the maximum is 100 per object. The sampling plan requests structured data and respects saved masking overrides. Masked or excluded values are omitted from model input. Each record passed to the model contains values for up to 30 selected fields. Raw sample rows are transient. The model is instructed to distinguish discovered definitions from inferred business meanings and to flag unknown relationships and metric definitions. The super admin checks those claims with the business and saves the reviewed dictionary and internal instructions. Only real super-admin sessions can read or edit either, including the pending draft. Connection users see their own instructions and settings.

The dictionary agent drafts separate Markdown for the data dictionary and the company-specific query instructions. It compares sample patterns with relationship metadata, including Salesforce references and discoverable custom objects, HubSpot association labels when allowed, and references exposed by the typed MCP contract. It records the object and field API names, direction and cardinality where supported, and identifies relationships that still need business confirmation.

When two or more systems have passed their connection checks, VertexLumia starts a company-level cross-system mapping draft. The job uses the connected systems' available schemas, bounded permitted samples, and dictionary and instruction context. It compares object grain, source-of-truth decisions, semantic equivalents, and candidate joins. A mapping such as HubSpot Deal to Salesforce Opportunity describes equivalent business concepts. A verified shared key and appropriate grain are required before treating individual records as matches. Missing metadata and sample visibility are called out in the draft.

The super admin reviews and approves the company mapping separately from each connection dictionary. The latest approved mapping remains in use while a new draft awaits review. Replacing credentials or disconnecting a system clears the mapping so the planner cannot use it with a different account or system set. The query planner receives approved mapping Markdown internally when planning sample reads on a selected connection. Those reads are still limited to that connection and do not perform live cross-system joins.

Hosted CRM MCP sign-in uses Authorization Code with PKCE and a short-lived, single-use state bound to the company, user, provider, and session. HubSpot uses its hosted MCP connector. Salesforce can use SObject Reads for query-only access or SObject All when the company needs to choose among available create and update tools. Newly discovered hosted tools start with read tools selected and write tools off. HubSpot write permission is opt-in for its recognized CRM mutation tool. No write action is invoked by the dictionary workflow.

### Typed read tools for MCP sampling

An approved MCP endpoint may expose `vertex_list_objects` with no arguments and a structured result containing `objects`. Each object has a `name`, optional `label` and `count`, and `fields`. Each field has a `name`, `type`, and optional `label`, `freeText`, and `references` array. The companion `vertex_read_records` accepts `object`, `fields`, and `limit`, and returns `{ "records": [...] }`. Both tools must appear in the permitted tool list. VertexLumia requests only permitted fields and drops unexpected fields before passing sample values to the model. Other servers can still be profiled by their tool catalog. HubSpot discovery also attempts to normalize its native schema when it is available in the typed shape.

Connection admins can run a bounded sample analysis on a reviewed MCP connection. A planning model uses the approved dictionary and both instruction sources to select up to three objects and permitted fields. The server validates those selections against live schema and masking rules, then makes read calls. The answer model receives the resulting sample, evidence metadata, and the company's own instructions. Internal dictionary and instruction text are confined to planning. The analysis reports sample coverage. Broad queries and cross-system joins require a separate analytics workflow.
