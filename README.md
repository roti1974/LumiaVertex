# VertexLumia

A secure, multi-company web app that connects to each company's own business systems (for example HubSpot, Salesforce) and uses an AI agent to find bottlenecks, propose AI use cases per supply-chain stage, and work through roadmap cards with guided chat.

Status: design stage. Nothing is built yet.

- Design draft: [docs/design.md](docs/design.md)

## Run locally

1. Start Postgres 16 (`docker compose up -d`, or a local install with a superuser matching `PG_ADMIN_USER` / `PG_ADMIN_PASSWORD`).
2. Copy `.env.example` to `.env` and adjust. The dev defaults work with the compose file. Tests read `TEST_PG_ADMIN_URL` and create throwaway databases.
3. `npm ci`
4. `npm test` (also `npm run typecheck`).

## CI

`.github/workflows/ci.yml` runs type checking and the full test suite, including the cross-company isolation suite (`tests/isolation/`), against Postgres 16 on every push and pull request. To make a failing run block merges, the owner must enable branch protection on `main` in GitHub settings (Settings, Branches) and require the `CI / test` status check. That setting cannot be made from the repository.
