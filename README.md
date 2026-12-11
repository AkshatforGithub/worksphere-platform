# WorkSphere

Multi-tenant project management and workflow automation platform. Organizations plan projects, assign work, collaborate, automate workflows and track delivery, and each organization sees only its own data. The **WorkSphere Assistant** answers project questions with cited sources, proposes changes a person confirms, explains analytics in a risk briefing and runs a triage agent for overdue work.

| | |
|---|---|
| Live app | https://worksphere-platform-ten.vercel.app |
| API | https://worksphere-api-56wx.onrender.com/api/v1 (Swagger UI at `/api/docs`) |
| Documentation | [docs/WorkSphere-Project-Documentation.md](docs/WorkSphere-Project-Documentation.md) ([PDF](docs/WorkSphere-Project-Documentation.pdf)) |
| Demo video | [docs/demo/WorkSphere-demo.mp4](docs/demo/WorkSphere-demo.mp4) (1 min 52 s) |
| API references | [docs/api/](docs/api): OpenAPI (API and analytics), Postman collection, agent tool schemas |

Demo accounts (password `worksphere-demo-2026`): `admin@worksphere.test`, `owner@acme.test`, `pm@acme.test`, `member@acme.test`, `auditor@acme.test`, `owner@globex.test` (a second organization). The hosted API sleeps when idle, so the first request can take about a minute.

## Repository layout

```
apps/web                     Next.js 16 frontend (App Router, TypeScript, Tailwind, TanStack Query)
apps/api                     Express 5 API and worker (Drizzle, PostgreSQL + pgvector, BullMQ, assistant, agents, MCP)
services/analytics           FastAPI analytics service and AI risk briefing (Python 3.12, uv)
packages/worksphere-reports  Python reports CLI and knowledge pipeline
deploy/                      database roles (Docker and Neon), R2 CORS
docs/                        project documentation, screenshots, API references, test evidence
.github/                     CI/CD workflows, PR and issue templates, CODEOWNERS, Dependabot
```

## Run locally

Requires Node.js 24+, Docker with Compose, Python 3.12 and uv.

```bash
npm install
npm run db:up                                  # Postgres+pgvector, Redis, S3-compatible store, Mailpit
cp apps/api/.env.example apps/api/.env         # then fill in the secrets
cp apps/web/.env.example apps/web/.env.local
cp services/analytics/.env.example services/analytics/.env
npm run db:migrate && npm run db:seed
npm run ai:reindex -w api
npm run dev:api & npm run dev:worker & npm run dev:analytics & npm run dev
```

Or run everything in containers: `cp .env.example .env && docker compose up -d --build`, then seed with `docker compose run --rm migrate node dist/db/seed.js` (web on http://localhost:3100).

## Checks

```bash
npm run lint && npm run typecheck && npm test        # web + API
npm run ai:eval -w api                               # AI evaluation (golden dataset)
npm run reports:check && npm run analytics:check     # Python
E2E_BASE_URL=http://localhost:3100 npm run e2e -w web # Playwright
```

## Deploy

`render.yaml` creates the API (with the worker inside), the analytics service and Redis on Render; PostgreSQL runs on Neon (`deploy/neon/roles.sql`); Vercel builds the web app from `main`. See section A14 of the documentation.
