# VertexLumia Phase 1a: Screens Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Browser screens for everything phase 0 does, plus the roadmap board with per-company cards, a super-admin-owned default card set copied to each new company, and a one-off import of the owner's existing board.

**Architecture:** The existing Fastify app also serves a static front end from `public/`: plain HTML, CSS and ES modules, no build step, no framework, calling the existing JSON API. Cards get real fields, version checks and edit history in the data database. The default card set lives in the control database; at company creation the console snapshots it into the control database, and the app copies that snapshot into the company's data the first time its board is opened, so the console still never touches company data.

**Tech Stack:** Node 22, TypeScript, Fastify 5 (+ `@fastify/static`), Postgres 16, `qrcode` (server-side SVG), Vitest + `happy-dom` for front-end modules, Playwright (Chromium) for one end-to-end smoke test.

**Spec:** `docs/superpowers/specs/2026-12-16-phase1a-screens-design.md` (parent: `docs/design.md`).

## Global Constraints

- Product name "VertexLumia" in every page title and header. "Powered by Claude" only beside AI features (Play, Chat, Auto-discovery placeholders). Never "Claude Code".
- No company-specific content in code, seeds, sample cards, fixtures or tests. Generic names only (Acme, Globex).
- No front-end build step and no framework. No third-party scripts, fonts, stylesheets or images; everything served from `public/`.
- Content-Security-Policy on every response: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`. Also `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`. No inline `<script>` or `style=` attributes.
- User and company data are put on the page only through `textContent` / `setAttribute` / `createElement`; never `innerHTML` with data.
- CSRF token kept in memory only (a module variable), sent as `x-csrf-token` on every POST/PUT/PATCH/DELETE. Cookies unchanged from phase 0.
- Card fields (spec §11): `title` (1–200), `what`, `examples`, `evidence`, `sourceProof`, `kpis`, `impactInputs`, `impactResult`, `notes` (each 0–10,000 chars), `status` in `idea | assessing | planned | in_progress | live | parked`, `priority` in `high | medium | low`, `lane` (topic lane, 1–80 chars), `stage` (supply-chain stage, 0–80 chars), `position` (integer for ordering).
- Default card set changes affect only companies created afterwards.
- The owner's board export file is never committed.
- App listens on 127.0.0.1:4000 on the server; the owner uses an SSH tunnel. Works in current Chrome, Edge, Safari, Firefox at ≥1280 px wide.

## Review Focus

1. Card text containing `<script>`, `<img onerror>` or `"` must show as literal text in every view and the drawer, never run. → Task 8.
2. A session that expires mid-use (idle 30 min) must send the user to the sign-in screen with a message, not leave a blank or broken page. → Task 6.
3. Two people saving the same card: the second save gets 409 and the screen tells them to reload, nothing is silently overwritten. → Tasks 2 and 8.
4. A company created before a default-card edit keeps the cards it was created with. → Task 3.
5. During "log in as", the acting banner is always visible and the console menu is hidden. → Task 6.

---

## File Structure

```
db/data/003_cards_fields.sql      card fields, version, position, card_events, board_seeded
db/control/012_default_cards.sql  default_cards, company_card_seed, generic sample set
src/http/static.ts                @fastify/static for public/, security headers hook
src/routes/me.ts                  GET /me
src/routes/cards.ts               (rewrite) list/create/update/delete/history + first-load seeding
src/cards/schema.ts               zod schema and DB<->API mapping for card fields (shared)
src/cards/seed.ts                 copySeedIfNeeded(companyId)
src/console/defaultCards.ts       console CRUD + reorder for default cards
scripts/import-board.ts           one-off import of an exported board JSON
public/index.html                 app shell (single page, hash routes)
public/css/app.css
public/js/api.js  router.js  layout.js  dom.js
public/js/pages/{login,code,totp,totpSetup,reset,invite}.js
public/js/pages/{board,table,summary,flow,cardDrawer}.js
public/js/pages/{companyUsers,loginHistory}.js
public/js/pages/console/{companies,companyDetail,aiSettings,defaultLimits,defaultCards}.js
tests/web/*.test.ts (happy-dom)   tests/routes/*.test.ts   tests/e2e/smoke.test.ts
```

