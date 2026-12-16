# Phase 1b: connecting systems — design

Date: 2026-12-16. Status: the owner asked to start ("move to next phase", 13:19). Parent spec: docs/design.md (phase 1, sections 8, 10, 15, 17).

## Intent
Let a company admin connect the company's own systems (HubSpot, Salesforce, an operations system) read-only, see that each connection works, decide which tools the AI may use and how many requests it may make, and see what is in each system (the system profile). Masking settings per field are set here, before any AI feature (phase 2) reads data.

HTTPS is not a prerequisite for building or testing this: HubSpot and Salesforce both accept `http://localhost` return addresses, so the owner tests through the SSH tunnel. HTTPS on lumiavertex.com is required before any outside company uses the app.

## What the owner will see
- **Each company chooses its systems** (owner, 13:28): none, one or several. Every connection shows its status at all times — on its card and as a light beside "Connections" in the header on every page (green: all connected, amber: one needs attention, grey: none set up) — and offers **Check now**, **Reconnect** (enter new credentials, sign in again, or change the address) and **Remove** (deletes its credentials and profile). Opening the page as an admin re-checks connections not checked in the last 10 minutes.
- **Connections page** (company admins; members see status only): one card per system — HubSpot, Salesforce, Operations system, and "Other" greyed out with "Needs super admin approval".
  - **HubSpot:** paste a private app access token (read scopes). Saved encrypted; afterwards only the last 4 characters show. Replace or remove.
  - **Salesforce:** "Connect" signs in to the company's Salesforce org (OAuth, read-only use) and returns to the page. Disconnect.
  - **Operations system:** enter a remote MCP server address and an optional read-only access token. Status "Pending approval" until the super admin approves that exact address; changing the address asks again.
  - Each connection shows status, "Test connection" with the result and time, the tools it offers with an allow switch each (tools that look like they write are off and cannot be switched on), and a request budget (per minute, per day) with today's use.
- **System profile** per connection: "Build profile" maps objects, fields with type and how full they are, picklist/stage values, record counts. Only aggregates are kept, never records.
- **Masking settings** per connection: the profile's fields, each with a mask switch. Defaults on for names, IDs, user names, emails, phones; off for addresses and business fields; free-text fields are "off-limits" until allowed. Every change is kept with who/when.
- **Console → Approvals** (super admin): pending operations-system addresses with company, address, who asked, when; Approve or Reject with an optional note. The console never sees the access token.

## Rules
- Connections, secrets, budgets, profiles and masking settings are company content: data database, row-level security, `withCompany` only.
- Secrets are encrypted with a per-company key derived from `CONNECTOR_ENC_KEY` (HKDF-SHA256 with the company id). They never leave the server: no API answer, log line or audit entry contains them. (Production moves the master key to KMS/Secrets Manager.)
- Approval of an operations address lives in the control database (the console has no data access). The app reads it when it shows or uses a connection; a connection whose current address is not approved never makes a network call.
- Only the server calls external systems, with timeouts, through the connection's request budget. HubSpot and Salesforce hosts are fixed (api.hubapi.com, the org's `*.my.salesforce.com` instance from OAuth); operations addresses must be `https://` (plain `http://localhost` only in dev/test) and approved.
- Read-only: the tool catalogue for HubSpot and Salesforce is a fixed list of read tools. For an MCP server, tools are listed from the server; any tool whose name or description suggests writing (create, update, delete, write, send, post, put, patch, remove, set, insert, upsert, archive, merge) is shown but locked off.
- Masking is enforced later by the connector wrapper (phase 2) from the settings saved here.

## Non-goals (1b)
Running queries for Play/Chat/discovery, storing query results, the analysis and export tools (phase 2). KMS. "Other" system types.
