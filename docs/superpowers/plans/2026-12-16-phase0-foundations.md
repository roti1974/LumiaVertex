# VertexLumia Phase 0: Foundations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A running web API with invite-only accounts, password plus emailed one-time code on every login (authenticator app for the super admin), companies and roles, two separate databases with enforced per-company isolation, login history, the super admin console and "log in as", all proven by automated isolation tests.

**Architecture:** One TypeScript/Node service (Fastify) talks to two Postgres databases: `control` (companies, users, sessions, login history, limits) and `data` (company content, row-level security on `company_id`). Console code receives only the control pool. Every data access goes through `withCompany()`, which sets the company per transaction. Email goes through a `Mailer` interface (console mailer in dev/tests, AWS SES later).

**Tech Stack:** Node 22, TypeScript 5 (strict), Fastify 5, `pg`, `argon2`, `otplib`, `zod`, Vitest, Postgres 16 via Docker Compose, GitHub Actions.

**Spec:** `docs/design.md` (sections 2, 6, 7, 8, 9, 17). Later phases get their own plans: 1 (board, connections, masking wrapper, system profile), 2 (Play, Chat, analysis, export), 3 (Auto-discovery), 4 (container per session), plus an AWS infrastructure plan.

## Global Constraints

- Product name in UI and copy: "VertexLumia". Never "Claude Code"; "Powered by Claude" only if Claude is named.
- No company-specific content anywhere in code, seeds, fixtures or tests. Use generic names (`Acme`, `Globex`).
- Super admin first account comes from env `SUPER_ADMIN_EMAIL` (owner sets it to ranvit1974@gmail.com); never hard-coded.
- No public sign-up. Accounts exist only through invitations.
- Passwords: argon2id; minimum 12 characters (my call); reject common passwords.
- Email code: 6 digits, single use, stored hashed, valid 10 minutes, 5 wrong tries then locked, max 3 sends per 15 minutes per user (my call).
- Super admin second factor: authenticator app (TOTP), required. Every company user may enable it instead of the emailed code.
- Cookies: HttpOnly, Secure, SameSite=Strict. Idle timeout 30 minutes, absolute 12 hours (my calls).
- Lockout: 10 failed password attempts in 15 minutes locks the account for 15 minutes and emails the user (my call). Per-IP limit 20 login requests per minute (my call).
- Invitation links: single use, expire after 72 hours (my call).
- "Log in as": 60 minutes, banner, every action tagged, appears in that company's login history.
- Audit tables (login history, audit events) are append-only for every application role.
- Login history kept 24 months (purge job comes in a later plan; schema has `created_at` indexed).
- Console code never receives a `data` database connection.

## Review Focus

1. Email entered with different case or spaces (`Owner@Acme.com `) must reach the same account; unknown emails get the same response and timing as known ones (no account discovery). → Task 6.
2. The same email code submitted twice, or two submissions racing, succeeds at most once. → Task 4.
3. After a password reset, a user removal or a company suspension, existing sessions stop working on the very next request. → Tasks 5, 8, 9.
4. A "log in as" session ends at 60 minutes even while active, and cannot be extended or used to start another "log in as". → Task 11.
5. A request that reaches data code without a company set returns nothing rather than another company's rows, including on a reused pooled connection after an error. → Task 2.

---

## File Structure

```
package.json, tsconfig.json, vitest.config.ts, docker-compose.yml, .env.example
.github/workflows/ci.yml
db/control/001_init.sql        companies, users, invitations, sessions, email_codes, login_events, audit_events, usage_limits
db/data/001_init.sql           cards (phase-0 placeholder for isolation), roles app_data / console, RLS policies
scripts/migrate.ts             applies db/<name>/*.sql in order, records in schema_migrations
scripts/seed-super-admin.ts    creates super admin from SUPER_ADMIN_EMAIL, prints one-time setup invite
src/config.ts                  env parsing (zod)
src/clock.ts                   Clock type, systemClock
src/db/pools.ts                createPools
src/db/withCompany.ts          company-scoped transaction helper
src/auth/password.ts
src/auth/emailCode.ts
src/auth/totp.ts
src/auth/sessions.ts
src/auth/limits.ts             login rate limit and lockout
src/auth/loginHistory.ts
src/mail/mailer.ts             Mailer interface + ConsoleMailer
src/routes/auth.ts             login, verify, logout, reset
src/routes/invites.ts
src/routes/company.ts          company admin: users, login history
src/routes/cards.ts            phase-0 placeholder read/write to prove isolation end to end
src/console/routes.ts          super admin console (control pool only)
src/console/loginAs.ts
src/app.ts                     buildApp(deps)
src/server.ts
tests/helpers/testApp.ts       fresh DBs per test file, fake clock, capturing mailer
tests/**/*.test.ts
```

