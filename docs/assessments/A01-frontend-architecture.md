# Assessment 01 — Frontend architecture

**Objective (from the brief):** a responsive Next.js App Router application with role-specific layouts for platform administrators, organization owners, project managers and members; deliberate use of server and client components; reusable forms; accessible navigation; protected pages.

**Status:** done, with one clearly marked mock: sign-in has no password and data lives in memory until the Express API (A02), PostgreSQL (A03) and real authentication (A04) exist. See [Known limitations](#known-limitations).

Code: [`apps/web`](../../apps/web) · Evidence: [`A01/`](A01)

---

## 1. Run it

```bash
# from the repo root
npm install
cp apps/web/.env.example apps/web/.env.local   # then set SESSION_SECRET (command is in the file)
npm run dev                                     # http://localhost:3000
```

Sign in with any demo account listed on the login page:

| Account | Role | Lands on |
|---|---|---|
| `admin@worksphere.test` | Platform admin | `/admin` |
| `owner@acme.test` | Organization owner (Acme) | `/dashboard` |
| `pm@acme.test` | Project manager (Acme) | `/dashboard` |
| `member@acme.test` | Team member (Acme) | `/dashboard` |
| `owner@globex.test` | Organization owner (Globex): use it to see tenant isolation | `/dashboard` |

Checks:

```bash
npm run typecheck && npm run lint && npm test     # root scripts forward to apps/web
npm run build                                     # production build
```

## 2. What each role gets

| Page | Platform admin | Owner | Project manager | Member |
|---|:-:|:-:|:-:|:-:|
| `/admin` organizations (all tenants) | allowed | 403 | 403 | 403 |
| `/dashboard` overview (stats differ per role) | 403 | allowed | allowed | allowed |
| `/projects` list | 403 | view and create | view and create | view only |
| `/projects/[id]` board | 403 | own org only | own org only | own org only |
| `/my-tasks` | 403 | allowed | allowed | allowed |
| `/members` + invite | 403 | allowed | 403 | 403 |

There are two layouts: the **platform console** `(platform)/admin` (no organization context) and the **organization workspace** `(workspace)/*`. Both use one `AppShell`, but the sidebar contents (organization card, navigation items, role label) are chosen on the server from the user's role (`navFor(role)`), so a member never receives links to pages they can't open.

## 3. Design decisions

### Authorization happens in three layers, and only the last one is trusted

```
browser ──► proxy.ts ──► page (Server Component) ──► data loader / server action
            optimistic    renders UI for the role      requireRole / requireOrgUser
            redirect                                   + tenant filter  ◄── authoritative
```

1. **`src/proxy.ts`** (Next 16's renamed middleware) verifies the session cookie's signature and expiry and checks the route against `ROUTE_RULES` in `src/lib/auth/access.ts`. It redirects anonymous users to `/login?next=…` and wrong roles to `/forbidden`. This is fast feedback, not security: Next's docs say not to rely on proxy alone.
2. **Pages** hide what a role can't use (for example, members don't get the create-project form).
3. **Data loaders and server actions** (`src/server/data/workspace.ts`, `src/server/actions.ts`) re-read the session on every call, check the role, and filter every query by the caller's `orgId`. A project id from another organization returns **404, not 403**, so the response doesn't confirm the id exists. This layer is what the tests target.

Unknown routes are **denied by default**: a new page stays unreachable until it gets a rule in `ROUTE_RULES`.

### Server vs client components

| Kind | Where | Why |
|---|---|---|
| Server | pages, `AppShell`, `TaskCard`, tables, dashboard stats | Read session and data on the server, ship no JS, keep loaders (and their tenant filters) off the client |
| Client | `SidebarNav` (needs `usePathname` for `aria-current`), forms, `ThemeToggle`, `error.tsx`, `QueryProvider` | Interaction and browser APIs only |

Client components receive **already-filtered, narrow data**: for example, `SessionUser` (id, name, email, role, org name), never the raw session token.

### Cache Components (Next 16 default)

Next 16.5 enables Cache Components, so any component that reads cookies must sit inside `<Suspense>`. Every protected page is built as **Partial Prerender** (`◐` in the build output): the static frame (sidebar logo, header, page titles) is prerendered, and only the session-dependent parts stream in behind skeletons. That is why the build lists most routes as `◐`, and why `11a-member-dashboard-loading-skeleton.png` shows the loading state.

### Forms

- One schema per form in `src/lib/schemas.ts` (zod) is used **twice**: by `react-hook-form` for instant feedback, and again inside the server action as the authoritative check.
- `useActionMutation` (`src/features/forms/`) runs the server action through a **TanStack Query** mutation and maps the result:
  `fieldErrors` → onto the matching fields; other failures → one form-level alert; thrown or network errors → a fixed safe message (no stack traces or internals).
- Every server action returns the same `ActionResult` shape (`ok` / `code` / `message` / `fieldErrors`), with codes `VALIDATION`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `INTERNAL`. A02's REST error envelope will use the same codes.
- Mutations are **not retried automatically** (`retry: 0`): writes aren't idempotent until idempotency keys arrive in A07.

### Accessibility

- Skip link to `#main`; landmarks (`nav` with labels, `main`, `aside`); `aria-current="page"` on the active nav item.
- `Field` links each control to its label, hint and error through `aria-describedby`, and marks errors with `aria-invalid` and `role="alert"`. (A test caught a bug where the hidden hint was still referenced; now fixed and covered.)
- Visible focus ring (amber, 2px), `prefers-reduced-motion` respected, light/dark contrast from the chosen Terminal theme, semantic `table` with `caption`/`scope` on the admin page, `role="progressbar"` on milestones.
- Responsive: below `md` the sidebar becomes a top block with a horizontally scrolling nav (`15-mobile-board.png`).

### Theme

The **Terminal** theme (preview: [`archives/themes/terminal.html`](../../archives/themes/terminal.html)) is implemented as CSS variables mapped to Tailwind v4 tokens in `src/app/globals.css` (`bg-surface`, `text-muted`, `border-line`, `bg-accent`…). Components never use raw hex values. Dark is the default; the toggle saves the choice in `localStorage`, and a tiny inline script applies it before first paint, so there is no flash. The orbit logo is `components/brand/logo.tsx` and the favicon is `app/icon.svg`; the source SVGs are in [`archives/branding/`](../../archives/branding).

## 4. Code map

```
apps/web/src/
  proxy.ts                      optimistic route gate
  lib/auth/roles.ts             roles, labels, permission map (pure)
  lib/auth/access.ts            route rules, navFor, homeFor, safeNextPath (pure)
  lib/auth/session-token.ts     HMAC-SHA256 signed session tokens (Web Crypto)
  lib/schemas.ts                zod schemas shared by forms and actions
  lib/action-result.ts          ActionResult type + helpers
  server/auth/session.ts        getSessionUser / requireRole / requireOrgUser
  server/data/workspace.ts      tenant-scoped loaders
  server/actions.ts             sign in/out, create project, invite member
  server/mock/db.ts             MOCK in-memory store (synthetic data)
  components/ui/                Button, Field/TextField/SelectField/TextAreaField, Badge, Card, EmptyState, ErrorState, Skeleton
  components/layout/            AppShell, SidebarNav, ThemeToggle
  features/                     auth, projects, members, tasks, forms (hook)
  app/(auth)/login              sign-in page
  app/(platform)/admin          platform console
  app/(workspace)/…             dashboard, projects, projects/[projectId], my-tasks, members
  app/forbidden, not-found.tsx, error.tsx, global-error.tsx
```

## 5. Tests

`npm test` runs **86 tests in 8 files** (Vitest + React Testing Library + happy-dom). The full run is in [`A01/test-run.txt`](A01/test-run.txt).

| Brief asks for | Covered by |
|---|---|
| Main success path | create project and invite member succeed and are scoped to the caller's org; sign-in lands on the role's home; role navigation renders |
| Invalid input | field errors for bad name/key/date; invalid email blocked before the server is called; non-object payloads rejected; unsafe `next` redirect targets rejected |
| Authorization / boundary | route matrix for every role; member can't create projects; PM can't invite; owner can't invite an owner or admin; cross-tenant project id → 404; forged/tampered/expired/wrong-secret tokens rejected; a token for a user whose role changed is refused; unknown routes denied |
| Failure path | duplicate project key and duplicate invite → conflict; network failure shows a safe message with no internals; error boundary hides raw error text and shows only the digest |

Server code (session checks, loaders, actions) runs for real in tests. Only Next's cookie jar and `redirect`/`notFound` are replaced by small doubles (`tests/helpers/next-mocks.ts`).

**Browser walkthrough.** I also drove the production build (`next build && next start`) in headless Chrome over the DevTools protocol: sign-in through the real form for all four roles, creating a project, inviting a member, every forbidden route, cross-tenant 404, theme toggle, mobile width, and sign-out. Result: **26/26 checks passed, 0 console errors** ([`A01/browser-walkthrough-results.json`](A01/browser-walkthrough-results.json)). Screenshots are in [`A01/screenshots/`](A01/screenshots). This walkthrough found one bug the unit tests missed: Chrome sends an empty date input as `null`, which the server rejected. The schema now treats `null`/missing optional fields as "not set", with a regression test. Proper Playwright E2E tests are part of Assessment 12.

## Known limitations

| Mock / gap | Replaced in |
|---|---|
| **Demo sign-in with no password**; the login page lists the synthetic demo accounts | A04: real login, short-lived access + rotating refresh tokens, revocation |
| **In-memory data store** (`server/mock/db.ts`); resets on restart; single process only | A02 (Express API) + A03 (PostgreSQL) |
| Invitations are recorded but no email is sent | A08 |
| Board is read-only (no drag-and-drop or task editing yet); concurrent-edit handling is the capstone | A02/A07 |
| Session lasts 8 h with no server-side revocation | A04 |
| No E2E suite in CI yet; browser checks were run with a script | A11/A12 |
| The auditor role from the brief isn't in A01's scope (the objective names four roles) | A04 (read-only role and audit views) |
