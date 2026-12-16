# VertexLumia Phase 1b: Connections Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Company admins connect HubSpot, Salesforce and an operations system (MCP server, approved by the super admin) read-only; see status and tests; choose allowed tools and request budgets; build a system profile; set masking per field.

**Architecture:** Connection rows, encrypted secrets, budgets, usage, profiles and masks live in the data database under row-level security. Operations-address approvals live in the control database so the console (control only) can decide them; the app reads the approval when it shows or uses a connection. All calls to outside systems go through small adapter modules with an injectable `fetch`, a timeout, no redirects, and the connection's request budget.

**Tech Stack:** as phase 1a. No new runtime dependency (the MCP client is a small JSON-RPC over HTTP client).

**Spec:** `docs/superpowers/specs/2026-12-16-phase1b-connections-design.md`.

## Global Constraints
- Secrets (tokens, refresh tokens, client secrets) never appear in an API answer, log, audit detail or error message. Answers show `last4` only.
- Per-company key: HKDF-SHA256(CONNECTOR_ENC_KEY, salt = company id, info = "vl-connector-v1"), AES-256-GCM (src/crypto/gcm.ts).
- Network calls: 15 s timeout, `redirect: 'manual'` (a redirect is an error), response bodies capped at 5 MB.
- Operations address: https only (http://localhost or 127.0.0.1 allowed only when APP_ENV is dev or test); a connection with an unapproved address makes no network call.
- Write-like tools are locked off. HubSpot/Salesforce tool lists are fixed read tools.
- Company admins change connections; members may read status (`GET /connections`).
- No company-specific content in code, fixtures or tests.

## Review Focus
1. A token saved for company A is never readable by company B, the console, or any answer. → Tasks 2, 4, 10.
2. An unapproved or changed operations address never gets a request. → Tasks 4, 6.
3. Salesforce OAuth `state` is single-use, bound to the session and company, and expires in 10 minutes. → Task 5.
4. A budget that is used up stops the call before the network. → Task 3.

## Tasks
- [x] **Task 1: key derivation and config.** `CONNECTOR_ENC_KEY` (32 bytes base64, dev default, required outside dev/test); optional `SALESFORCE_CLIENT_ID`, `SALESFORCE_CLIENT_SECRET`, `SALESFORCE_LOGIN_URL` (default https://login.salesforce.com). `src/crypto/companyKey.ts`. Tests: different companies → different keys; round trip; wrong company cannot decrypt.
- [x] **Task 2: migrations.** `db/data/004_connections.sql`: `connections` (one per company and kind), `connection_events`, `connection_usage`, `system_profiles`, `field_masks`, all with RLS; app_data cannot delete events. `db/control/013_connection_approvals.sql`: `connection_approvals` (company, address, requested_by, status, decided_by, note); app_control insert/select, console_role select/update(status, decided_*, note). Tests: RLS isolation; console role has no data access.
- [x] **Task 3: adapters.** `src/connectors/{http,budget,writeLike,hubspot,salesforce,mcp,catalog}.ts`: `test`, `listTools`, `profile` per kind; budget check-and-count in one statement. Tests with a fake fetch.
- [x] **Task 4: connection routes.** `src/routes/connections.ts`: `GET /connections`, `PUT /connections/hubspot`, `PUT /connections/operations`, `DELETE /connections/:kind`, `POST /connections/:kind/test`, `PUT /connections/:kind/tools`, `PUT /connections/:kind/budget`. Each change in `connection_events` and `audit_events` (no secrets).
- [x] **Task 5: Salesforce OAuth.** `POST /connections/salesforce/start` → authorize URL (PKCE S256, state), `GET /connections/salesforce/callback` → token exchange, saves encrypted refresh/access token and instance URL, redirects to `/#/connections`. Token refresh on 401.
- [x] **Task 6: console approvals.** `GET /console/approvals`, `POST /console/approvals/:id/approve|reject`. Audit.
- [x] **Task 7: system profile.** `POST /connections/:kind/profile` builds and stores aggregates; `GET /connections/:kind/profile`.
- [x] **Task 8: masking.** `GET /connections/:kind/masks` (profile fields with defaults), `PUT /connections/:kind/masks` (changes kept with who/when).
- [x] **Task 9a: status everywhere (owner, 13:28).** Zero or more systems per company; status on each card and as a header light on every page; Check now, Reconnect, Remove; re-check on open after 10 minutes. Web tests.
- [x] **Task 9: screens.** `public/js/pages/connections.js` (+ profile and masks panels), `public/js/pages/console/approvals.js`, menu entries. Web tests.
- [x] **Task 10: isolation, e2e, docs.** Cross-company tests for every new route; e2e step; README; design status.