---

### Task 1: Project, databases, roles and migrations

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `docker-compose.yml`, `.env.example`, `db/control/001_init.sql`, `db/data/001_init.sql`, `scripts/migrate.ts`, `src/config.ts`, `src/db/pools.ts`, `tests/helpers/testApp.ts`
- Test: `tests/db/roles.test.ts`

**Interfaces:**
- Produces: `createPools(cfg: Config): { control: Pool; data: Pool; consoleControl: Pool }`; `migrate(pool: Pool, dir: 'control' | 'data'): Promise<void>`; `makeTestEnv(): Promise<TestEnv>` where `TestEnv = { pools, clock: FakeClock, mailer: CapturingMailer, app: FastifyInstance, close(): Promise<void> }`.
- Database roles: in `data`, `app_data` (LOGIN, NOBYPASSRLS, not owner of tables) and `console_role` (LOGIN, no privileges on any `data` table). In `control`, `app_control` (full app access, INSERT/SELECT only on `login_events` and `audit_events`) and `console_role` (SELECT on companies, users, login_events, usage counters; INSERT/UPDATE on `usage_limits`).
- `cards(id uuid pk, company_id uuid not null, title text not null, body text, created_at timestamptz)`, RLS enabled and forced, policy `company_id = current_setting('app.company_id', true)::uuid`.

- [ ] **Step 1: Write failing tests** in `tests/db/roles.test.ts`:
  - `app_data cannot bypass RLS`: as `app_data`, `select rolbypassrls from pg_roles where rolname = current_user` → `false`.
  - `console role has no privileges on data tables`: connecting to `data` as `console_role`, `select * from cards` rejects with code `42501`.
  - `audit tables are append-only`: as `app_control`, `update login_events set ...` and `delete from login_events` both reject with `42501`.
- [ ] **Step 2: Run** `docker compose up -d && npx vitest run tests/db/roles.test.ts` → FAIL (no schema).
- [ ] **Step 3: Write the two SQL files, `migrate()`, `createPools()`, `config.ts`, and `makeTestEnv()`** (creates a uniquely named pair of databases per test file, runs migrations, drops them in `close()`).
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `git commit -m "Add project scaffold, two databases, roles and migrations"`

### Task 2: Company-scoped data access

**Files:**
- Create: `src/db/withCompany.ts`
- Test: `tests/isolation/withCompany.test.ts`

**Interfaces:**
- Consumes: `createPools` (Task 1).
- Produces: `withCompany<T>(pool: Pool, companyId: string, fn: (c: PoolClient) => Promise<T>): Promise<T>`. Runs `BEGIN; SELECT set_config('app.company_id', $1, true)` (transaction-local), calls `fn`, commits; rolls back on throw. Rejects a non-UUID `companyId` before touching the database.

- [ ] **Step 1: Write failing tests:**
  - `reads only own company`: insert one card for A and one for B (each through `withCompany`); `withCompany(data, A, select * from cards)` returns exactly A's card.
  - `insert for another company is refused`: inside `withCompany(A)`, inserting a card with `company_id = B` rejects (RLS `WITH CHECK`).
  - `no company set returns nothing`: plain `data.query('select * from cards')` returns 0 rows.
  - `setting does not leak across pooled connections`: pool `max: 1`; run `withCompany(A)` that throws mid-way, then a plain query on the same pool returns 0 rows.
  - `bad company id rejected`: `withCompany(data, 'x', ...)` rejects with `Error('invalid company id')`.
- [ ] **Step 2: Run** `npx vitest run tests/isolation/withCompany.test.ts` → FAIL.
- [ ] **Step 3: Implement `withCompany`.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `git commit -m "Add company-scoped transactions with RLS"`

### Task 3: Passwords

**Files:**
- Create: `src/auth/password.ts`, `src/auth/common-passwords.txt` (top 10,000 list, generic, from a public source)
- Test: `tests/auth/password.test.ts`

**Interfaces:**
- Produces: `hashPassword(pw: string): Promise<string>` (argon2id); `verifyPassword(hash: string, pw: string): Promise<boolean>`; `checkPasswordPolicy(pw: string): { ok: true } | { ok: false; reason: 'too_short' | 'common' }`.

