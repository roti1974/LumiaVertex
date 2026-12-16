# VertexLumia

A secure, multi-company web app that connects to each company's own business systems (for example HubSpot, Salesforce) and uses an AI agent to find bottlenecks, propose AI use cases per supply-chain stage, and work through roadmap cards with guided chat.

Status: phase 0 (foundations) is merged; phase 1a (browser screens, the roadmap board, default cards and board import) and phase 1b (connections to HubSpot, Salesforce and an operations system, system profile, masking settings) are built on their branch.

- Design draft: [docs/design.md](docs/design.md)

## Run locally

1. Start Postgres 16 (`docker compose up -d`, or a local install with a superuser matching `PG_ADMIN_USER` / `PG_ADMIN_PASSWORD`).
2. Copy `.env.example` to `.env` and adjust. The dev defaults work with the compose file. Tests read `TEST_PG_ADMIN_URL` and create throwaway databases.
3. `npm ci`
4. `npm test` (also `npm run typecheck`).

## Production settings

Set `APP_ENV` explicitly: `production` everywhere except local development (`dev`) and tests (`test`). The server and scripts refuse to start when it is unset or not one of `dev`, `test`, `production`. Outside `dev`/`test` the server refuses to start when any of `APP_DATA_PASSWORD`, `APP_CONTROL_PASSWORD`, `CONSOLE_ROLE_PASSWORD`, `TOTP_ENC_KEY`, `SETTINGS_ENC_KEY` or `CONNECTOR_ENC_KEY` is missing or still set to its development default, when `PG_ADMIN_PASSWORD` is the development default, or when mail is not configured. Mail goes through Amazon SES v2: set `SES_FROM` and `SES_REGION` (or `AWS_REGION`); AWS credentials come from the standard provider chain. The console mailer (prints codes and links to stdout) is refused outside `dev`/`test`.

The server does not need `PG_ADMIN_PASSWORD`; only the migration and break-glass scripts do.

`npm run migrate` creates missing database roles with the configured passwords. It never changes the password of a role that already exists unless `MIGRATE_SET_ROLE_PASSWORDS=1` is set (use that to rotate them).

`TRUST_PROXY` controls whether the client IP (used for rate limits and login history) is taken from `X-Forwarded-For`. Unset means it is ignored. Prefer a comma-separated list of the proxy's IPs/CIDRs; a hop count (for example `1`) is accepted but should only be used when the app is reachable solely through the proxy. `true` is never accepted.

## Lost authenticator (break-glass)