---

### Task 1: Static front end, security headers and `GET /me`

**Files:** Create `src/http/static.ts`, `src/routes/me.ts`, `public/index.html`, `public/css/app.css`; Modify `src/app.ts`, `package.json`; Test `tests/routes/static.test.ts`, `tests/routes/me.test.ts`

**Interfaces:**
- Produces: `GET /` → `public/index.html`; static files under `/css/*`, `/js/*`. `GET /me` → 401 `{error:'unauthenticated'}` or 200 `{ email: string, role: 'super_admin'|'company_admin'|'member', companyId: string|null, companyName: string|null, acting: { superAdminEmail: string } | null, totpEnabled: boolean }`.

- [x] **Step 1: Failing tests:** `GET /` returns 200 `text/html` containing `<title>VertexLumia</title>` and no inline `<script>` without `src`; every response (incl. 404 and `/auth/login`) carries the exact CSP string from Global Constraints plus `x-content-type-options: nosniff` and `referrer-policy: no-referrer`; `GET /me` without a session → 401; as a company member → its email, role `member`, company name, `acting: null`; as an acting session → `role: 'company_admin'`, `acting.superAdminEmail` = the super admin's email.
- [x] **Step 2:** Run `APP_ENV=test npx vitest run tests/routes/static.test.ts tests/routes/me.test.ts` → FAIL.
- [x] **Step 3: Implement** `registerStatic(app)` (add dependency `@fastify/static`; headers via an `onSend` hook so API responses get them too) and `meRoutes(app, { control })` (reads users/companies on the control pool; acting email from `users` by `session.actingSuperAdminId`). `index.html` is a shell with `<header id="app-header">`, `<main id="app">` and `<script type="module" src="/js/router.js">`.
- [x] **Step 4:** Run → PASS; full suite and `npx tsc --noEmit` clean.
- [x] **Step 5: Commit** `git commit -m "Serve the front end with strict security headers; add GET /me"`

### Task 2: Card fields, versions and edit history

**Files:** Create `db/data/003_cards_fields.sql`, `src/cards/schema.ts`; Rewrite `src/routes/cards.ts`; Test `tests/routes/cards.test.ts`

**Interfaces:**
- Produces: `type CardFields` (all fields from Global Constraints, camelCase), `cardInput: z.ZodType<CardFields>` (create: `title` and `lane` required, others optional with defaults `status:'idea'`, `priority:'medium'`, strings `''`), `cardPatch` (any subset, plus required `version: number`), `rowToCard(row) → Card` where `Card = CardFields & { id, version, createdAt, updatedAt, updatedBy: string|null }`.
- Routes (session required, 401 otherwise; all through `withCompany`): `GET /cards` → `{ cards: Card[] }` ordered by `lane, position, created_at`; `POST /cards` → 201 `{ card }`; `PATCH /cards/:id` → 200 `{ card }` or 409 `{error:'version_conflict', card}` when `version` ≠ stored; `DELETE /cards/:id` (company_admin only) → 204; `GET /cards/:id/history` → `{ events: [{ at, userEmail, actingSuperAdmin: boolean, changes: { field: { from, to } } }] }`.
- Migration: add the columns with defaults, `version int not null default 1`, `updated_at`, `updated_by uuid`; table `card_events(id, company_id, card_id, user_id, acting_super_admin_id, changes jsonb, created_at)` with the same forced RLS policy as `cards`; table `board_state(company_id primary key, seeded_at)` with the same RLS; grants to `app_data` (select/insert on `card_events`, no update/delete). Existing `body` column renamed to `what`.