- [ ] **Step 1: Write failing tests:** hash starts with `$argon2id$`; verify true for right, false for wrong; `checkPasswordPolicy('short')` → `too_short`; `checkPasswordPolicy('password1234')` → `common` (case-insensitive); a 12+ character uncommon password → ok.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `git commit -m "Add password hashing and policy"`

### Task 4: Email one-time codes and mailer

**Files:**
- Create: `src/auth/emailCode.ts`, `src/mail/mailer.ts`, `src/clock.ts`
- Test: `tests/auth/emailCode.test.ts`

**Interfaces:**
- Produces: `interface Mailer { send(msg: { to: string; subject: string; text: string }): Promise<void> }`; `ConsoleMailer`; `type Clock = { now(): Date }`.
- `issueEmailCode(db: Pool, clock: Clock, userId: string, purpose: 'login' | 'reset'): Promise<{ code: string } | { error: 'too_many_sends' }>`. Stores SHA-256 of code plus per-row salt; invalidates earlier unused codes of the same purpose.
- `verifyEmailCode(db: Pool, clock: Clock, userId: string, purpose: 'login' | 'reset', code: string): Promise<'ok' | 'invalid' | 'expired' | 'locked'>`. Marks used in the same statement that checks it (`UPDATE ... WHERE used_at IS NULL ... RETURNING`), so it succeeds at most once.

- [ ] **Step 1: Write failing tests:**
  - code is 6 digits; DB row does not contain the plain code.
  - correct code → `ok`; same code again → `invalid`.
  - two concurrent `verifyEmailCode` with the right code → exactly one `ok`.
  - after clock +10 min 1 s → `expired`.
  - 5 wrong codes → 6th attempt (even correct) → `locked`.
  - 4th send within 15 minutes → `too_many_sends`.
  - issuing a new code makes the previous one `invalid`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `git commit -m "Add hashed single-use email codes"`

### Task 5: Sessions, cookies and request forgery protection

**Files:**
- Create: `src/auth/sessions.ts`
- Test: `tests/auth/sessions.test.ts`

**Interfaces:**
- Produces: `type Session = { id: string; userId: string; companyId: string | null; role: 'super_admin' | 'company_admin' | 'member'; actingSuperAdminId: string | null; csrfToken: string; expiresAt: Date }`.
- `createSession(db: Pool, clock: Clock, p: { userId: string; actingSuperAdminId?: string; absoluteMinutes?: number }): Promise<{ token: string; session: Session }>` (token is 32 random bytes; only its hash is stored).
- `getSession(db: Pool, clock: Clock, token: string): Promise<Session | null>`: null if expired (idle 30 min, absolute 12 h, or `absoluteMinutes`), revoked, user removed, or company suspended; otherwise slides idle expiry.
- `revokeUserSessions(db: Pool, userId: string): Promise<void>`; `revokeSession(db, token)`.
- Fastify plugin `sessionPlugin` sets `request.session`; cookie name `vl_session` with HttpOnly, Secure, SameSite=Strict, Path=/. State-changing requests require header `x-csrf-token` equal to `session.csrfToken`, else 403.

- [ ] **Step 1: Write failing tests:** idle 31 min → null; absolute 12 h 1 min with activity every 10 min → null; after `revokeUserSessions` → null; after user's `removed_at` is set → null; after company `suspended_at` is set → null; POST without CSRF header → 403; cookie attributes present in `set-cookie`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `git commit -m "Add sessions, secure cookies and CSRF"`

### Task 6: Login flow, rate limits, lockout and login history

**Files:**
- Create: `src/auth/limits.ts`, `src/auth/loginHistory.ts`, `src/routes/auth.ts`, `src/app.ts`, `src/server.ts`
- Test: `tests/auth/login.test.ts`

**Interfaces:**
- Consumes: Tasks 3, 4, 5.
- Produces: `buildApp(deps: { pools; clock: Clock; mailer: Mailer; config: Config }): FastifyInstance`.
- `recordLoginEvent(db: Pool, e: { userId: string | null; companyId: string | null; email: string; ip: string; userAgent: string; kind: 'password_ok' | 'password_fail' | 'code_ok' | 'code_fail' | 'locked' | 'logout' | 'login_as_start' | 'login_as_end'; actingSuperAdminId?: string }): Promise<void>`.
- Routes:
  - `POST /auth/login {email, password}` → always `200 {step: 'code'}` with a short-lived `pendingId` (for unknown email too, after a dummy argon2 verify for equal timing). For a super admin or TOTP-enabled user, `{step: 'totp'}` and no email is sent.
  - `POST /auth/verify {pendingId, code}` → `200` plus session cookie, or `401 {error}`.
  - `POST /auth/logout` → revokes session, records `logout`.
