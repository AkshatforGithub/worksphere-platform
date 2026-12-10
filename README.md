# WorkSphere

Multi-tenant project management and workflow automation platform: organizations plan projects, assign work, collaborate, automate workflows and track delivery, and each organization sees only its own data.

Built one assessment at a time; each assessment has its own write-up in [`docs/assessments/`](docs/assessments).

| # | Assessment | Status | Code | Write-up |
|---|---|---|---|---|
| 01 | Frontend architecture | ✅ done (mock backend and demo sign-in, see write-up) | [`apps/web`](apps/web) | [A01](docs/assessments/A01-frontend-architecture.md) |
| 02 | Node.js/Express core API | next | | |

## Quick start

Requires Node.js 24+.

```bash
npm install
cp apps/web/.env.example apps/web/.env.local   # set SESSION_SECRET
npm run dev                                     # http://localhost:3000
```

Run the checks with `npm run typecheck`, `npm run lint`, `npm test` and `npm run build`.

## Repository layout

```
apps/web/          Next.js frontend (A01)
docs/assessments/  per-assessment documentation and evidence
archives/          chosen design: Terminal theme preview (themes/) and orbit logo files (branding/)
```
