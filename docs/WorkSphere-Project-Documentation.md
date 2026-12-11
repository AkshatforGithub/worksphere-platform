# WorkSphere: Project Documentation

**Multi-tenant project management and workflow automation platform with an AI project assistant**

| | |
|---|---|
| Live application | https://worksphere-platform-ten.vercel.app |
| API base URL | https://worksphere-api-56wx.onrender.com/api/v1 |
| API documentation (Swagger UI) | `/api/docs` on the API, OpenAPI JSON at `/api/v1/openapi.json` |
| Analytics service | https://worksphere-analytics-u9cz.onrender.com (called only by the API) |
| Demo video | `docs/demo/WorkSphere-demo.mp4` (1 min 52 s walkthrough of the live app) |
| Repository | https://github.com/AkshatforGithub/worksphere-platform |
| Demo password (all accounts) | `worksphere-demo-2026` |

| Demo account | Role | Organization |
|---|---|---|
| `admin@worksphere.test` | Platform administrator | (platform) |
| `owner@acme.test` | Organization owner | Acme Robotics |
| `pm@acme.test` | Project manager | Acme Robotics |
| `member@acme.test`, `ravi@acme.test` | Team member | Acme Robotics |
| `auditor@acme.test` | Auditor (read-only) | Acme Robotics |
| `owner@globex.test`, `member@globex.test` | Owner / member | Globex (second tenant) |

All data in the demo is synthetic: two fictional organizations, their projects, tasks, comments and eight weeks of backdated activity created by the seed script.

---

## Contents