- Email is trimmed and lower-cased before lookup and on storage.

- [ ] **Step 1: Write failing tests:**
  - full login: password → mailer captured 6-digit code → verify → cookie set; `login_events` has `password_ok` and `code_ok`.
  - `' Owner@Acme.com '` logs in to account `owner@acme.com`.
  - unknown email returns the same body shape as a known one, and no mail is sent.
  - 10 wrong passwords in 15 minutes → 11th (correct) is refused; user receives a lockout email; after clock +15 min it works.
  - 21st login request in one minute from one IP → 429.
  - super admin gets `{step: 'totp'}`; an emailed code is never accepted for the super admin.
  - removed user's correct password → generic failure.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `git commit -m "Add password plus code login, lockout and login history"`

### Task 7: Authenticator app (TOTP)

**Files:**
- Create: `src/auth/totp.ts`; Modify: `src/routes/auth.ts`
- Test: `tests/auth/totp.test.ts`

**Interfaces:**
- Produces: `generateTotpSecret(): string`; `totpUri(secret: string, email: string): string` (issuer `VertexLumia`); `verifyTotp(secret: string, code: string, clock: Clock): boolean` (30 s step, ±1 window, a code accepted once per user per window).
- Routes: `POST /auth/totp/setup` (signed in, returns URI; secret stored encrypted with `TOTP_ENC_KEY`), `POST /auth/totp/confirm {code}` enables it. Super admin cannot finish first sign-in without confirming TOTP. Any company user (admin or member) may enable it for themselves; once enabled, their login asks for the authenticator code in place of the emailed code.

- [ ] **Step 1: Write failing tests:** valid code accepted; reused code in same window rejected; code from 2 windows ago rejected; super admin setup flow ends with `totp_enabled = true`; super admin login with a valid TOTP creates a session. A member who enables TOTP gets `{step: 'totp'}` at login and no email is sent.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `git commit -m "Add authenticator app second factor"`

### Task 8: Invitations, companies and roles

**Files:**
- Create: `src/routes/invites.ts`, `src/routes/company.ts`, `scripts/seed-super-admin.ts`
- Test: `tests/auth/invites.test.ts`

**Interfaces:**
- Produces: `createInvite(db, clock, p: { companyId: string | null; email: string; role: 'super_admin' | 'company_admin' | 'member'; invitedBy: string | null }): Promise<{ link: string }>`; `POST /invites/accept {token, password}` (policy from Task 3, then normal login).
- Company admin routes: `GET /company/users`, `POST /company/users/invite`, `DELETE /company/users/:id` (sets `removed_at`, revokes sessions), `GET /company/login-history`.
- Creating a company also creates its built-in support user `support+<companyId>@vertexlumia.invalid`, role `company_admin`, flag `is_support = true`, no password (cannot log in directly). It is listed to the company admin as "Platform support".
- Seed script: if no super admin exists, invite `SUPER_ADMIN_EMAIL` as `super_admin` and print the link once.

- [ ] **Step 1: Write failing tests:** invite accepted once, second accept → 410; accept after 72 h 1 min → 410; member calling `/company/users/invite` → 403; company admin of A cannot list or remove B's users (404); removing a user ends their active session on the next request; support user appears with label "Platform support" and cannot log in with any password; seed script run twice creates one super admin.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `git commit -m "Add invitations, roles and support user"`

### Task 9: Password reset

**Files:**
- Modify: `src/routes/auth.ts`
- Test: `tests/auth/reset.test.ts`

**Interfaces:**
- Consumes: `issueEmailCode(..., 'reset')`, `revokeUserSessions`.
- Routes: `POST /auth/reset/start {email}` → always 200; `POST /auth/reset/finish {email, code, newPassword}`.

- [ ] **Step 1: Write failing tests:** reset with right code sets new password and old password fails; all sessions of that user are revoked; unknown email → 200 and no mail; a login code cannot be used for reset (purpose mismatch → `invalid`); super admin reset also requires a valid TOTP field.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `git commit -m "Add password reset by email code"`

### Task 10: Super admin console and usage limits

**Files:**
- Create: `src/console/routes.ts`; Modify: `src/app.ts` (register console routes with `pools.consoleControl` only)
- Test: `tests/console/console.test.ts`