- [x] **Step 1: Failing tests:** create with all fields round-trips; missing `title` or `lane` → 400; `status: 'done'` → 400; 10,001-char `notes` → 400; PATCH with the current version → version+1 and a `card_events` row whose `changes` lists only the changed fields with from/to; PATCH with a stale version → 409 with the current card; member DELETE → 403, admin DELETE → 204; company A cannot GET, PATCH, DELETE or read history of B's card (404); acting session edits are flagged `actingSuperAdmin: true` in history; history returns the editor's email.
- [x] **Step 2:** Run `APP_ENV=test npx vitest run tests/routes/cards.test.ts` → FAIL.
- [x] **Step 3: Implement** migration, `src/cards/schema.ts`, and the routes. Update the version with `update ... where id=$1 and version=$2 returning *` (409 when no row). User emails for history are read from the control pool by id.
- [x] **Step 4:** Run → PASS; full suite (update `tests/isolation/crossCompany.test.ts` and `tests/console/loginAs.test.ts` for the new create body) and tsc clean.
- [x] **Step 5: Commit** `git commit -m "Cards: full fields, version checks and edit history"`

### Task 3: Default card set and first-load copy

**Files:** Create `db/control/012_default_cards.sql`, `src/console/defaultCards.ts`, `src/cards/seed.ts`; Modify `src/companies.ts`, `src/routes/cards.ts`, `src/app.ts`; Test `tests/console/defaultCards.test.ts`, `tests/routes/cardSeed.test.ts`

**Interfaces:**
- Control tables: `default_cards(id uuid pk, position int, fields jsonb, updated_at)`; `company_card_seed(company_id pk references companies, cards jsonb, created_at)`. `console_role`: select/insert/update/delete on `default_cards`, insert on `company_card_seed`. `app_control`: select on `company_card_seed`.
- Migration inserts 12 generic sample cards (written fresh, generic supply-chain topics: quote turnaround, document checks, shipment status updates, exception alerts, customs paperwork readiness, carrier rate comparison, lead follow-up, support ticket triage, invoice matching, delay prediction, booking data entry, customer onboarding), each with `title`, `lane`, `stage`, `what`, `examples`, `kpis`, `status:'idea'`, `priority`. No company names or figures.
- Console routes (real super admin only, 404 otherwise, as in phase 0): `GET /console/default-cards` → `{ cards: [{id, position, ...CardFields}] }`; `POST /console/default-cards` → 201; `PUT /console/default-cards/:id`; `DELETE /console/default-cards/:id` → 204; `PUT /console/default-cards/order {ids: string[]}` (must be exactly the current id set, else 400). Each change writes an `audit_events` row. Validation reuses `cardInput` from Task 2.
- `createCompany` also inserts into `company_card_seed` the current default set (in the same transaction).
- `copySeedIfNeeded(data: Pool, control: Pool, companyId: string): Promise<void>` — called at the start of `GET /cards`; inside `withCompany`: `insert into board_state ... on conflict do nothing returning company_id`; only when that row was inserted, read the snapshot (control pool) and insert the cards. Concurrent first loads copy once.

- [x] **Step 1: Failing tests:** console CRUD and reorder round-trip; company admin / acting session on `/console/default-cards` → 404; reorder with a missing id → 400; a new company's first `GET /cards` returns the default set; two parallel first loads produce one copy; editing the default set after company A exists leaves A's cards unchanged while company B created afterwards gets the edit; a company whose seed is empty gets an empty board; console code still imports nothing from `withCompany` (existing structural test passes).
- [x] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS; full suite and tsc clean.
- [x] **Step 5: Commit** `git commit -m "Default card set owned by the super admin, copied to new companies on first board load"`

### Task 4: Authenticator QR code

**Files:** Modify `src/routes/auth.ts` (`/auth/totp/setup`); Test `tests/auth/totp.test.ts`

**Interfaces:** `/auth/totp/setup` response becomes `{ uri: string, qrSvg: string }` (`qrSvg` = `qrcode.toString(uri, { type: 'svg', margin: 1 })`, dependency `qrcode` + `@types/qrcode`).

