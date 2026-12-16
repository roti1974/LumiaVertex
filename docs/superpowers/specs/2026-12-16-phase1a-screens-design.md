# Phase 1a: screens — design

Date: 2026-12-16. Status: approved by the owner ("yes", 02:45). Parent spec: docs/design.md (phase 1, sections 2, 7, 9, 11, 17).

## Intent
Make everything phase 0 built usable in a browser, and bring the roadmap board in: sign-in screens, the super admin console, company admin pages, and the board with per-company cards, default cards for new companies, and the owner's existing board imported into the VertexLumia company account. Connections (HubSpot, Salesforce, operations system), masking and the system profile are phase 1b, after the server has a domain and HTTPS.

## Approaches
- **Chosen: light pages served by the same app.** Plain HTML, CSS and small JavaScript modules, served by the Fastify app, no build step, calling the existing JSON API. Fits a 1 GB server and keeps one process to run.
- Rejected: a separate front-end app (React/Next.js) — a build pipeline and a second process on a small server, more than this needs now.
- Rejected: wrapping the existing claude.ai artifact page as-is — it is a single page with company-specific content and no notion of sign-in or companies.

## What the owner will see
- **Sign-in:** email + password → emailed code or authenticator code; password reset; accept invitation (set password); authenticator setup with a QR code and the setup key. Clear generic error messages; nothing reveals whether an account exists.
- **Super admin console** (only for the super admin): companies (create with first admin email, suspend/unsuspend, "log in as" with authenticator code, usage today/week/month vs limits, edit limits), users per company, AI settings (API key shows last 4 only; replace/remove; default model; per-company model), default limits, **Default cards editor** (add, edit every card field, remove, reorder, preview; warning not to include any one company's details).
- **Company admin pages:** users (invite, remove, reset authenticator), login history.
- **Board** (every company user): views carried over from the current board — Board (lanes), Table, Summary, Process flow. Open a card to read and edit its fields; every edit is kept with who/when. Play, Chat, Auto-discovery and Connections appear greyed out with "coming next".
- **"Acting on behalf of <company>" banner** during log in as, with a sign-out button.
- Header shows the product name VertexLumia and "Powered by Claude" where AI features appear; never "Claude Code".

## Rules
- All data still goes through the existing API and its isolation: cards live in the company data database under row-level security; the default card set lives in the control database (console only); a new company's board is a copy of the default set at creation; later default edits do not change existing companies.
- First default set = a generic sample card set written fresh (no names, case numbers, field names or figures from any company).
- **Import of the owner's board:** a one-off command run on the server that reads a JSON export of the current board and writes it as the VertexLumia company's cards (with "Ship4wd" replaced by "VertexLumia" in card text). The export file is never committed to the repo.
- Security headers: strict Content-Security-Policy (no inline scripts), no third-party scripts or fonts, CSRF token kept in memory and sent on every change, cookies unchanged.
- Works in current Chrome, Edge, Safari and Firefox; usable at laptop width; mobile not a goal.

## Access until a domain exists
The app listens on 127.0.0.1:4000. The owner opens it through an SSH tunnel (`ssh -L 4000:127.0.0.1:4000 ...`, then http://localhost:4000). Sign-in codes are read from the server log until AWS email is set up.

## Left to the builder
Exact page layout and styling (follow the current board's look), the card table schema details (fields per design §11), the QR-code library, and how views are split into modules.

## Non-goals (1a)
Connections, masking, system profile, Play, Chat, Auto-discovery, Excel export, HTTPS/domain, mobile layout.