- A company user: their company admin uses `POST /company/users/:id/reset-totp`; a super admin can also use `POST /console/users/:id/reset-totp` (needs the super admin's own authenticator code).
- A super admin who has lost their authenticator, with no other super admin to reset it: on a machine with the admin database credentials (`PG_ADMIN_USER`, `PG_ADMIN_PASSWORD`, `PG_HOST`, `CONTROL_DB`, `APP_ENV` and the other production settings), run

  ```
  npx tsx scripts/reset-super-admin-totp.ts <super-admin-email>
  ```

  It clears that super admin's authenticator, ends their sessions and writes a `totp_reset` audit row (via `break_glass`). At their next sign-in they must set up a new authenticator before getting a session.

Every reset clears the authenticator, its failure count and lock, ends the user's sessions and is audited. Enabling an authenticator from a signed-in session needs the code emailed by `/auth/totp/setup` as well as a code from the app, and is audited (`totp_enabled`).

## Behaviour notes

- "Log in as" replaces the super admin's session cookie in that browser. When finished acting for a company, sign out and sign in again as the super admin.
- Rate limit: 20 requests per minute per IP on each unauthenticated auth route (`/auth/login`, `/auth/verify`, `/auth/totp/setup`, `/auth/totp/confirm`, `/auth/reset/start`, `/auth/reset/finish`, `/invites/accept`), counted separately per route.
- Emailed codes are also capped per account and purpose (sign-in, password reset, authenticator setup): at most 10 codes sent and 20 wrong codes in any 24 hours. Reaching either pauses that flow for the account until the window passes; the user is emailed once and the responses stay the same as usual.
- Mail is sent in the background; a failed send is logged (subject and error only) and does not fail the request.
- Re-inviting a removed user to the same company is allowed; accepting reactivates the same account with the new password (authenticator cleared). An address belonging to another company, active or removed, gets the usual response and no invitation.
- Suspending a company ends its sessions; unsuspending (`POST /console/companies/:id/unsuspend`) lets its users sign in again but does not revive old sessions.

## Open the app

On the server the app listens only on 127.0.0.1:4000 (see `scripts/setup-server.sh`). Until there is a domain with HTTPS, open it through an SSH tunnel from your laptop: your usual SSH command for the server plus `-L 4000:127.0.0.1:4000`. Then browse to http://localhost:4000.

On a dev server (`APP_ENV=dev`) sign-in codes and invitation links are printed to the service log until AWS email is set up: `sudo journalctl -u vertexlumia -f`.

The first super admin is created with `npm run seed` (needs `SUPER_ADMIN_EMAIL`), which prints a one-time invitation link. At first sign-in the super admin sets up an authenticator app from the QR code.

The front end is plain HTML, CSS and ES modules in `public/` with no build step. Front-end tests run in happy-dom (`tests/web/`), and `tests/e2e/smoke.test.ts` drives the whole journey in Chromium (it skips with a message if Chromium is not installed; `npx playwright install chromium`).

## Import an existing board

A one-off command writes an exported board (JSON, `{ "cards": [...] }` with the current board's field names) as one company's cards, through that company's row-level security:

```
npm run import-board -- --company "VertexLumia" --file /path/export.json [--replace] [--rename OldName=NewName]
```

Every card is checked before anything is written. It refuses when the company already has cards unless `--replace` is given. `--rename` replaces a word (whole word, any case) in every text field. The export holds company content: never commit it, and delete it from the server after importing.

## Connections

Each company chooses which of its systems to connect: none, one or several (Connections page, company admins). Every connection shows its status on its card and as a light beside "Connections" in the header on every page; admins can Check now, Reconnect or Remove. When an admin opens the page, connections not checked in the last 10 minutes are checked again.

- **HubSpot:** a private app access token with read scopes.
- **Salesforce:** sign-in with a connected app. Set `SALESFORCE_CLIENT_ID` and `SALESFORCE_CLIENT_SECRET` (and `SALESFORCE_LOGIN_URL` for a sandbox), and register `APP_BASE_URL` + `/connections/salesforce/callback` as the app's callback URL (OAuth scopes `api` and `refresh_token`, PKCE on). `APP_BASE_URL` must be the address in the browser, for example `http://localhost:4000` through the SSH tunnel.
- **Operations system:** a remote MCP server address (https) and an optional read-only token. It is only called after the super admin approves that exact address (Console, Approvals).

Secrets are encrypted with a key per company derived from `CONNECTOR_ENC_KEY` and are never shown again (last 4 characters only). Tools that look like they change data are listed but cannot be allowed. Each connection has a request budget per minute and per day. "Build profile" saves aggregates only (objects, fields, how full they are, pick-list values, counts), and the masking table per field starts from the defaults in design section 15.

## Connection data dictionaries

After connecting, open **Industry, sampling and company instructions**. A company admin can get an industry suggestion from public information, confirm the industry and sub-industry, choose 1–100 sample records per object, and generate a draft. Suggestion and draft generation use the platform Anthropic settings. Company users can save their own instructions from the same section.

In the super-admin console, **Data dictionaries** opens the base template library. **Companies → Review connection dictionaries** opens the selected company's live profile, AI draft, and the dictionary editor. Copy a base or draft into the editor, check the mappings with the business, and save the reviewed version. Reconnecting marks the dictionary for review again. The freight-forwarding source templates are available for [Salesforce](docs/dictionaries/freight-forwarding/salesforce.md), [HubSpot](docs/dictionaries/freight-forwarding/hubspot.md), and [operations MCP](docs/dictionaries/freight-forwarding/operations.md), with [shared and provider-specific instructions](docs/dictionaries/freight-forwarding/instructions.md).

AI creates separate drafts for the connection dictionary and company-specific query instructions. After two or more systems pass connection checks, VertexLumia starts a cross-system mapping draft in the background. Regenerating a connection dictionary refreshes the mapping draft. In **Review connection dictionaries → Cross-system mapping**, a super admin can edit and approve the Markdown. Query planning reads the approved mapping to resolve concepts and sources of truth. A business equivalent such as HubSpot Deal and Salesforce Opportunity still needs a verified record key before the systems can be joined.

For HubSpot hosted MCP OAuth, configure `HUBSPOT_MCP_CLIENT_ID` and `HUBSPOT_MCP_CLIENT_SECRET` from a [HubSpot custom MCP connector](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/create-a-custom-mcp-connector). Register `APP_BASE_URL` plus `/connections/hubspot/callback` in that connector. Without those values, the HubSpot card uses the private-app token flow. For Salesforce hosted MCP OAuth, use the consumer key of a [registered Salesforce agent](https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/setup-overview.html) as `SALESFORCE_CLIENT_ID`. Set `SALESFORCE_MCP_URL` to the org's [SObject Reads URL](https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/sobject-reads.html) or [SObject All URL](https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/sobject-all.html), and register the existing Salesforce callback. Set `SALESFORCE_CLIENT_SECRET` if the agent requires a secret. Omitting `SALESFORCE_MCP_URL` keeps the Salesforce REST OAuth flow. Existing connections need to reconnect to switch transport.

CRM REST connections can sample their supported objects. An approved MCP endpoint can provide typed samples by exposing `vertex_list_objects` and `vertex_read_records`, documented in the [design](docs/design.md#connection-data-dictionaries). A hosted provider that only exposes its tool catalog may produce a schema-only or tool-only draft. Review coverage before approving it. After review, the connection admin can ask a sample-analysis question from the same connection section. The approved dictionary and instructions guide what the MCP client reads. Draft generation and sample analysis use read tools exclusively.

## Base Company reference library

Run the database migrations and install Python with `openpyxl` where you prepare the import. Run `npm run import-freight-reference -- "<reference folder>"` with the application's database and encryption settings. The importer creates **Base Company** and loads the **Supply chain → Freight forwarding** board and encrypted source files. It adopts the previous sample tenant in place if it contains the same reference set. Repeating the import preserves the board.

For a hosted app, add `--package "<private output.json>"` to the import command. Upload that file in **Super Admin → Base Company**. The package contains the original source files. Keep it out of Git.

The Base Company console shows the reference inventory and lets super admins edit reusable guides for each industry and sub-industry. Play and Chat in other companies use matching guides from their connection settings. The original records and historical evidence stay scoped to Base Company.

Open any card in the sample tenant and select **Play & Chat**. Play builds a draft for the card editor and Chat keeps a shared history for that card. Both use the current card, related examples, and relevant reference guidance. The initial evidence reader computes timing metrics from the pricing workbook's opportunity list. Evidence shows the worksheet, field, calculation coverage, and dates. Downloads reproduce the selected evidence in Excel. Play and Chat require the Anthropic key configured in **Console → AI settings**. Live connector reads and cross-system analysis require the next increment.

## Keeping the server up

On the server, in the app folder, run once: `bash scripts/install-server-care.sh main`. It deploys the branch now, makes systemd restart the app whenever it stops, installs auto-deploy (new commits on the checked-out branch every 2 minutes, with migrations, restart, health check and rollback) and a watchdog that restarts the app if it stops answering for a minute. `bash scripts/status.sh` shows the branch, deployed commit, service state and the last deploy and watchdog logs.

## CI

`.github/workflows/ci.yml` runs type checking and the full test suite, including the cross-company isolation suite (`tests/isolation/`), against Postgres 16 on every push and pull request. To make a failing run block merges, the owner must enable branch protection on `main` in GitHub settings (Settings, Branches) and require the `CI / test` status check. That setting cannot be made from the repository.