- [x] **Step 1: Failing test:** setup response has `qrSvg` starting with `<svg` and containing no `<script`; existing assertion that the response holds only the URI is updated to keys `['qrSvg','uri']`.
- [x] **Step 2–4:** Run → FAIL; implement; run → PASS, suite and tsc clean.
- [x] **Step 5: Commit** `git commit -m "Return a QR code for authenticator setup"`

### Task 5: Board import command

**Files:** Create `scripts/import-board.ts`, `src/cards/importBoard.ts`; Modify `package.json` (`"import-board": "tsx scripts/import-board.ts"`), `README.md`; Test `tests/cards/importBoard.test.ts`

**Interfaces:**
- Export format (JSON): `{ cards: Array<{ title, what?, ex?, proof?, ev?, notes?, pri?, status?, area?, stage? }> }` (field names of the current board). Mapping: `ex→examples`, `proof→sourceProof`, `ev→evidence`, `area→lane` (default `'General'`), `pri` (`H|M|L` or words) → `priority`, unknown status → `'idea'`.
- `importBoard(data: Pool, control: Pool, p: { companyName: string, cards: unknown[], replace: boolean, replaceText?: [from: string, to: string] }): Promise<{ imported: number }>`: finds the company by exact name (error if none or several); refuses when the company already has cards unless `replace`; writes in one `withCompany` transaction, marks `board_state` seeded, records one audit row. Every text field has `replaceText` applied (case-insensitive, whole words).
- CLI: `npm run import-board -- --company "VertexLumia" --file /path/export.json [--replace] [--rename Ship4wd=VertexLumia]`.

- [x] **Step 1: Failing tests:** mapping of every field; invalid card (empty title) is reported with its index and nothing is written; existing cards without `--replace` → error and no change; `replaceText ['Acmeco','Globex']` replaces in all fields; imported board is visible only to that company.
- [x] **Step 2–4:** Run → FAIL; implement; run → PASS, suite and tsc clean.
- [x] **Step 5: Commit** `git commit -m "Add one-off board import command"`

### Task 6: Front-end core: API client, router, layout

**Files:** Create `public/js/api.js`, `public/js/router.js`, `public/js/layout.js`, `public/js/dom.js`; Modify `package.json` (devDependency `happy-dom`); Test `tests/web/core.test.ts` (Vitest `environment: 'happy-dom'` for `tests/web/**`)

**Interfaces:**
- `dom.js`: `el(tag, attrs?, ...children)` (children strings become text nodes; attrs never set `innerHTML`), `clear(node)`.
- `api.js`: `api(method, path, body?) → Promise<any>`; stores the CSRF token from any response body field `csrfToken`; sends `x-csrf-token` on non-GET; on 401 for any path except `/auth/*` and `/invites/*` calls `onUnauthenticated()` (router goes to `#/login?expired=1`); throws `ApiError{status, error, body}` otherwise.
- `router.js`: hash routes → page modules (`#/login`, `#/code`, `#/totp`, `#/totp-setup`, `#/reset`, `#/invite/:token`, `#/board`, `#/table`, `#/summary`, `#/flow`, `#/users`, `#/history`, `#/console/companies`, `#/console/companies/:id`, `#/console/ai`, `#/console/limits`, `#/console/default-cards`); unknown → `#/board`; on load calls `GET /me` and redirects signed-out users to `#/login`, super admins (not acting) default to `#/console/companies`.
- `layout.js`: `renderHeader(me)` — product name, nav per role (company pages for company users; console menu only when `role==='super_admin' && !acting`), greyed items "Play", "Chat", "Auto-discovery", "Connections" with tooltip "Coming next · Powered by Claude", the acting banner `Acting on behalf of <companyName>` with a "Sign out" button when `me.acting`, and a sign-out link.