**Interfaces:**
- Consumes: `consoleControl` pool (Task 1).
- Produces routes (super admin session only, else 404): `GET /console/companies` (name, status, user count, last login, usage this day/week/month), `GET /console/companies/:id/users`, `POST /console/companies {name, adminEmail}`, `POST /console/companies/:id/suspend`, `GET|PUT /console/companies/:id/limits {tokensPerDay, tokensPerWeek, tokensPerMonth, maxRowsPerQuery}` (positive integers or null for unlimited), `GET|PUT /console/default-limits`.
- `usage_limits` lives in `control`; new companies copy default limits.
- AI settings (control DB, new migration): `GET /console/ai-settings` → `{ apiKeyLast4: string | null, defaultModel: string }`; `PUT /console/ai-settings/api-key {apiKey}` stores it encrypted with AES-256-GCM using env `SETTINGS_ENC_KEY` (Secrets Manager comes with the AWS plan) and returns only `apiKeyLast4`; `DELETE /console/ai-settings/api-key`; `PUT /console/ai-settings/default-model {model}`; `PUT /console/companies/:id/model {model | null}` (null = use default). Model is a non-empty string matching `^[a-z0-9.-]+$`. Every change writes an `audit_events` row. `getAiSettingsForCompany(db, companyId): Promise<{ apiKey: string | null; model: string }>` is exported for the agent runner (later phase) and is the only function that decrypts the key; it is not reachable from any route.
- Consumption: `GET /console/companies` includes `{ tokensToday, tokensWeek, tokensMonth }` per company and `GET /console/usage/total` sums them (counters exist now; the agent runner fills them later).

- [ ] **Step 1: Write failing tests:** company admin calling any `/console/*` → 404; super admin sees both A and B with user counts; limits round-trip; negative limit → 400; new company gets default limits; API key PUT then GET returns only the last 4 characters and the stored column is not the plain key; no response body of any route contains the full key; company admin calling `/console/ai-settings` → 404; per-company model override is returned by `getAiSettingsForCompany`, and falls back to the default after it is set to null; invalid model string → 400; each change adds an `audit_events` row; **structural check:** the module `src/console/routes.ts` imports nothing from `src/db/withCompany.ts` and its registration receives no `data` pool (assert by inspecting the dependency object passed in `app.ts`).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `git commit -m "Add super admin console and usage limits"`

### Task 11: Log in as a company

**Files:**
- Create: `src/console/loginAs.ts`; Modify: `src/routes/cards.ts` (phase-0 placeholder routes `GET/POST /cards`, via `withCompany`)
- Test: `tests/console/loginAs.test.ts`

**Interfaces:**
- Consumes: `createSession({ userId: supportUserId, actingSuperAdminId, absoluteMinutes: 60 })`, `verifyTotp`, `recordLoginEvent`.
- Produces: `POST /console/companies/:id/login-as {totp}` → sets a separate session cookie for the company's support user; response includes `{banner: "Acting on behalf of <company name>"}`. Every audit event in that session carries `actingSuperAdminId`.

- [ ] **Step 1: Write failing tests:**
  - wrong or missing TOTP → 401.
  - acting session reads A's cards, never B's.
  - company A's `GET /company/login-history` shows `login_as_start` with the super admin marked.
  - at 60 min 1 s the session is invalid even with activity every minute.
  - from an acting session, `POST /console/companies/:id/login-as` → 404 (console routes need a real super admin session).
  - card created while acting is recorded with `acting_super_admin_id`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `git commit -m "Add log in as through the company support user"`

### Task 12: Release isolation suite in CI

**Files:**
- Create: `tests/isolation/crossCompany.test.ts`, `.github/workflows/ci.yml`
- Modify: `README.md` (how to run locally)

**Interfaces:**
- Consumes: everything above through HTTP only.

- [ ] **Step 1: Write the cross-company suite:** with companies A and B each with an admin and a member, every company-scoped route (`/cards`, `/company/users`, `/company/login-history`, `DELETE /company/users/:id`) called by A's users with B's ids returns 404 or B-free results; A's member cannot reach any `/console/*`; a script asserts `console_role` has zero grants in `data` (`select count(*) from information_schema.role_table_grants where grantee = 'console_role'` → 0).
- [ ] **Step 2: Run** `npx vitest run` → PASS locally (all tests).
- [ ] **Step 3: Add CI** that starts Postgres 16, runs migrations and `npx vitest run`; a failing test blocks merge to `main` (branch protection is set by the owner in GitHub settings).
- [ ] **Step 4: Push a branch and confirm** the GitHub Actions run is green.
- [ ] **Step 5: Commit** `git commit -m "Add cross-company isolation suite and CI"`