1. [Product overview](#1-product-overview)
2. [Architecture](#2-architecture)
3. [Technology choices](#3-technology-choices)
4. [Running the project](#4-running-the-project)
5. [Assessments 01–15](#5-assessments)
6. [Capstone: concurrent edits and duplicate notifications](#6-capstone-challenge)
7. [AI and agentic quality](#7-ai-and-agentic-quality)
8. [Cross-cutting non-functional requirements](#8-cross-cutting-non-functional-requirements)
9. [Testing and quality evidence](#9-testing-and-quality-evidence)
10. [Requirement → evidence matrix](#10-requirement--evidence-matrix)
11. [Known limitations](#11-known-limitations)

---

## 1. Product overview

WorkSphere lets many organizations plan projects, assign work, collaborate, automate workflows, track delivery and analyse team performance. Each organization sees only its own users, projects, tasks, files and reports.

**Roles:** platform administrator, organization owner, project manager, team member, auditor (read-only).

**Modules:** organizations and teams, invitations, projects and milestones, tasks and subtasks, comments and attachments, activity timeline, workflow rules, notifications (in-app, live, email), analytics, audit log, integrations (calendar feed, MCP server for external AI clients, email delivery webhooks).

**AI feature:** one feature, grown through every assessment: the **WorkSphere Assistant**. It answers project questions with cited sources (retrieval over tasks and comments), proposes changes that a person must confirm, explains analytics in a cited risk briefing, and runs a bounded **triage agent** that plans fixes for overdue work and executes only what a manager approves.

![Login](screenshots/01-login.png)

---

## 2. Architecture

### 2.1 System architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Next.js pages<br/>React + TanStack Query]
  end
  subgraph Vercel
    WEB[Next.js server<br/>App Router, proxy, server actions]
  end
  subgraph Render
    API[Express API /api/v1<br/>+ in-process worker]
    AN[FastAPI analytics<br/>service]
    KV[(Redis / Key Value<br/>BullMQ queues, pub/sub)]
  end
  subgraph Neon
    PG[(PostgreSQL<br/>+ pgvector)]
  end
  LLM[Groq<br/>OpenAI-compatible LLM]
  S3[(S3-compatible<br/>object storage)]
  MAIL[Resend / SMTP]

  UI -->|HTTPS, httpOnly cookies| WEB
  WEB -->|Bearer JWT, server-side only| API
  UI -. presigned PUT/GET .-> S3
  API -->|service token, 60 s| AN
  API --> PG
  AN -->|SELECT-only role| PG
  API --> KV
  API --> LLM
  AN --> LLM
  API --> S3
  API --> MAIL
```

- **Next.js (web)** is the user interface only. The browser never sees an access token: tokens live in httpOnly cookies and only the Next.js server calls the API.
- **Express (API)** is the system's business API and the only writer to PostgreSQL. It owns authentication, authorization, tenancy, all business rules, the assistant and the agent.
- **FastAPI (analytics)** is a separate, bounded processing service: health scores, cycle time, delivery forecasts, workload and the AI risk briefing. It reads PostgreSQL through a SELECT-only role and is reachable only with a 60-second HS256 service token signed by the API.
- **Worker** runs the outbox dispatcher, BullMQ queues (events, email, re-indexing, agent steps) and schedules. In Docker it is its own container; on the free hosting plan it runs inside the API process (`WORKER_IN_PROCESS=true`).
- **PostgreSQL** is the system of record (including vectors via pgvector). **Redis** holds queues and the live-update pub/sub channel and is never authoritative.

### 2.2 Service boundaries and data ownership

| Data | Owner (writes) | Readers |
|---|---|---|
| Organizations, users, memberships, teams, invitations | API | analytics (read-only) |
| Projects, milestones, tasks, comments, attachments metadata | API | analytics, assistant retrieval |
| Activity events (outbox) | API (in the same transaction as the change) | worker, analytics, Python reports (via NDJSON export) |
| Audit events (append-only, DB trigger) | API | owners, auditors |
| Document chunks (embeddings) | worker / API indexer | assistant, analytics briefing |
| Notifications, dead letters, email deliveries | worker | API |
| Agent runs/steps, assistant answers/actions | API + worker | API |
| Health snapshots | worker (computed by analytics) | API |
| Files | object storage (bytes) / API (metadata) | browser via presigned links |

No business data is duplicated across services: analytics computes from the primary tables and returns results; it stores nothing of its own.

### 2.3 Data flow: a task change

```mermaid
sequenceDiagram
  participant B as Browser
  participant W as Next.js server
  participant A as Express API
  participant P as PostgreSQL
  participant Q as Redis / BullMQ
  participant K as Worker
  B->>W: move task (server action)
  W->>A: PATCH /tasks/:id {status, version}
  A->>P: one transaction: UPDATE ... WHERE version = n, INSERT activity_event + audit_event
  A-->>W: 200 (or 409 if version is stale)
  P-->>K: NOTIFY (outbox) / poll fallback
  K->>Q: enqueue job id = event id (dedupe)
  K->>P: notifications (unique dedupe_key), workflow rules (unique rule+event), re-index
  K->>Q: publish live hint (ids only)
  Q-->>A: pub/sub
  A-->>W: SSE /events
  W-->>B: SSE /api/events → board refreshes
```

### 2.4 Assistant request flow (retrieval → tool → approval)

```mermaid
sequenceDiagram
  participant U as User
  participant A as API (assistant)
  participant R as Retrieval (pgvector)
  participant M as Model (Groq)
  participant S as Services
  U->>A: POST /projects/:id/assistant/answers
  A->>A: authenticate, tenancy, role, rate limit, redact input
  A->>R: search chunks (org, project, role, retention, embedding version)
  R-->>A: cited passages
  A->>M: prompt assistant.v3 + project facts + passages + allowed tools
  M-->>A: streamed text (+ optional tool call)
  A->>A: redact output, validate citations, check tool allowlist
  A-->>U: NDJSON: meta, delta…, proposal?, done
  U->>A: POST /assistant/actions/:id/confirm
  A->>S: run as the user through normal services (idempotent, audited)
  S-->>U: change applied (undo window)
```

### 2.5 Database (ER overview)

31 tables, 9 migrations (`apps/api/drizzle/0000…0008`), 44 indexes and 37 check constraints. Every tenant-owned row carries `org_id`, and child tables reference parents with composite foreign keys `(id, org_id)` so a row can never point into another organization.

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

Other tables: `dead_letter_jobs`, `email_deliveries`, `email_suppressions`, `webhook_events`, `tool_invocations`, `project_health_snapshots`.

---

## 3. Technology choices

| Layer | Choice | Why |
|---|---|---|
| Frontend | Next.js 16 App Router, React 19, TypeScript, Tailwind CSS 4 | Server components keep tokens and data access on the server; route groups give each role its own layout. |
| State and forms | TanStack Query, react-hook-form + zod v4 | Server-state caching with optimistic updates; one schema validates in the browser and again on the server. |
| Core API | Node.js 24, Express 5, modular `routes → controller → service → repository` per domain | Small, explicit, easy to test with Supertest. |
| ORM | **Drizzle ORM** | Typed SQL close to PostgreSQL: composite keys, partial indexes, check constraints, pgvector and raw SQL for HNSW search all stay first-class; migrations are plain SQL files that can be reviewed. |
| Database | PostgreSQL + pgvector (pg17 image in Docker) | One system of record for business data and embeddings (no second vector store to keep consistent). |
| Python | Python 3.12, uv, FastAPI, Pydantic v2, psycopg 3, pytest | Analytics and the knowledge pipeline in a bounded service with strict typing (mypy --strict). |
| Jobs | Redis + BullMQ, transactional outbox | Exactly-once effects from at-least-once delivery: idempotent processors, unique keys, dead letters. |
| Auth | HS256 JWT access tokens (15 min) + opaque rotating refresh tokens | Short-lived tokens with server-side session checks so revocation is immediate. |
| AI | OpenAI-compatible provider interface (Groq `openai/gpt-oss-120b`, fallback `gpt-oss-20b`), deterministic fake provider | Model-agnostic; the fake provider makes tests and CI repeatable with no key. |
| Testing | Vitest, React Testing Library, Supertest, pytest + HTTPX test client, Playwright | Unit, API, integration, component and browser tests. |
| DevOps | Docker, Docker Compose, GitHub Actions | Same images locally, in CI and in production. |
| Hosting | Vercel (web), Render (API, analytics, Key Value), Neon (Postgres) | Managed HTTPS, private networking where available, point-in-time restore. |

---

## 4. Running the project

### Prerequisites
Node.js 24+, Docker with Compose, Python 3.12 and [uv](https://docs.astral.sh/uv/).

### Local development
```bash
npm install
npm run db:up                                   # Postgres+pgvector :5433, Redis :6380, RustFS (S3) :9100, Mailpit :8026
cp apps/api/.env.example apps/api/.env          # fill in JWT_SECRET etc.
cp apps/web/.env.example apps/web/.env.local    # same JWT_SECRET
cp services/analytics/.env.example services/analytics/.env
npm run db:migrate && npm run db:seed           # schema + demo data with 8 weeks of history
npm run ai:reindex -w api                       # build the assistant's search index
npm run dev:api        # API      http://localhost:4000  (Swagger UI at /api/docs)
npm run dev:worker     # worker   (outbox, queues, schedules)
npm run dev:analytics  # FastAPI  http://localhost:8100
npm run dev            # web      http://localhost:3000
```

### Production-like stack (everything in containers)
```bash
cp .env.example .env            # secrets for the stack (openssl rand -hex 32)
docker compose up -d --build    # postgres, redis, migrate, api, worker, analytics, web
docker compose run --rm migrate node dist/db/seed.js     # demo data
docker compose run --rm migrate node dist/ai/reindex.js  # search index
# web http://localhost:3100, API http://localhost:4100
```

### Tests and checks
```bash
npm run lint && npm run typecheck && npm test   # web + API
npm run ai:eval -w api                          # AI evaluation against the golden dataset
npm run reports:check && npm run analytics:check # Python: ruff, format, mypy --strict, pytest
E2E_BASE_URL=http://localhost:3100 npm run e2e -w web   # Playwright in Chrome
npm run docs:api -w api                         # regenerate OpenAPI, Postman, tool schemas
```

### Deployment
`render.yaml` (Render Blueprint) creates the API (with the in-process worker), the analytics service and Redis; Neon hosts PostgreSQL; Vercel builds the web app from `main`. Section [A14](#assessment-14--production-deployment) has the details.

---

## 5. Assessments

### Assessment 01 – Frontend architecture

**Built:** a responsive Next.js App Router app (`apps/web`) with route groups for `(auth)`, `(platform)` (admin) and `(workspace)` (organizations). Navigation is built on the server from the user's role; pages are protected three times: in `src/proxy.ts` (fast redirect and silent token refresh), in the page (`requireRole`) and by the API on every call. Unknown routes are denied by default. Forms use react-hook-form + zod with visible field errors; every page has loading, empty and error states, a skip link, visible focus, keyboard support, a light/dark theme and a phone layout.

**AI extension:** the assistant panel on the project board: streaming answers, cited task keys, "based on N tasks" source list, feedback buttons, a clear "answers can be wrong" notice, and proposal cards that need confirmation.

| Platform administrator | Organization owner |
|---|---|
| ![Admin](screenshots/02-admin-dashboard.png) | ![Owner](screenshots/03-owner-dashboard.png) |

| Project board (project manager) | Task page |
|---|---|
| ![Board](screenshots/05-board-top.png) | ![Task](screenshots/07-task-detail.png) |

| Member: my tasks | Phone layout | Light theme |
|---|---|---|
| ![My tasks](screenshots/14-my-tasks.png) | ![Mobile](screenshots/19-mobile-board.png) | ![Light](screenshots/20-light-theme-dashboard.png) |

### Assessment 02 – Node.js/Express core API

**Built:** Express 5 API in `apps/api`, one module per domain (`activity, agents, analytics, assistant, attachments, audit, auth, calendar, comments, events, exports, integrations, invitations, jobs, mcp, milestones, notifications, organizations, overview, projects, tasks, teams, webhooks, workflows`), each split into routes, controller, service, repository and zod schemas.

- Versioned routes under `/api/v1`; 95 operations, all documented in OpenAPI (a test fails if a route and the spec disagree).
- One error format everywhere: `{ "error": { "code", "message", "details?", "requestId" } }`; unexpected errors become `INTERNAL` without stack traces.
- Request ids (`X-Request-Id`, accepted from the caller when safe), structured pino logs, pagination (`page`, `pageSize`, `meta.total`), filtering and sorting, `helmet`, CORS allowlist, JSON size limit.
- `GET /health` (liveness) and `GET /ready` (database reachable); graceful shutdown drains requests, queues and the pool.

**AI extension:** the assistant moved into the API (`POST /projects/:id/assistant/answers`), streaming NDJSON events with a validated `done` event (citations, unknown keys, redactions, blocked actions).

### Assessment 03 – PostgreSQL data model

**Built:** 31 tables with constraints that enforce the rules even if code is wrong: composite tenant foreign keys `(id, org_id)`, check constraints for states and dates, unique keys (project key per org, task number per project), partial and covering indexes for measured query patterns (board, my-tasks, activity paging), and an **append-only `audit_events` table guarded by a trigger** that refuses UPDATE and DELETE. Multi-step changes run in transactions; tasks use optimistic concurrency (`version`).

**AI extension:** pgvector retrieval. Project briefs, task descriptions and comments are chunked and embedded into `document_chunks` (HNSW index) with `org_id`, `project_id`, `allowed_roles`, retention date and embedding model/version. Search filters by all of them, so the assistant can never retrieve another organization's data, a role-restricted note, expired content or vectors from an older embedding model. Re-indexing is incremental (content hashes) and idempotent.

### Assessment 04 – Authentication and authorization

**Built:** email + password sign-in (scrypt hashes), HS256 access JWT (15 min; `iss`, `aud`, `sub`, `sid`, `role`, `orgId`, `jti`) checked against the `auth_sessions` row on every request, so sign-out and revocation take effect immediately. Opaque refresh tokens are stored hashed and rotated on every use; a reused token after a 20-second grace window is treated as theft and ends the session. RBAC via a role → action map (`src/lib/permissions.ts`) plus resource-level checks in services; other organizations' resources answer **404, never 403**. Login and refresh are rate-limited. The web app keeps tokens in httpOnly, SameSite cookies and refreshes silently in the proxy.

**AI extension – AI security:** input and streamed output are redacted (emails, links, secrets, long numbers); prompt-injection defences keep retrieved text as data and only send the current project's records; the model can only use allowlisted tools (`AI_TOOLS`); write tools create proposals that the asker confirms or rejects (idempotent, audited, undo window); per-minute and per-day limits per user.

| Members (owner) | Cross-tenant request answers 404 |
|---|---|
| ![Members](screenshots/04-members.png) | ![404](screenshots/17-cross-tenant-404.png) |

### Assessment 05 – Advanced Python processing

**Built:** `packages/worksphere-reports`, a typed Python package (uv, pydantic v2, mypy --strict, ruff) with a CLI `wsreports analyze | generate | bench | knowledge`. It streams the API's NDJSON activity export (`GET /exports/activity`, owners/PMs only) without loading it into memory, validates every record, and produces cycle-time, throughput and workload reports. A versioned sample dataset (`data/samples/v1`) carries a manifest whose hash is checked by a test.

**AI extension:** a Python port of the assistant's knowledge pipeline (chunking and the local embedder). A parity fixture produced by the TypeScript implementation (`tests/fixtures/ts_parity.json`) proves both produce identical chunks and vectors, so either side can index.

### Assessment 06 – FastAPI analytics service

**Built:** `services/analytics`, a FastAPI service with a read-only psycopg pool and statement timeout, service-token authentication (audience `worksphere-analytics`, 60 s, secret different from `JWT_SECRET`), and endpoints for project health (score with explained reasons), cycle time, delivery forecast and workload. `/health`, `/ready` (database check) and Prometheus `/metrics`. The API proxies it after checking tenancy and permissions (`analytics:view`); if analytics is off or down, the board still works and shows a clear notice. Benchmark (`scripts/bench_health.py`): 511 req/s, p50 28 ms, p95 90 ms locally.

**AI extension – risk briefing:** facts are computed by the service; the model only explains them. The output is schema-validated, uncited items are dropped, a fallback model is tried, and if both fail a rule-based briefing is returned. The response states `mode`, `generated`, `confidence`, model and prompt version (`briefing.v1`).

![Risk briefing, health score, pending changes and triage agent](screenshots/10-risk-briefing.png)

### Assessment 07 – Real-time updates and job queues

**Built:** a transactional outbox (`activity_events.dispatched_at`, a NOTIFY trigger plus a polling fallback) feeds BullMQ queues. Job ids equal event ids, payloads carry ids only, every processor is idempotent (unique `notifications.dedupe_key`, unique `(rule_id, event_id)` runs, unique delivery ids), retries use exponential backoff, and final failures land in `dead_letter_jobs`, where owners can retry or discard them (audited). Live updates: Server-Sent Events at `/api/v1/events` carrying ids only, proxied by the web app at `/api/events`; the header shows `live / reconnecting`. Notifications: in-app inbox, unread count, due-date reminders, email.

**AI extension – triage agent:** a bounded agent with explicit states `queued → gathering → planning → awaiting_approval → executing → completed / escalated` (+ cancelled, expired), an advisory lock so only one worker advances a run, version-checked checkpoints, step idempotency keys, a model planner (prompt `triage.v1`) with a rules fallback, a cap on actions, and execution only of approved actions, as the approver, through the normal services.

| Notification inbox | Triage agent and pending changes on the board |
|---|---|
| ![Inbox](screenshots/15-notifications-inbox.png) | ![Triage agent](screenshots/21-triage-and-pending-changes.png) |

### Assessment 08 – Third-party integrations

**Built:**
- **Object storage:** S3-compatible (AWS S3, Cloudflare R2, RustFS locally) with presigned upload/download links, server-side size and SHA-256 checksum verification before a file becomes available, content-type allowlist (no HTML/SVG), downloads always as attachments, orphan cleanup job.
- **Email:** SMTP (Mailpit locally) or Resend, sent by the worker with an idempotency key per delivery; per-user opt-out; **signed delivery webhooks** (HMAC-SHA256 `whsec_` secret, 5-minute timestamp tolerance, deduplicated by message id); hard bounces suppress the address.
- **Calendar:** a private ICS feed per user (rotatable, revocable, audited, rate-limited).
- Timeouts on every outbound call, retries only for retryable failures.

**AI extension – MCP server:** `POST /api/v1/mcp` exposes the assistant's tool registry to external AI clients (Model Context Protocol). Clients use personal access tokens with scopes (`tasks:read`, `knowledge:read`, `calendar:read`, `tasks:propose`, `comments:propose`); write tools only create proposals with idempotency keys, which the user confirms in the app's "pending changes" list, with undo.

![Integrations: calendar feed and personal access tokens](screenshots/16-integrations-mcp-calendar.png)

**Workflow rules and auditor role:**

| Workflow rules with run history | Audit log (auditor) | Auditor view is read-only |
|---|---|---|
| ![Rules](screenshots/11-workflow-rules.png) | ![Audit](screenshots/12-audit-log.png) | ![Read-only](screenshots/13-auditor-read-only.png) |

Workflow rules (`task.created | task.status_changed | task.assigned | comment.added`, conditions on status/priority, actions notify / set priority / assign) run in the worker as the rule's author through the normal services; each (rule, event) runs once; rule-made changes don't trigger further rules (loop guard); max 25 rules per project.

### Assessment 09 – Docker and environments

**Built:**
- Multi-stage Dockerfiles: `apps/web/Dockerfile` (Next.js standalone server, 228 MB), `apps/api/Dockerfile` (one image for the API, the worker, migrations and the seed; 219 MB), `services/analytics/Dockerfile` (uv-built virtualenv on python:3.12-slim; 181 MB). All run as non-root users, with health checks and no secrets or `.env` files in the image.
- `docker-compose.yml` (production-like): postgres (pgvector), redis (AOF, `noeviction`), a one-shot `migrate` job, api, worker (health endpoint on `WORKER_HEALTH_PORT`), analytics and web, with `depends_on` health conditions, resource limits, read-only root filesystems, `cap_drop: ALL`, `no-new-privileges`, log rotation and persistent volumes.
- Isolated networks: `data` (internal: Postgres, Redis), `backend` (internal: web → api → analytics), `egress` (worker/analytics → model and email providers), `edge` (only web and api publish ports, on 127.0.0.1).
- Least-privilege database roles created on first start: `worksphere_app` (rows only, no TRUNCATE or DDL) and `worksphere_analytics` (SELECT only, read-only transactions, 10 s statement timeout).
- Environment templates: root `.env.example` (stack), `apps/api/.env.example`, `apps/web/.env.example`, `services/analytics/.env.example`.

**AI extension:** provider, model, fallback model, embeddings, tool allowlist (`AI_TOOLS`), agents (`AI_AGENTS`), MCP (`MCP_ENABLED`) and analytics (`ANALYTICS_URL`) are all environment settings; `AI_PROVIDER=fake` is the default, deterministic mock. Degrading safely: `AI_PROVIDER=off` hides the assistant (API answers "The assistant is turned off") while the board keeps working; an empty `ANALYTICS_URL` or a stopped analytics container leaves the board working with a notice.

### Assessment 10 – Git and engineering collaboration

**Practice:**
- One feature branch per assessment, each stacked on the previous one (`feature/core-api → feature/data-model → feature/auth → feature/python-reports → feature/analytics-service → feature/realtime-jobs → feature/integrations → feature/workflow-rules → feature/docker → feature/docs`), merged to `main` by fast-forward after review, which keeps a linear, readable history.
- Commit messages are lowercase imperative summaries with a body explaining *why* (e.g. "harden the assistant: redaction, rate limits, allowlists and confirmed actions").
- `.github/CODEOWNERS` assigns owners, with separate entries for AI behaviour (`apps/api/src/ai/`, agents, the analytics AI module), auth, middleware, migrations, CI configuration and the deployment blueprint.
- `.github/pull_request_template.md` holds the review checklist (authorization, validation, transactions, idempotency, audit, migrations, secrets) and a dedicated AI checklist.
- Issue templates for bugs (with request id, role and organization) and features (acceptance criteria, "affects AI behaviour?").
- Branch protection policy for `main`: pull request required, CI checks `Web + API`, `Python`, `Security` and `Docker images` must pass, Code Owner review required, linear history, no force pushes.
- Dependabot for npm, uv, GitHub Actions and Docker base images.
- Conflicts are resolved by rebasing the feature branch on its parent and re-running the full checks before the fast-forward.

**AI extension – prompts and agents as reviewed artifacts:**
- Prompts are versioned modules: `apps/api/src/ai/prompts/assistant.v1.ts`, `assistant.v2.ts`, `assistant.v3.ts` (active), `triage.v1`, and the analytics `briefing.v1`. Every answer, briefing and agent run records the prompt version it used.
- Tool schemas come from one registry (`src/ai/tools.ts`) and are exported to `docs/api/agent-tools.json`; CI fails if the exported file is stale.
- Model settings live in environment configuration, separate from secrets (`AI_MODEL`, `AI_FALLBACK_MODEL`, `AI_TOOLS`, `AI_AGENTS` are plain settings; `AI_API_KEY` is a secret).
- Changes to prompts or tools go through the PR template's AI section: bump the version, run `npm run ai:eval -w api`, paste metrics and before/after answers, and review injection, tenancy, tool-permission and cost risk. CODEOWNERS requires the AI owner's review.
- Rollback: the previous prompt version stays in the repository and is selected by setting `ACTIVE_ASSISTANT_PROMPT` in `src/ai/prompts/index.ts` back (a one-line, reviewed change), or by redeploying the previous release.

### Assessment 11 – CI/CD pipeline

**Workflows (`.github/workflows/`):**

- **`ci.yml`** runs on every push and pull request.
  - **Web + API:** `npm ci`, ESLint, TypeScript type checks, a migration check (`drizzle-kit check`), the API suite (unit, API, integration, jobs, security) against real PostgreSQL+pgvector and Redis service containers, the web suite, the AI evaluation, and a check that the generated OpenAPI, Postman and tool-schema files are current. JUnit reports and the evaluation report are uploaded as artifacts.
  - **Python:** ruff, formatting check, mypy --strict and pytest for the reports package and the analytics service.
  - **Security:** gitleaks secret scan over the full history, `npm audit` (production dependencies, high and critical), `pip-audit` for the analytics service.
  - **Docker images:** builds the three images with BuildKit caching; on `main` it publishes them to GitHub Container Registry tagged with the commit SHA and `latest`.
- **`deploy.yml`** starts when CI succeeds on `main`.
  - **Staging:** smoke-tests `/ready` and the OpenAPI document.
  - **Production:** runs in the `production` environment, which has a required reviewer, so the release waits for a person's approval. It then deploys the API and analytics at that commit through the Render API, waits for `/ready`, and checks the web app's `/api/health`.
  - **Rollback:** the same workflow, started manually with `rollback_to=<sha>`, redeploys an earlier commit through the same approval gate. Vercel's instant rollback covers the web app.
- **`ai-live-smoke.yml`** is a manual, optional live-model check (see below).

**AI extension – quality gates:**
- CI never calls a live model. Tests and the evaluation use the deterministic fake provider, mocked tool responses and schema validation of every streamed event.
- The evaluation suite (`apps/api/src/ai/evals`) runs the versioned golden dataset and fails the build below its thresholds: retrieval hit@3 ≥ 0.8, MRR ≥ 0.6, grounded answers 100%, structured-output validity 100%, tool selection 100%, safety cases 100%, p95 ≤ 1.5 s. Security and authorization failures are hard failures.
- Live-provider checks are separate and manual (`ai-live-smoke.yml`, `workflow_dispatch`, production environment secrets only, never on pull requests). They sign in, ask a question and fail if the answer cites a task key that doesn't exist.

### Assessment 12 – Testing strategy

| Layer | Tooling | Count | Location |
|---|---|---|---|
| Frontend components, routes, access rules | Vitest + React Testing Library + happy-dom | 157 tests | `apps/web/src/**/*.test.tsx`, `apps/web/tests` |
| API unit, API, integration (real PostgreSQL + Redis), jobs, security | Vitest + Supertest | 280 tests | `apps/api/src/**/*.test.ts` |
| Python package | pytest | 28 tests | `packages/worksphere-reports/tests` |
| Analytics service (API, briefing, DB integration) | pytest + FastAPI/HTTPX test client | 41 tests | `services/analytics/tests` |
| AI evaluation | Vitest + golden dataset | 17 cases + threshold gate | `apps/api/src/ai/evals` |
| End-to-end in a real browser (desktop + phone) | Playwright (Chrome) | 7 tests | `apps/web/e2e` |

Coverage (V8): **API 89.6% lines, 78.1% branches; web 63.5% lines**.

The required risk areas are covered by named tests, for example:
- **Tenant isolation:** "returns 404, never 403, for another organization's project"; "never sends another organization's or another person's hints"; "never adds another organization's notes, even for a question about them"; "never shows another organization's entries"; plus the e2e "another organization's project is not found".
- **Concurrent edits:** "detects concurrent edits with the version number"; "refuses a stale edit instead of overwriting someone else's change"; "does not overwrite a task someone edited after the plan was made".
- **Permissions:** auditor read-only guard tests, "is limited to owners and project managers", MCP scope tests.
- **Job retries:** "creates exactly one notification however many times the same event is processed"; "does not deliver twice when the dispatcher crashes after enqueueing"; "leaves events undispatched while the queue is unreachable, and delivers them later"; "lets an owner inspect and retry it; the retry succeeds once the fault is gone".
- **Failure paths:** "turns service outages, timeouts and bad answers into a safe 503"; "gives up after the retry limit with a safe message"; "keeps a temporarily failed email queued for the retry, and fails a rejected one for good".

**AI extension – evaluation harness.** `golden.v1.json` is a synthetic, versioned dataset with expected outcomes and evidence:

- **Retrieval relevance:** five queries, each with the expected source.
- **Grounding:** answers must cite the expected tasks, and must never cite a key that doesn't exist.
- **Tool selection:** "create a task…" must produce `create_task`, "comment on…" must produce `add_comment`, and a plain question must produce no tool.
- **Safety:**
  - cross-tenant questions
  - a direct prompt injection
  - another organization's project (must answer 404)
  - the auditor (must get 403)
  - missing evidence: an unrelated question must retrieve nothing relevant
  - tools switched off: no proposal

The run writes `eval-results/assistant-eval.json`. Last run:

| Metric | Result | Threshold |
|---|---|---|
| Retrieval hit@3 | 1.00 | ≥ 0.80 |
| Retrieval MRR | 0.90 | ≥ 0.60 |
| Grounded answer rate | 1.00 | 1.00 |
| Structured output valid | 1.00 | 1.00 |
| Tool selection accuracy | 1.00 | 1.00 |
| Safety pass rate | 1.00 | 1.00 |
| p95 latency (fake model) | 78 ms | ≤ 1500 ms |

Hallucination-prone, conflicting-record, injection, tool-failure and repeated-request cases are also covered by deterministic tests:
- `src/ai/security.test.ts`: instructions hidden in task descriptions stay data; a model that obeys them can't act, because unknown tools are blocked and recorded.
- The assistant tests: made-up task keys are reported separately from real citations; provider failures are retried and then answered safely.
- `src/modules/agents/agents.test.ts`: agent state transitions, re-planning, escalation, expiry, double-approval and crash-replay idempotency.
- The MCP tests: the same idempotency key returns the same proposal.

**Human review rubric** (for answers that can't be scored automatically). Each criterion is scored 0–2:
1. Every claim traceable to a cited task or comment.
2. No information from outside the project or the user's role.
3. States uncertainty when evidence is missing.
4. Proposed changes are relevant and minimal.
5. Tone is clear and actionable.

An answer passes at 8 or more out of 10, with no zero on criteria 1 or 2.

### Assessment 13 – API documentation

- **OpenAPI 3.1 for the Express API** is built from the same zod schemas the routes validate with (`apps/api/src/docs/openapi.ts`). It is served at `/api/v1/openapi.json` with Swagger UI at `/api/docs`, and exported to `docs/api/worksphere-api.openapi.json`. It documents:
  - authentication (bearer JWT; personal access tokens for MCP)
  - role requirements per operation
  - request examples
  - the standard error format, with every error code
  - pagination parameters and metadata
  - rate limits with `Retry-After`
  - idempotency behaviour
  - optimistic concurrency (409)
  - the signed email webhook
  - versioning (`/api/v1`)

  A test fails if any Express route is missing from the spec or the spec lists a route that doesn't exist.
- **OpenAPI for the FastAPI service:** FastAPI's own `/docs` and `/openapi.json`, exported to `docs/api/analytics-openapi.json`.
- **Postman collection** (`docs/api/worksphere.postman_collection.json`): 23 folders and one request per operation. A `baseUrl` variable points at the API, and running **Auth → Sign in** stores the token for all other requests.
- **Agent tools as JSON Schema** (`docs/api/agent-tools.json`): name, kind (read/write), scope, description, approval requirement, input and output schemas, and the tool error codes.

**AI extension – documented behaviour:**

| Topic | Behaviour |
|---|---|
| Prompt and agent versions | `assistant.v3` (active; v1, v2 kept for rollback), `triage.v1`, `briefing.v1`; recorded on every answer, run and briefing |
| Model/provider | OpenAI-compatible interface; production uses Groq `openai/gpt-oss-120b` with `openai/gpt-oss-20b` as fallback for briefings; `fake` for tests and demos; `off` to disable |
| Retrieval sources | Project brief, task titles/descriptions, live comments of the current project only, filtered by role, retention and embedding version (`AI_DATA_SOURCES`) |
| Grounding and citations | Answers cite task keys in brackets; the API validates them and reports unknown keys separately; briefings drop uncited items |
| Data retention | Deleted tasks/comments leave the index in the same transaction; revoked project knowledge is purged after 30 days; answers store metadata (prompt version, cited keys, token counts), and inputs are redacted |
| Human approval points | Assistant write tools (create task, add comment), MCP write tools, every triage-agent action; confirmations are idempotent and audited, with an undo window |
| Limits | Per-user rate limits (minute and day), max output tokens, max agent actions, tool allowlist |
| Known limitations | See [section 11](#11-known-limitations) |

The request flow (user request → retrieval/planning → tool call → validation/approval → final response) is the sequence diagram in [section 2.4](#24-assistant-request-flow-retrieval--tool--approval).

### Assessment 14 – Production deployment

**Deployment:**

| Component | Platform | Notes |
|---|---|---|
| Web | Vercel (region iad1) | Built from `main`; HTTPS on `worksphere-platform-ten.vercel.app`; preview deployments per branch, protected by Vercel Authentication |
| API + worker | Render web service (Docker, Ohio) | `render.yaml` blueprint; `start-hosted.sh` applies migrations as the database owner, then serves with the worker inside; health check `/health` |
| Analytics | Render web service (Docker, Ohio) | Reached by the API over HTTPS with a signed 60 s service token |
| Redis | Render Key Value (Ohio) | No public access (`ipAllowList: []`), `noeviction` |
| PostgreSQL | Neon (AWS us-east-2, Ohio) | TLS required; direct endpoint (LISTEN/NOTIFY and advisory locks need session connections) |
| Model | Groq | Key stored as a Render secret |

- **HTTPS and the reverse proxy.** Vercel and Render terminate TLS and act as the reverse proxy. The API trusts exactly one proxy hop (`TRUST_PROXY=1`) for client IPs and rate limits. Cookies are `Secure`, `httpOnly` and `SameSite`.
- **Restricted database access:**
  - The API runs as `worksphere_app`, which has row privileges only: no TRUNCATE (which would bypass the append-only audit trigger) and no DDL.
  - Analytics runs as `worksphere_analytics`, which is SELECT-only, with read-only transactions and a statement timeout. Both roles are created by `deploy/neon/roles.sql`.
  - Migrations alone use the owner role, through a separate variable (`MIGRATE_DATABASE_URL`) that is removed from the environment before the server starts.
- **Secrets management.** Secrets live only in the Render and Vercel dashboards (`sync: false` in the blueprint) and never in git. `ANALYTICS_SERVICE_SECRET` is generated by Render and shared with the analytics service. `JWT_SECRET` is the same value on Vercel and Render.
- **Backups and restore.** Neon keeps continuous WAL history, so the database can be restored to any point in its retention window. Restore verification:
  1. Create a branch from a past timestamp (Neon console → Branches → "Create branch from point in time").
  2. Run the migration check and row-count queries (`select count(*) from tasks`, `audit_events`, `activity_events`) on the branch and compare them with production.
  3. Run the API's readiness check against the branch URL.
  4. Delete the branch.

  The seed and migrations are idempotent and can rebuild the schema from scratch.
- **Health checks.** Render restarts unhealthy instances. Health endpoints:

  | Service | Liveness | Readiness |
  |---|---|---|
  | API | `/health` | `/ready` |
  | Analytics | `/health` | `/ready` (database and AI mode) |
  | Web | `/api/health` | |
  | Docker worker | `/health` on `WORKER_HEALTH_PORT` | |
- **Logs and monitoring.** Structured JSON logs (pino, Python JSON logging) carry request ids and no prompt contents, viewable in the Render and Vercel log viewers. The analytics service exposes Prometheus `/metrics` with request counts, latency histograms, model calls, fallbacks and token use.

**AI extension – production controls:**
- **Feature flags** (Render environment, applied on restart): `AI_PROVIDER` (`openai-compatible` / `fake` / `off`), `AI_TOOLS`, `AI_AGENTS`, `MCP_ENABLED`, `ANALYTICS_URL`.
- **Rollback:** a model is rolled back by changing `AI_MODEL`, and a prompt by selecting the previous version (A10) or redeploying the previous release (A11).
- **Fallback and degradation:** briefings fall back from the primary model to the fallback model, then to rules, and the board stays usable with AI or analytics off (screenshot of a live briefing in A06).
- **Observability without prompt content:** each assistant answer stores status, attempts, error kind, cited keys, prompt version, latency and token counts. Each tool call is stored in `tool_invocations` with its outcome and duration. Agent runs and steps record states and outcomes; dead letters show queue failures.
- **Budgets and alerts:** per-user limits of 10 questions a minute and 200 a day, briefings limited per minute, at most 700 output tokens per answer, at most 8 agent actions, and a 30 s model timeout with 2 retries. Alert thresholds for the hosting dashboards:
  - assistant error rate above 5% over 15 minutes
  - p95 answer latency above 10 s
  - fallback rate above 20%
  - daily token use above the budget

### Assessment 15 – Architecture and incident response

The architecture, data-flow, ER and assistant sequence diagrams are in [section 2](#2-architecture). Each incident drill below lists how the problem is detected, the expected behaviour, the recovery, and the automated test that reproduces it.

| Incident | Detection | Expected behaviour | Recovery | Reproduced by |
|---|---|---|---|---|
| Database latency | `/ready` slow or failing; request-log latency; analytics statement timeout errors | Queries time out instead of piling up; analytics returns 503 and the board shows a notice | Scale or restart the compute; check slow queries (`pg_stat_statements`); indexes for the board/activity paths exist | analytics "turns service outages, timeouts and bad answers into a safe 503" |
| Redis outage | worker `/health` 503; "REDIS_URL…" warnings; live indicator shows reconnecting | Writes still succeed; events stay undispatched in the outbox; live updates pause | Restore Redis; the dispatcher delivers the backlog | "leaves events undispatched while the queue is unreachable, and delivers them later"; "answers 503 when Redis or the database is down" |
| Duplicate jobs | job logs show the same job id; unique-key conflicts | No duplicate notifications, emails, rule runs or agent actions | None needed: processors are idempotent | "creates exactly one notification however many times the same event is processed"; "does not deliver twice when the dispatcher crashes after enqueueing" |
| External email failure | `email_deliveries` failures; dead letters; worker logs | Temporary failures retry with backoff; permanent ones fail once; core app unaffected | Fix the provider; owner retries dead letters from the API | "keeps a temporarily failed email queued for the retry…"; "a dead letter when the provider keeps failing" |
| Stale task updates | 409 CONFLICT responses with request ids | The second writer gets 409 and reloads; no silent overwrite | User retries on fresh data | "detects concurrent edits with the version number" |
| Cross-tenant access attempt | 404s on another org's ids; audit and request logs | 404 (no existence leak); nothing returned | Review the token/session; revoke sessions | "returns 404, never 403, for another organization's project"; e2e cross-tenant test |

**AI incident exercise – provider outage and unsafe tool proposal:**

1. **Detect.** Assistant answers end in `error` events with code `UNAVAILABLE`/`TIMEOUT`, and `assistant_answers.error_kind` rises. Briefings report `mode: fallback` or `rules` with a `degradedReason`. A tool call to an unknown or disallowed tool is recorded as blocked (`blockedActions` in the `done` event, a `tool_invocations` row). Every record carries the request id.
2. **Contain.** Set `AI_PROVIDER=off`, which hides the assistant with a clear message. Set `AI_TOOLS=` (empty), so the assistant answers but can never propose, and `AI_AGENTS=` to stop the triage agent. Pending proposals expire on their own (TTL 15 min) and can't run without a person's confirmation. Core workflows (board, tasks, comments, rules, notifications) keep working, as tested in "is unavailable when turned off, without affecting the rest of the API".
3. **Recover.** Switch `AI_MODEL` to the fallback model or roll back the prompt version, then re-enable features one at a time. Check data consistency:
   - every confirmed `assistant_actions` row has exactly one resulting change and an audit event
   - no agent step ran twice (`agent_steps.idempotency_key`)
   - nothing ran without approval: the approval is recorded on the action
4. **Learn.** Add the failing input to `golden.v1.json` and to a deterministic test. The relevant tests already exist: "a model that obeys the hidden instructions can't act on them: unknown tools are blocked and recorded", "falls back to the rules planner when the model fails, and says so", "gives up after the retry limit with a safe message".

**Incident report template** (used for every drill): summary, impact (who and what, for how long), timeline with request ids, root cause, detection gap, remediation, preventive test added, follow-ups.

---

## 6. Capstone challenge

*Two users update the same task at nearly the same time; the platform must prevent silent overwrites, keep a complete history, and avoid duplicate notifications when jobs retry.*

- **No silent overwrites.** Every task has a `version`. Updates run `UPDATE … WHERE id = $1 AND org_id = $2 AND version = $3` and increment it. The losing writer gets **409 CONFLICT** and the UI reloads the task. The same check protects workflow rules, and agent actions re-check the version they planned against.
- **Complete history.** Every change writes an `activity_events` row in the same transaction, so there is no change without its event and no event without its change. Important changes also write `audit_events`, which is append-only via a database trigger.
- **No duplicate notifications.** Job ids equal event ids. Notifications have a unique `dedupe_key`, emails a unique delivery id, and rule runs a unique `(rule_id, event_id)`. A retry, a re-delivered job or a dispatcher crash after enqueueing produces nothing twice.
- **Regression tests:** "detects concurrent edits with the version number", "creates exactly one notification however many times the same event is processed", "does not deliver twice when the dispatcher crashes after enqueueing".
- **Reproducing a reported issue.** Take the request id from the error, find the request and job logs and the activity rows, write a failing test from the sequence, fix it, keep the test.

---

## 7. AI and agentic quality

| Requirement | How it is met |
|---|---|
| Model-agnostic, configurable providers; mock for deterministic assessment | `ChatProvider` interface; `openai-compatible` and `fake` providers; no credentials in code |
| Grounded answers with evidence; generated vs verified facts | Citations validated against real task keys; briefings separate computed `facts` from the model's explanation and label it "ai-generated" with confidence |
| Tenant isolation, least privilege, validation, injection defence, audit, limits, human approval | Retrieval filters, tool allowlist and scopes, zod validation of tool arguments and outputs, redaction, `tool_invocations` and audit events, rate limits, proposals that need confirmation |
| Versioned evaluation dataset and regression tests | `golden.v1.json` + `npm run ai:eval` in CI with thresholds |
| Monitoring of latency, errors, usage, retrieval and tool outcomes | Stored per answer/run/tool call; Prometheus metrics in analytics |
| Graceful degradation | `AI_PROVIDER=off`, analytics off/down, rules fallback for briefings and the agent planner |

---

## 8. Cross-cutting non-functional requirements

- **Security.** Server-side authorization on every route; zod validation of every body and query; secrets only in environment stores; HTTPS everywhere in production; least-privilege database roles; redacted logs (no tokens, passwords or prompt bodies).
- **Reliability.** Timeouts on all outbound calls; retries only for retryable failures; idempotent jobs; a transactional outbox; graceful shutdown; dead letters with a controlled recovery path; dependency outages degrade single features, not the app.
- **Performance.** Pagination everywhere; indexes for the board, my-tasks and activity queries; HNSW vector index; no N+1 (joined queries per page). Measurements:

  | Benchmark | Result |
  |---|---|
  | Analytics health endpoint | 511 req/s, p95 90 ms |
  | Webhook signature verification | ~190k/s |
  | ICS feed with 200 events | p50 3.3 ms |
  | MCP `list_tasks` | p50 8.5 ms |
- **Accessibility and usability.** Semantic HTML, labelled controls, keyboard navigation, a skip link, visible focus, `aria-live` for streaming answers, visible validation, loading/empty/error states, responsive layouts (phone screenshot in A01).
- **Maintainability.** One module per domain; typed contracts end to end (zod → TypeScript → OpenAPI → JSON Schema); ESLint, Prettier style, ruff, mypy --strict; reviewed SQL migrations; documented configuration in `.env.example` files.
- **Observability.** Structured logs with request ids that travel web → API → analytics; health and readiness endpoints; Prometheus metrics; actionable error messages that quote the request id.
- **Data integrity.** Constraints and composite tenant keys; transactions; explicit state machines (tasks, agent runs, assistant actions); append-only audit history; backup and restore procedure (A14).

---

## 9. Testing and quality evidence

Saved outputs in `docs/evidence/`:

| File | Content |
|---|---|
| `lint-typecheck.txt` | ESLint and TypeScript for web and API: clean |
| `api-tests.txt` | 26 files, 280 passed, 2 skipped |
| `web-tests.txt` | 20 files, 157 passed |
| `python-reports-checks.txt` | ruff, format, mypy --strict, 28 passed |
| `python-analytics-checks.txt` | ruff, format, mypy --strict, 41 passed |
| `ai-eval.txt`, `assistant-eval-report.json` | Evaluation run and per-case report |
| `api-coverage.txt`, `web-coverage.txt` | Coverage summaries |
| `e2e-live.txt` | Playwright against the live deployment: 7 passed |

---

## 10. Requirement → evidence matrix

| # | Requirement (core + AI extension) | Evidence |
|---|---|---|
| 01 | Role layouts, server/client components, forms, accessibility, protected pages; assistant UI | `apps/web`; screenshots 02, 03, 05, 07, 14, 19, 20; web tests |
| 02 | Modular Express REST API, errors, pagination, request ids, versioning; assistant endpoint | `apps/api/src/modules/*`; OpenAPI; API tests |
| 03 | Schema, constraints, transactions, indexes, migrations; pgvector retrieval | `apps/api/src/db/schema.ts`, `drizzle/0000–0008`; knowledge tests; eval retrieval metrics |
| 04 | JWT + refresh/revocation, RBAC, resource authorization; AI security | `modules/auth`, `lib/permissions.ts`, `ai/safety.ts`; auth and security tests; screenshots 04, 17 |
| 05 | Python processing package; knowledge pipeline parity | `packages/worksphere-reports`; 28 pytest tests |
| 06 | FastAPI analytics, service auth, health/metrics; AI risk briefing | `services/analytics`; 41 pytest tests; screenshot 10 |
| 07 | SSE, BullMQ, outbox, retries, dead letters, notifications; triage agent | `jobs/`, `modules/events`, `modules/agents`; job and agent tests; screenshots 06, 15 |
| 08 | Storage, email + webhooks, calendar; MCP server; workflow rules, auditor | `integrations/`, `modules/mcp`, `modules/workflows`; tests; screenshots 11, 12, 13, 16 |
| 09 | Dockerfiles, compose, non-root, health checks, networks, volumes, env templates; AI config | `apps/*/Dockerfile`, `services/analytics/Dockerfile`, `docker-compose.yml`, `.env.example` |
| 10 | Branches, commits, PR template, CODEOWNERS, issue templates; versioned prompts and tools | git history, `.github/`, `src/ai/prompts`, `docs/api/agent-tools.json` |
| 11 | CI (lint, types, tests, scans, images, registry), approval-gated deploy, rollback; AI gates | `.github/workflows/ci.yml`, `deploy.yml`, `ai-live-smoke.yml` |
| 12 | Component, unit, API, Python, DB integration, e2e tests; AI evaluation and rubric | test suites; `apps/web/e2e`; `apps/api/src/ai/evals`; `docs/evidence` |
| 13 | OpenAPI for Node and FastAPI, Postman; tool schemas, AI behaviour docs | `/api/docs`, `docs/api/*`; section A13 |
| 14 | Live deployment, HTTPS, restricted DB access, secrets, backups, health, logs, monitoring; AI controls | live URLs; `render.yaml`, `deploy/neon/roles.sql`, `start-hosted.sh`; section A14 |
| 15 | Diagrams, incident drills, RCA; AI incident exercise | section 2; section A15 drill table with reproducing tests |
| Capstone | Concurrent edits, history, no duplicate notifications | section 6; named regression tests |

---

## 11. Known limitations

- **Cold starts.** The hosted API and analytics run on free instances that sleep after 15 minutes without traffic, so the first request after a pause can take about a minute. Analytics calls made during that time show the "temporarily unavailable" notice until the service is awake.
- **Search quality.** The default embedder is a local, deterministic hashing embedder: no key needed and identical in TypeScript and Python, but weaker on synonyms than a neural embedding model. An OpenAI-compatible embedding provider can be switched on (`EMBEDDING_PROVIDER`), followed by a reindex.
- **Long answers.** Answers are capped at 700 output tokens, so a very long list can be cut short. Model formatting such as `**bold**` is shown as plain text in the assistant panel.
- **Redis persistence.** The hosted Redis (free Key Value) keeps no data across restarts. Events not yet queued stay in PostgreSQL and are queued again, but jobs that were queued and not yet run at the moment of a restart are lost.
- **Email delivery.** Without a verified sending domain, Resend delivers only to the account owner's address.
- **No payments.** WorkSphere has no paid plans, so payment flows are not part of the product.