- [x] **Step 1: Failing tests (happy-dom):** `el('p', {}, '<b>x</b>')` renders literal text; `api` sends `x-csrf-token` after a response carried `csrfToken` and not before; a 401 from `/cards` triggers `onUnauthenticated`, a 401 from `/auth/verify` does not; `renderHeader` for an acting session shows the banner and no console link; for a member shows no console link and no users link; for a company admin shows Users and Login history.
- [x] **Step 2–4:** Run `APP_ENV=test npx vitest run tests/web/core.test.ts` → FAIL; implement; → PASS; suite and tsc clean.
- [x] **Step 5: Commit** `git commit -m "Front-end core: API client, router and layout"`

### Task 7: Sign-in screens

**Files:** Create `public/js/pages/{login,code,totp,totpSetup,reset,invite}.js`; Test `tests/web/signin.test.ts`

**Interfaces:** each module exports `render(root: HTMLElement, ctx: { params, query, navigate })`. Flow: login → `{step:'code'}` → `#/code` (pendingId held in memory), `{step:'totp'}` → `#/totp`, `{step:'totp_setup'}` → `#/totp-setup` (shows `qrSvg` via `DOMParser` into an `<img src="data:image/svg+xml;base64,...">`, plus the setup key text, then a code field). Invite: `#/invite/:token` → set password (shows the 12-character rule) → `#/login`. Reset: email → code + new password (+ authenticator code field shown for everyone, optional). Messages are generic: "Those details didn't work. Check them and try again." `?expired=1` shows "Your session ended. Please sign in again."

- [x] **Step 1: Failing tests (happy-dom, `api` stubbed):** login with `step:'code'` navigates to `#/code`; a 401 on verify shows the generic message; totp-setup renders an `<img>` with a `data:image/svg+xml` source and the setup key; invite with an 11-character password is blocked client-side with the rule text; `?expired=1` shows the session message.
- [x] **Step 2–4:** FAIL → implement → PASS; suite and tsc clean.
- [x] **Step 5: Commit** `git commit -m "Sign-in, invitation, reset and authenticator screens"`

### Task 8: Board views and card drawer

**Files:** Create `public/js/pages/{board,table,summary,flow,cardDrawer}.js`; Test `tests/web/board.test.ts`

**Interfaces:**
- Board: one column per `lane` (sorted), cards by `position`, each showing title, priority and status chips; "Add card" per lane (title + lane). Table: all fields' main columns, click a header to sort, text filter. Summary: counts by status, by priority and by lane. Process flow: one column per `stage` in this order — Marketing, Sales, Quote, Pre-shipping, Support and tracking, Fulfilment, Trucking, Customs release — then any other stages alphabetically, then "No stage".
- Drawer: all fields editable (selects for status/priority), Save sends `PATCH` with `version`; on 409 shows "Someone else changed this card. Reload to see their version." with a Reload button and keeps the user's text; History tab lists events from `/cards/:id/history`; Delete only for company admins.

- [x] **Step 1: Failing tests (happy-dom, `api` stubbed):** a card titled `<img src=x onerror=alert(1)>` with `what` `<script>x</script>` appears as literal text in the board, table and flow views and in the drawer, and no `img` or `script` element is created; table sorts by priority on header click; flow puts a card with stage "Trucking" in the Trucking column and an empty stage in "No stage"; a 409 on save shows the conflict message and keeps the edited text; Delete is absent for a member.
- [x] **Step 2–4:** FAIL → implement → PASS; suite and tsc clean.
- [x] **Step 5: Commit** `git commit -m "Board, table, summary and process flow views with the card drawer"`

### Task 9: Company admin pages

**Files:** Create `public/js/pages/{companyUsers,loginHistory}.js`; Test `tests/web/company.test.ts`

**Interfaces:** Users: list (email, role, status, "Platform support" label for the support user, which has no actions), Invite (email + role admin/member), Remove (confirm dialog), Reset authenticator (confirm). Login history: newest first, columns time, email, outcome, IP, with "Platform support" rows labelled.

