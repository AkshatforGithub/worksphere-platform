# WorkSphere

[![CI](https://github.com/AkshatforGithub/worksphere-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/AkshatforGithub/worksphere-platform/actions/workflows/ci.yml)

**Multi-tenant project management and workflow automation platform.** Organizations plan projects, assign work, collaborate, automate workflows and track delivery. Each organization sees only its own users, projects, tasks, files and reports.

On top of that sits the **WorkSphere Assistant**. It answers project questions with cited sources, proposes changes that a person confirms before they happen, explains analytics in a cited risk briefing, and runs a bounded **triage agent** for overdue work.

| | |
|---|---|
| **Live app** | https://worksphere-platform-ten.vercel.app |
| **API** | https://worksphere-api-56wx.onrender.com/api/v1 (Swagger UI at [`/api/docs`](https://worksphere-api-56wx.onrender.com/api/docs)) |
| **Full documentation** | [docs/WorkSphere-Project-Documentation.md](docs/WorkSphere-Project-Documentation.md) ([PDF](docs/WorkSphere-Project-Documentation.pdf)) |
| **Demo video** | [docs/demo/WorkSphere-demo.mp4](docs/demo/WorkSphere-demo.mp4) (1 min 52 s) |
| **API references** | [docs/api/](docs/api): OpenAPI (API and analytics), Postman collection, agent tool schemas |

> **Try it:** the sign-in page lists the demo accounts. Click one to sign in. They all use the password `worksphere-demo-2026`. The hosted API sleeps when idle, so the first request can take about a minute.

---

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Architecture](#architecture)
  - [System overview](#system-overview)
  - [Service boundaries](#service-boundaries-and-data-ownership)
  - [Request path and authentication](#request-path-and-authentication)
  - [Event pipeline: a task change](#event-pipeline-a-task-change)
  - [Assistant: retrieval → proposal → approval](#assistant-retrieval--proposal--approval)
  - [Triage agent](#triage-agent)
  - [Data model](#data-model)
  - [Inside the API](#inside-the-api)
- [Multi-tenancy and security](#multi-tenancy-and-security)
- [Tech stack](#tech-stack)
- [Repository layout](#repository-layout)
- [Run locally](#run-locally)
- [Testing and quality checks](#testing-and-quality-checks)
- [CI/CD and deployment](#cicd-and-deployment)
- [Further documentation](#further-documentation)

---

## Features

**Roles:** platform administrator, organization owner, project manager, team member and auditor (read-only).

| Area | What it does |
|---|---|
| Organizations and teams | Organizations, memberships, teams and email invitations, with role-based access everywhere |
| Projects | Projects, milestones, tasks and subtasks, a Kanban board, "My tasks" and an activity timeline |
| Collaboration | Comments, file attachments (presigned uploads to S3-compatible storage) and notifications (in-app, live over SSE, and email) |
| Automation | Workflow rules ("when X happens, do Y") run by the worker, with idempotent runs and dead letters |
| Analytics | Project health scores, cycle time, delivery forecasts and workload, computed by a separate FastAPI service |
| Governance | An append-only audit log (enforced by a database trigger), a read-only auditor role and data exports |
| Integrations | Calendar (iCal) feeds, an MCP server for external AI clients using personal API tokens, and email delivery webhooks |
| AI | The WorkSphere Assistant: cited answers, confirm-before-apply changes, AI risk briefings and the triage agent |

---

## Screenshots

| | |
|---|---|
| ![Owner dashboard](docs/screenshots/03-owner-dashboard.png) | ![Kanban board](docs/screenshots/06-board-full.png) |
| Organization owner dashboard | Project board |
| ![Assistant answer](docs/screenshots/08-assistant-answer.png) | ![Assistant proposal](docs/screenshots/09-assistant-proposal.png) |
| Assistant answer with citations | Assistant proposes a change for confirmation |
| ![Risk briefing](docs/screenshots/10-risk-briefing.png) | ![Triage agent](docs/screenshots/21-triage-and-pending-changes.png) |
| AI risk briefing from analytics | Triage agent and pending changes |

More in [docs/screenshots/](docs/screenshots), including the workflow rules, the audit log, the auditor's read-only view, the cross-tenant 404, mobile and the light theme.

---

## Architecture

### System overview

Three deployable services: a Next.js web app, an Express API (with a background worker), and a FastAPI analytics service. They share one PostgreSQL database, which is the system of record, plus Redis for queues and live updates.

```mermaid
flowchart LR
  subgraph Client["Browser"]
    UI["Next.js pages<br/>React 19 + TanStack Query"]
  end

  subgraph Vercel
    WEB["Next.js server<br/>App Router · proxy · server actions"]
  end

  subgraph Render
    API["Express API /api/v1<br/>auth · tenancy · business rules<br/>assistant · agent · MCP"]
    WK["Worker<br/>outbox · BullMQ · schedules<br/>(in-process on Render)"]
    AN["FastAPI analytics<br/>health · forecasts · risk briefing"]
    KV[("Redis / Key Value<br/>queues · pub/sub")]
  end

  subgraph Neon
    PG[("PostgreSQL + pgvector<br/>system of record")]
  end

  LLM["Groq<br/>OpenAI-compatible LLM"]
  S3[("S3-compatible storage<br/>Cloudflare R2")]
  MAIL["Resend / SMTP"]
  EXT["External AI clients<br/>(MCP)"]

  UI -->|"HTTPS · httpOnly cookies"| WEB
  WEB -->|"Bearer JWT · server-side only"| API
  UI -.->|"presigned PUT/GET"| S3
  EXT -->|"API token"| API
  API -->|"signed 60 s service token"| AN
  API -->|"read/write role"| PG
  AN -->|"SELECT-only role"| PG
  API <--> KV
  WK <--> KV
  WK --> PG
  API --> LLM
  AN --> LLM
  API --> S3
  WK --> MAIL
```

- **Web (Next.js)** is the user interface only. The browser never sees an access token: tokens live in httpOnly cookies, and only the Next.js server calls the API.
- **API (Express)** is the only service that writes business data. It owns authentication, authorization, tenancy, every business rule, the assistant, the agent and the MCP server.
- **Worker** runs the outbox dispatcher, the BullMQ queues (events, email, re-indexing, agent steps) and the scheduled jobs. In Docker it runs in its own container. On Render's free plan it runs inside the API process (`WORKER_IN_PROCESS=true`).
- **Analytics (FastAPI)** is a separate processing service. It reads PostgreSQL through a SELECT-only role and accepts only requests signed by the API.
- **PostgreSQL** holds all business data and the vector embeddings (pgvector), so there is no second store to keep in step. **Redis** holds queues and the live-update channel and is never authoritative.

### Service boundaries and data ownership

| Data | Written by | Read by |
|---|---|---|
| Organizations, users, memberships, teams, invitations | API | analytics (read-only) |
| Projects, milestones, tasks, comments, attachment metadata | API | analytics, assistant retrieval |
| Activity events (transactional outbox) | API, in the same transaction as the change | worker, analytics, Python reports |
| Audit events (append-only, enforced by a DB trigger) | API | owners, auditors |
| Document chunks (embeddings) | worker / API indexer | assistant, analytics briefing |
| Notifications, dead letters, email deliveries | worker | API |
| Agent runs and steps, assistant answers and actions | API + worker | API |
| Health snapshots | worker (computed by analytics) | API |
| File bytes / file metadata | object storage / API | browser via presigned links |

Analytics stores nothing of its own. It computes from the primary tables and returns the results.

### Request path and authentication

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant W as Next.js server (Vercel)
  participant A as Express API (Render)
  participant P as PostgreSQL

  B->>W: POST sign-in (email, password)
  W->>A: POST /api/v1/auth/login
  A->>P: verify password hash, create auth_session + refresh token
  A-->>W: access JWT (15 min) + opaque refresh token
  W-->>B: Set-Cookie (httpOnly, Secure, SameSite)
  Note over B,W: Browser JavaScript never sees a token

  B->>W: open a page / run a server action
  W->>A: request with Authorization: Bearer <JWT>
  A->>A: authenticate → load session → resolve org + role → authorize
  A->>P: queries always scoped by org_id
  A-->>W: JSON
  W-->>B: rendered page / result

  Note over W,A: When the JWT expires, the proxy rotates the refresh token.<br/>A reused refresh token revokes the whole session.
```

### Event pipeline: a task change

Every change writes its activity event in the **same transaction** as the change itself (a transactional outbox). The worker then fans it out, and each side effect has a unique key, so a redelivered job never does the same thing twice.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant W as Next.js server
  participant A as Express API
  participant P as PostgreSQL
  participant Q as Redis / BullMQ
  participant K as Worker

  B->>W: move task (server action)
  W->>A: PATCH /tasks/:id {status, version}
  A->>P: one transaction: UPDATE … WHERE version = n<br/>+ INSERT activity_event + audit_event
  A-->>W: 200 (or 409 if the version is stale)
  P-->>K: NOTIFY (outbox), with polling as a fallback
  K->>Q: enqueue (job id = event id, so duplicates are dropped)
  K->>P: notifications (unique dedupe_key)<br/>workflow rules (unique rule + event)<br/>re-index for the assistant
  K->>Q: publish a live hint (ids only)
  Q-->>A: pub/sub
  A-->>W: SSE /events
  W-->>B: SSE /api/events → board refreshes
```

Failed jobs retry with backoff and finally land in `dead_letter_jobs`, where an organization owner can inspect them and retry them (retries are audited).

### Assistant: retrieval → proposal → approval

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant A as API (assistant)
  participant R as Retrieval (pgvector)
  participant M as Model (Groq)
  participant S as Domain services

  U->>A: POST /projects/:id/assistant/answers
  A->>A: authenticate, tenancy, role, rate limit, redact input
  A->>R: search chunks (org, project, role, retention, embedding version)
  R-->>A: passages to cite
  A->>M: versioned prompt + project facts + passages + allowed tools
  M-->>A: streamed text (+ an optional tool call)
  A->>A: redact output, validate citations, check the tool allowlist
  A-->>U: NDJSON stream: meta, delta…, proposal?, done
  U->>A: POST /assistant/actions/:id/confirm
  A->>S: run as the user through the normal services (idempotent, audited)
  S-->>U: change applied (with an undo window)
```

The model never writes data directly. A tool call becomes a **proposal**, which the user confirms. Only then does it run through the same services, permission checks and audit trail as a manual change.

### Triage agent

A bounded agent that plans fixes for overdue work in a project. It runs as worker jobs, with each step checkpointed in `agent_runs` and `agent_steps`.

```mermaid
stateDiagram-v2
  [*] --> queued: manager starts triage
  queued --> gathering: worker picks up the run
  gathering --> completed: nothing overdue
  gathering --> planning: facts about overdue work
  planning --> planning: invalid actions, re-plan with feedback
  planning --> awaiting_approval: valid plan (max 8 actions)
  planning --> escalated: no safe action left
  awaiting_approval --> executing: manager approves
  awaiting_approval --> cancelled: manager cancels
  awaiting_approval --> expired: plan goes stale
  executing --> completed: actions applied and audited
  executing --> escalated: conflicts while executing
  completed --> [*]
  escalated --> [*]
  cancelled --> [*]
  expired --> [*]
```

Each step ends with a version-checked checkpoint, so after a crash or restart the run resumes from its last finished step. A Postgres advisory lock lets only one worker advance a run at a time. If the model planner fails, or no model is configured, a rules-based planner takes over.

The limits are enforced in code: at most `AGENT_MAX_ACTIONS` (default 8) actions per run, only the tools in `AI_TOOLS` (`create_task`, `add_comment` in production), and every action runs as the approving manager.

### Data model

31 tables, 9 SQL migrations (`apps/api/drizzle/`), 44 indexes and 37 check constraints. Every tenant-owned row carries `org_id`, and child tables reference their parents with **composite foreign keys `(id, org_id)`**, so a row can never point into another organization.

```mermaid
erDiagram
  organizations ||--o{ memberships : has
  users ||--o{ memberships : has
  organizations ||--o{ teams : has
  teams ||--o{ team_members : has
  organizations ||--o{ invitations : sends
  organizations ||--o{ projects : owns
  projects ||--o{ milestones : has
  projects ||--o{ tasks : has
  tasks ||--o{ tasks : subtasks
  milestones ||--o{ tasks : groups
  tasks ||--o{ comments : has
  tasks ||--o{ attachments : has
  projects ||--o{ activity_events : records
  organizations ||--o{ audit_events : records
  projects ||--o{ document_chunks : indexes
  users ||--o{ auth_sessions : signs_in
  auth_sessions ||--o{ refresh_tokens : rotates
  users ||--o{ notifications : receives
  projects ||--o{ workflow_rules : automates
  workflow_rules ||--o{ workflow_rule_runs : runs
  projects ||--o{ agent_runs : triages
  agent_runs ||--o{ agent_steps : checkpoints
  users ||--o{ assistant_answers : asks
  users ||--o{ assistant_actions : confirms
  users ||--o{ api_tokens : owns
  users ||--o{ calendar_feeds : owns
```

Other tables: `dead_letter_jobs`, `email_deliveries`, `email_suppressions`, `webhook_events`, `tool_invocations` and `project_health_snapshots`.

### Inside the API

Each domain in `apps/api/src/modules/` follows the same layering, which keeps the HTTP layer thin and makes the services testable without HTTP:

```mermaid
flowchart LR
  R["routes.ts<br/>paths + middleware"] --> C["controller.ts<br/>parse + validate (zod)"]
  C --> S["service.ts<br/>business rules · permissions<br/>transactions · outbox"]
  S --> RP["repository.ts<br/>Drizzle queries<br/>always scoped by org_id"]
  RP --> DB[("PostgreSQL")]
  MW["middleware<br/>auth · tenancy · rate limits<br/>request ids · errors"] -.-> R
```

Modules: `auth`, `organizations`, `teams`, `invitations`, `projects`, `milestones`, `tasks`, `comments`, `attachments`, `activity`, `audit`, `notifications`, `workflows`, `analytics`, `assistant`, `agents`, `mcp`, `integrations`, `calendar`, `webhooks`, `exports`, `events` (SSE), `jobs` and `overview`.

---

## Multi-tenancy and security

```mermaid
flowchart TB
  REQ["Request"] --> AUTH{"Valid JWT and<br/>live session?"}
  AUTH -- no --> E401["401"]
  AUTH -- yes --> TEN{"Member of the<br/>org in the path?"}
  TEN -- no --> E404["404 (not 403: other tenants' data<br/>is not even confirmed to exist)"]
  TEN -- yes --> ROLE{"Role allows<br/>this action?"}
  ROLE -- no --> E403["403"]
  ROLE -- yes --> Q["Query scoped by org_id<br/>+ composite (id, org_id) foreign keys"]
  Q --> AUD["Change + activity event + audit event<br/>in one transaction"]
```

- **Tenancy in three layers:** route-level membership checks, `org_id` on every query, and composite foreign keys in the database as the last line of defence.
- **Tokens:** HS256 access JWTs live for 15 minutes. Refresh tokens are opaque and rotated on every use, and reusing one revokes the session. Sessions are checked server-side, so revocation is immediate.
- **Least-privilege database roles** (`deploy/neon/roles.sql`):
  - The API runs as `worksphere_app`: rows only, no DDL, and no `TRUNCATE` (which would get around the audit trigger).
  - Analytics runs as `worksphere_analytics`: SELECT only, read-only transactions and a statement timeout.
  - Only migrations use the owner role, and its URL is removed from the environment before the server starts.
- **AI safeguards:** input and output redaction, citation validation, a tool allowlist, confirm-before-apply, per-user rate limits (10 questions a minute, 200 a day), token caps, model timeouts with retries, and a rule-based fallback when the model is unavailable.
- **Supply chain:** gitleaks secret scanning, `npm audit` and `pip-audit` in CI, and Dependabot updates.

---

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Frontend | Next.js 16 App Router, React 19, TypeScript, Tailwind CSS 4 | Server components keep tokens and data access on the server; route groups give each role its own layout |
| State and forms | TanStack Query, react-hook-form + zod v4 | Server-state caching with optimistic updates; one schema validates in the browser and again on the server |
| Core API | Node.js 24, Express 5 | Small, explicit, and easy to test with Supertest |
| ORM | Drizzle ORM | Typed SQL close to PostgreSQL: composite keys, partial indexes, check constraints and pgvector all stay first-class, and migrations are plain, reviewable SQL |
| Database | PostgreSQL + pgvector | One system of record for business data and embeddings |
| Jobs and realtime | Redis, BullMQ, transactional outbox, SSE | Exactly-once effects from at-least-once delivery |
| Python | Python 3.12, uv, FastAPI, Pydantic v2, psycopg 3 | Analytics and the knowledge pipeline in a bounded service, type-checked with `mypy --strict` |
| AI | OpenAI-compatible provider (Groq `openai/gpt-oss-120b`, fallback `gpt-oss-20b`), plus a deterministic fake provider | Model-agnostic; the fake provider makes tests and CI repeatable with no API key |
| Testing | Vitest, React Testing Library, Supertest, pytest, Playwright | Unit, API, integration, component and browser tests |
| DevOps | Docker, Docker Compose, GitHub Actions, GHCR | The same images locally, in CI and in production |
| Hosting | Vercel (web), Render (API, analytics, Key Value), Neon (Postgres), Cloudflare R2 | Managed HTTPS, free tiers, and point-in-time restore |

---

## Repository layout

```
apps/
  web/                       Next.js frontend
    src/app/                 routes: (auth), (workspace), (platform), api/ (SSE events, assistant stream, attachments, health)
    src/features/            feature modules: auth, projects, tasks, assistant, agents, analytics, workflows…
    src/server/              server-only API client, session, server actions
    e2e/                     Playwright tests
  api/                       Express API and worker
    src/modules/             one folder per domain (routes → controller → service → repository)
    src/ai/                  providers, prompts, retrieval, redaction, evaluation
    src/jobs/                outbox dispatcher, BullMQ queues and processors, schedules
    src/realtime/            pub/sub and SSE fan-out
    src/db/                  Drizzle schema, migrate and seed
    drizzle/                 SQL migrations 0000–0008
    start-hosted.sh          Render start: migrate as owner, then serve
services/
  analytics/                 FastAPI analytics service and AI risk briefing
packages/
  worksphere-reports/        Python reports CLI and knowledge pipeline
deploy/                      database roles (Docker and Neon), Postgres init, R2 CORS
docs/                        project documentation, screenshots, API references, test evidence
.github/                     CI, deploy and AI smoke-test workflows; templates; Dependabot
docker-compose.dev.yml       local dependencies only (Postgres, Redis, S3, Mailpit)
docker-compose.yml           the whole stack in containers
render.yaml                  Render Blueprint (API, analytics, Key Value)
```

---

## Run locally

**Requirements:** Node.js 24+, Docker with Compose, Python 3.12 and [uv](https://docs.astral.sh/uv/).

### Option A: development servers

```bash
npm install
npm run db:up                                   # Postgres+pgvector :5433, Redis :6380, RustFS (S3) :9100, Mailpit :8026

cp apps/api/.env.example apps/api/.env          # set JWT_SECRET (openssl rand -hex 32)
cp apps/web/.env.example apps/web/.env.local    # same JWT_SECRET
cp services/analytics/.env.example services/analytics/.env

npm run db:migrate && npm run db:seed           # schema + demo data with 8 weeks of history
npm run ai:reindex -w api                       # build the assistant's search index

npm run dev:api        # API        http://localhost:4000   (Swagger UI at /api/docs)
npm run dev:worker     # worker     outbox, queues, schedules
npm run dev:analytics  # analytics  http://localhost:8100
npm run dev            # web        http://localhost:3000
```

With no AI key, set `AI_PROVIDER=fake` in `apps/api/.env`. The assistant then returns fixed answers, and everything else works the same.

### Option B: the whole stack in containers

```bash
cp .env.example .env                                     # secrets for the stack
docker compose up -d --build                             # postgres, redis, migrate, api, worker, analytics, web
docker compose run --rm migrate node dist/db/seed.js     # demo data
docker compose run --rm migrate node dist/ai/reindex.js  # search index
# web http://localhost:3100 · API http://localhost:4100
```

### Key environment variables (API)

| Variable | Purpose |
|---|---|
| `DATABASE_URL` / `MIGRATE_DATABASE_URL` | Runtime (least-privilege) and migration (owner) connections |
| `JWT_SECRET` | Signs access tokens; must match the web app's value |
| `REDIS_URL` | Queues and pub/sub |
| `WORKER_IN_PROCESS` | Run the worker inside the API process (single-instance hosting) |
| `DEMO_LOGIN` | `true` lists the seeded `*.test` accounts on the sign-in page |
| `AI_PROVIDER` | `openai-compatible`, `fake` or `off` |
| `AI_MODEL`, `AI_BASE_URL`, `AI_API_KEY` | Model settings |
| `AI_TOOLS`, `AI_AGENTS`, `MCP_ENABLED` | Feature flags for assistant tools, the triage agent and the MCP server |
| `ANALYTICS_URL`, `ANALYTICS_SERVICE_SECRET` | Where analytics lives and the shared secret for the signed service tokens |
| `STORAGE_DRIVER`, `EMAIL_DRIVER` | `off` / `local` / `s3` and `off` / `log` / `smtp` / `resend` |

See `apps/api/.env.example` for the full list and defaults.

---

## Testing and quality checks

```bash
npm run lint && npm run typecheck && npm test            # web + API (Vitest, RTL, Supertest)
npm run ai:eval -w api                                   # AI evaluation against the golden dataset
npm run reports:check && npm run analytics:check         # Python: ruff, format, mypy --strict, pytest
E2E_BASE_URL=http://localhost:3100 npm run e2e -w web    # Playwright in Chrome
npm run docs:api -w api                                  # regenerate OpenAPI, Postman and tool schemas
```

| Layer | Tooling | Covers |
|---|---|---|
| API | Vitest + Supertest against a real Postgres | routes, permissions, tenancy isolation, outbox idempotency, assistant safety |
| Web | Vitest + React Testing Library | components, forms, the proxy and server actions |
| Python | pytest + HTTPX test client | analytics endpoints, scoring, briefing fallbacks, reports |
| AI | golden-dataset evaluation | answer grounding, citations, tool choice, refusals |
| End to end | Playwright | sign-in, the board, the assistant and role-based views |

---

## CI/CD and deployment

```mermaid
flowchart LR
  PR["Push / PR"] --> CI
  subgraph CI["GitHub Actions: CI"]
    N["node<br/>lint · typecheck · tests · build"]
    PY["python<br/>ruff · mypy · pytest"]
    SEC["security<br/>gitleaks · npm audit · pip-audit"]
    D["docker<br/>build web · api · analytics<br/>push to GHCR on main"]
    N --> D
    PY --> D
    SEC --> D
  end
  CI -->|"main, green"| DEP
  subgraph DEP["GitHub Actions: Deploy"]
    ST["staging<br/>smoke-test /ready + OpenAPI"] --> PRD["production<br/>required reviewer approves"]
  end
  PRD --> RND["Render<br/>API + analytics"]
  MAIN["main branch"] --> VCL["Vercel<br/>web app"]
```

### Production topology

```mermaid
flowchart TB
  U(("Users")) --> V["Vercel · iad1<br/>Next.js web"]
  V --> RA["Render · Ohio<br/>worksphere-api (Docker)<br/>+ in-process worker"]
  RA --> RAN["Render · Ohio<br/>worksphere-analytics (Docker)"]
  RA --> RKV[("Render Key Value · Ohio<br/>no public access")]
  RA --> NE[("Neon · us-east-2<br/>Postgres + pgvector, TLS")]
  RAN --> NE
  RA --> G["Groq"]
  RAN --> G
```

| Component | Platform | Notes |
|---|---|---|
| Web | Vercel | Built from `main`; preview deployment per branch |
| API + worker | Render web service (Docker) | Defined in [`render.yaml`](render.yaml); [`start-hosted.sh`](apps/api/start-hosted.sh) migrates, then serves; health check `/health`, readiness `/ready` |
| Analytics | Render web service (Docker) | Reached by the API over HTTPS with a signed 60 s token |
| Redis | Render Key Value | Private (`ipAllowList: []`), `noeviction` |
| PostgreSQL | Neon | Direct endpoint (LISTEN/NOTIFY and advisory locks need session connections); point-in-time restore |
| Secrets | Render and Vercel dashboards | `sync: false` in the Blueprint; none are in git |

The Render Blueprint reads `render.yaml` from **`main`**, with auto-sync on, so changes to services or environment variables in that file apply on push. Free Render services sleep after 15 minutes idle, so open the API's `/health` before a demo.

Rollback: run the **Deploy** workflow manually with `rollback_to` set to an earlier commit. To roll back a model, change `AI_MODEL`. `AI_PROVIDER=off` hides the AI features without a code deploy.

---

## Further documentation

The [project documentation](docs/WorkSphere-Project-Documentation.md) covers each area in depth, one assessment at a time: frontend architecture, the core API, the data model, auth, Python processing, the analytics service, realtime and queues, the assistant, agents, evaluation, MCP and integrations, testing, and production deployment, including backup and restore, monitoring, and AI budgets and alerts.

- [Frontend notes](apps/web/README.md)
- [API reference (OpenAPI)](docs/api/)
- [Test evidence](docs/evidence/)
