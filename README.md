# WorkSphere

Multi-tenant project management and workflow automation platform. Organizations plan projects, assign work, collaborate, automate workflows and track delivery, and each organization sees only its own data.

Live: https://worksphere-platform-ten.vercel.app

## Assessments

### 01 Frontend architecture

A responsive Next.js 16 App Router application in [`apps/web`](apps/web), written in TypeScript with Tailwind CSS, TanStack Query, and react-hook-form with zod.

- Separate layouts for the four roles: platform admin, organization owner, project manager and member. Navigation is built on the server from the user's role.
- Protected pages are checked in three layers: the proxy, the page, and the server data layer. Every query is filtered by organization, and another organization's project returns 404.
- Reusable, accessible forms validated in the browser and again on the server, with field errors and safe failure messages.
- Loading, empty and error states, a skip link, visible focus, a light/dark theme and a phone layout.
- 86 automated tests cover the success path, invalid input, authorization and failure cases. A 26-step browser walkthrough passes on the live deployment.

Sign-in is a password-less demo and data comes from an in-memory store with sample records. Both are stand-ins until Assessments 02 to 04 add the API, database and real authentication.

Write-up: [docs/assessments/A01-frontend-architecture.md](docs/assessments/A01-frontend-architecture.md)
Report and evidence: [docs/assessments/A01/](docs/assessments/A01)

## Quick start

Requires Node.js 24 or later.

```bash
npm install
cp apps/web/.env.example apps/web/.env.local   # set SESSION_SECRET
npm run dev                                     # http://localhost:3000
```

Run the checks with `npm run typecheck`, `npm run lint`, `npm test` and `npm run build`.

Demo accounts: `admin@worksphere.test`, `owner@acme.test`, `pm@acme.test`, `member@acme.test`, and `owner@globex.test` (a second organization).

## Repository layout

```
apps/web/          Next.js frontend (Assessment 01)
docs/assessments/  write-up, report and evidence for each assessment
archives/          chosen design: Terminal theme preview (themes/) and orbit logo files (branding/)
```