- [x] **Step 1: Failing tests:** support user row has no buttons; Remove asks for confirmation and calls `DELETE /company/users/:id` only after confirming; invite sends `{email, role}`; history renders 200 rows without error and labels support rows.
- [x] **Step 2–4:** FAIL → implement → PASS; suite and tsc clean.
- [x] **Step 5: Commit** `git commit -m "Company admin users and login history pages"`

### Task 10: Super admin console screens

**Files:** Create `public/js/pages/console/{companies,companyDetail,aiSettings,defaultLimits}.js`; Test `tests/web/console.test.ts`

**Interfaces:** Companies: table (name, status, users, last login, tokens today/week/month vs limits), "New company" (name + first admin email), totals row from `/console/usage/total`. Company detail: users, limits form (blank = unlimited), per-company model, Suspend/Unsuspend (confirm), "Log in as" (asks for the authenticator code, then reloads into the acting session). AI settings: shows `••••` + last 4, Replace key (password-type field, cleared after save), Remove key (confirm), default model. Default limits form.

- [x] **Step 1: Failing tests:** API key field is `type=password` and is emptied after a successful save; the full key never appears in the DOM after save; limits form sends `null` for blank fields; "Log in as" sends `{totp}` and navigates to `#/board` on success; a 409 `company_suspended` shows "This company is suspended."
- [x] **Step 2–4:** FAIL → implement → PASS; suite and tsc clean.
- [x] **Step 5: Commit** `git commit -m "Super admin console screens"`

### Task 11: Default cards editor

**Files:** Create `public/js/pages/console/defaultCards.js`; Test `tests/web/defaultCards.test.ts`

**Interfaces:** list in `position` order with Up/Down buttons (sends `PUT /console/default-cards/order`), Add, Edit (same field form as the card drawer, reused from `cardDrawer.js` as an exported `cardForm(fields, { onSave })`), Delete (confirm), Preview (renders the set as the Board view would). A fixed warning at the top: "Every new company starts with these cards. Don't include any one company's names, figures or customer details."

- [x] **Step 1: Failing tests:** warning text present; moving a card down sends the reordered id list; edit form reuses `cardForm` and sends `PUT` with the edited fields; empty title blocks save.
- [x] **Step 2–4:** FAIL → implement → PASS; suite and tsc clean.
- [x] **Step 5: Commit** `git commit -m "Default cards editor in the console"`

### Task 12: End-to-end smoke test and docs

**Files:** Create `tests/e2e/smoke.test.ts`; Modify `README.md`, `.github/workflows/ci.yml`

**Interfaces:** Playwright (`@playwright/test` dev dependency, Chromium only). Starts the app on a random port against a fresh test database (reuse `makeTestEnv`), reads emailed codes from the capturing mailer.

- [x] **Step 1: Write the smoke test:** super admin accepts the invite, sets up the authenticator via the QR page (code computed with `otplib` from the setup key), creates company "Acme" with an admin email, edits one default card first; the Acme admin accepts the invite, signs in with the emailed code, sees the board with the default cards (the edited version), adds a card, edits it, sees it in the history tab; the browser console logs no CSP violations or errors.
- [x] **Step 2:** Run `APP_ENV=test npx vitest run tests/e2e/smoke.test.ts` → PASS (install Chromium with `npx playwright install chromium`; if the browser cannot be installed in this environment, the test must skip with a clear message and CI must run it).
- [x] **Step 3: CI:** add `npx playwright install --with-deps chromium` before the test step.
- [x] **Step 4: README:** "Open the app" section — SSH tunnel command `ssh -i <key> -L 4000:127.0.0.1:4000 ubuntu@<server>`, then http://localhost:4000; where to read sign-in codes until email is set up (`sudo journalctl -u vertexlumia -f`); how to run the board import.
- [x] **Step 5: Commit** `git commit -m "End-to-end smoke test; how to open the app"`
