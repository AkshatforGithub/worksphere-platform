/**
 * OpenAPI 3.1 description of the WorkSphere API, built from the same zod schemas
 * the routes validate with, so request bodies and queries can't drift from the
 * code. Served at GET /api/v1/openapi.json and rendered at /api/docs; a static
 * copy and a Postman collection are written by `npm run docs:api -w api`.
 */
import { z } from "zod";
import { activityQuery } from "../modules/activity/schemas.js";
import { askBody, feedbackBody, streamEvent } from "../modules/assistant/schemas.js";
import { startUploadBody } from "../modules/attachments/schemas.js";
import { listAuditQuery } from "../modules/audit/schemas.js";
import { loginBody, refreshBody } from "../modules/auth/schemas.js";
import { commentBody } from "../modules/comments/schemas.js";
import { createTokenBody, preferencesBody } from "../modules/integrations/schemas.js";
import { createInvitationBody } from "../modules/invitations/schemas.js";
import { createMilestoneBody, updateMilestoneBody } from "../modules/milestones/schemas.js";
import { updateOrgBody } from "../modules/organizations/schemas.js";
import { createProjectBody, listProjectsQuery, updateProjectBody } from "../modules/projects/schemas.js";
import { createTaskBody, listTasksQuery, updateTaskBody } from "../modules/tasks/schemas.js";
import { teamBody } from "../modules/teams/schemas.js";
import { createRuleBody, updateRuleBody } from "../modules/workflows/schemas.js";

type Method = "get" | "post" | "patch" | "put" | "delete";
type Route = {
  method: Method;
  path: string;
  tag: string;
  summary: string;
  body?: z.ZodType;
  query?: z.ZodObject;
  /** Who may call it; "public" needs no token. */
  roles?: string;
  public?: boolean;
  paged?: boolean;
  status?: number;
  notes?: string;
  /** Extra error responses beyond the common ones. */
  errors?: number[];
  rateLimited?: boolean;
  idempotent?: string;
  example?: unknown;
};

const ALL = "any signed-in member of the organization";
const EDIT = "org_owner, project_manager, member (auditors are read-only)";
const MANAGE = "org_owner, project_manager";
const OWNER = "org_owner";

const routes: Route[] = [
  // auth
  { method: "post", path: "/auth/login", tag: "Auth", summary: "Sign in with email and password; returns an access token (15 min) and a rotating refresh token", body: loginBody, public: true, rateLimited: true, errors: [401], example: { email: "pm@acme.test", password: "worksphere-demo-2026" } },
  { method: "post", path: "/auth/refresh", tag: "Auth", summary: "Exchange a refresh token for a new pair. Reuse after the 20 s grace window revokes the session", body: refreshBody, public: true, rateLimited: true, errors: [401] },
  { method: "get", path: "/auth/demo-accounts", tag: "Auth", summary: "Demo accounts shown on the login page (only when DEMO_LOGIN=true)", public: true },
  { method: "get", path: "/me", tag: "Auth", summary: "The signed-in user, organization, role and enabled features", roles: ALL },
  { method: "post", path: "/auth/logout", tag: "Auth", summary: "End this session", roles: ALL, status: 204 },
  { method: "post", path: "/auth/logout-all", tag: "Auth", summary: "End every session of this user", roles: ALL, status: 204 },
  { method: "get", path: "/auth/sessions", tag: "Auth", summary: "Active sessions of this user", roles: ALL },
  { method: "delete", path: "/auth/sessions/{id}", tag: "Auth", summary: "Revoke one session", roles: ALL, status: 204 },
  // organizations, members, teams, invitations
  { method: "get", path: "/organizations", tag: "Organizations", summary: "All organizations (platform administrators only)", roles: "platform_admin" },
  { method: "get", path: "/organizations/current", tag: "Organizations", summary: "The caller's organization", roles: ALL },
  { method: "patch", path: "/organizations/current", tag: "Organizations", summary: "Rename the organization", body: updateOrgBody, roles: OWNER },
  { method: "get", path: "/members", tag: "Organizations", summary: "Members of the organization with their roles", roles: ALL },
  { method: "get", path: "/teams", tag: "Teams", summary: "Teams in the organization", roles: ALL },
  { method: "post", path: "/teams", tag: "Teams", summary: "Create a team", body: teamBody, roles: OWNER, status: 201, errors: [409] },
  { method: "get", path: "/teams/{id}", tag: "Teams", summary: "A team and its members", roles: ALL },
  { method: "patch", path: "/teams/{id}", tag: "Teams", summary: "Rename a team", body: teamBody, roles: OWNER },
  { method: "delete", path: "/teams/{id}", tag: "Teams", summary: "Delete a team", roles: OWNER, status: 204 },
  { method: "put", path: "/teams/{id}/members/{userId}", tag: "Teams", summary: "Add a member to a team (idempotent)", roles: OWNER, idempotent: "PUT: adding twice is a no-op" },
  { method: "delete", path: "/teams/{id}/members/{userId}", tag: "Teams", summary: "Remove a member from a team", roles: OWNER, status: 204 },
  { method: "get", path: "/invitations", tag: "Invitations", summary: "Pending invitations", roles: OWNER },
  { method: "post", path: "/invitations", tag: "Invitations", summary: "Invite someone by email with a role; the link expires", body: createInvitationBody, roles: OWNER, status: 201, errors: [409] },
  { method: "delete", path: "/invitations/{id}", tag: "Invitations", summary: "Revoke an invitation", roles: OWNER, status: 204 },
  // projects, milestones
  { method: "get", path: "/projects", tag: "Projects", summary: "Projects of the organization", query: listProjectsQuery, roles: ALL, paged: true },
  { method: "post", path: "/projects", tag: "Projects", summary: "Create a project", body: createProjectBody, roles: MANAGE, status: 201, errors: [409] },
  { method: "get", path: "/projects/{id}", tag: "Projects", summary: "A project. Another organization's project answers 404, never 403", roles: ALL },
  { method: "patch", path: "/projects/{id}", tag: "Projects", summary: "Update a project", body: updateProjectBody, roles: MANAGE },
  { method: "delete", path: "/projects/{id}", tag: "Projects", summary: "Archive a project", roles: MANAGE, status: 204 },
  { method: "get", path: "/projects/{projectId}/milestones", tag: "Milestones", summary: "Milestones with progress", roles: ALL },
  { method: "post", path: "/projects/{projectId}/milestones", tag: "Milestones", summary: "Create a milestone", body: createMilestoneBody, roles: MANAGE, status: 201 },
  { method: "patch", path: "/milestones/{id}", tag: "Milestones", summary: "Update a milestone", body: updateMilestoneBody, roles: MANAGE },
  { method: "delete", path: "/milestones/{id}", tag: "Milestones", summary: "Delete a milestone", roles: MANAGE, status: 204 },
  // tasks, comments, attachments
  { method: "get", path: "/projects/{projectId}/tasks", tag: "Tasks", summary: "Tasks of a project with filters, search and sorting", query: listTasksQuery, roles: ALL, paged: true },
  { method: "post", path: "/projects/{projectId}/tasks", tag: "Tasks", summary: "Create a task or subtask", body: createTaskBody, roles: EDIT, status: 201, example: { title: "Write the release notes", priority: "high", assigneeId: "u_member", dueDate: "2027-01-10" } },
  { method: "get", path: "/tasks", tag: "Tasks", summary: "Tasks across projects (My tasks: assignee=me)", query: listTasksQuery, roles: ALL, paged: true },
  { method: "get", path: "/tasks/{id}", tag: "Tasks", summary: "A task with subtasks", roles: ALL },
  { method: "patch", path: "/tasks/{id}", tag: "Tasks", summary: "Update a task. Send the `version` you read; a stale version gets 409 CONFLICT (optimistic concurrency)", body: updateTaskBody, roles: EDIT, errors: [409], example: { status: "review", version: 3 } },
  { method: "delete", path: "/tasks/{id}", tag: "Tasks", summary: "Delete a task and its subtasks", roles: EDIT, status: 204 },
  { method: "get", path: "/tasks/{taskId}/comments", tag: "Comments", summary: "Comments on a task", roles: ALL },
  { method: "post", path: "/tasks/{taskId}/comments", tag: "Comments", summary: "Add a comment", body: commentBody, roles: EDIT, status: 201 },
  { method: "patch", path: "/comments/{id}", tag: "Comments", summary: "Edit your comment", body: commentBody, roles: EDIT },
  { method: "delete", path: "/comments/{id}", tag: "Comments", summary: "Delete a comment (soft delete)", roles: EDIT, status: 204 },
  { method: "get", path: "/tasks/{taskId}/attachments", tag: "Attachments", summary: "Files on a task", roles: ALL },
  { method: "post", path: "/tasks/{taskId}/attachments", tag: "Attachments", summary: "Start an upload: returns a presigned PUT URL valid for STORAGE_URL_TTL_SECONDS", body: startUploadBody(26_214_400), roles: EDIT, status: 201, errors: [503] },
  { method: "post", path: "/attachments/{id}/complete", tag: "Attachments", summary: "Finish an upload; the server verifies size and SHA-256 checksum before the file becomes available", roles: EDIT, errors: [412] },
  { method: "get", path: "/attachments/{id}/download", tag: "Attachments", summary: "A short-lived presigned download link", roles: ALL },
  { method: "delete", path: "/attachments/{id}", tag: "Attachments", summary: "Delete a file", roles: EDIT, status: 204 },
  // activity, audit, overview, notifications, events, exports
  { method: "get", path: "/activity", tag: "Activity", summary: "Activity timeline (task, comment and project events)", query: activityQuery, roles: ALL, paged: true },
  { method: "get", path: "/audit-events", tag: "Audit", summary: "Append-only audit log of important changes", query: listAuditQuery, roles: "org_owner, auditor", paged: true },
  { method: "get", path: "/overview", tag: "Overview", summary: "Dashboard figures for the caller", roles: ALL },
  { method: "get", path: "/notifications", tag: "Notifications", summary: "The caller's inbox", roles: ALL },
  { method: "get", path: "/notifications/unread-count", tag: "Notifications", summary: "Unread count", roles: ALL },
  { method: "post", path: "/notifications/read", tag: "Notifications", summary: "Mark notifications read", roles: ALL, status: 204 },
  { method: "get", path: "/events", tag: "Realtime", summary: "Server-Sent Events stream of live hints (ids only). Heartbeat every 25 s", roles: ALL, errors: [503] },
  { method: "get", path: "/exports/activity", tag: "Exports", summary: "Activity export as NDJSON (the contract the Python reports package reads)", roles: MANAGE },
  // workflow rules, jobs
  { method: "get", path: "/projects/{projectId}/workflow-rules", tag: "Workflow rules", summary: "Rules of a project", roles: ALL },
  { method: "post", path: "/projects/{projectId}/workflow-rules", tag: "Workflow rules", summary: "Create a rule (max 25 per project)", body: createRuleBody, roles: MANAGE, status: 201, errors: [409] },
  { method: "get", path: "/workflow-rules/{id}", tag: "Workflow rules", summary: "A rule", roles: ALL },
  { method: "patch", path: "/workflow-rules/{id}", tag: "Workflow rules", summary: "Update, pause or resume a rule", body: updateRuleBody, roles: MANAGE },
  { method: "delete", path: "/workflow-rules/{id}", tag: "Workflow rules", summary: "Delete a rule", roles: MANAGE, status: 204 },
  { method: "get", path: "/workflow-rules/{id}/runs", tag: "Workflow rules", summary: "Run log: one row per (rule, event), so retries never run a rule twice", roles: ALL },
  { method: "get", path: "/jobs/dead", tag: "Jobs", summary: "Dead-lettered jobs (final failures)", roles: OWNER },
  { method: "post", path: "/jobs/dead/{id}/retry", tag: "Jobs", summary: "Retry a dead job (audited)", roles: OWNER },
  { method: "post", path: "/jobs/dead/{id}/discard", tag: "Jobs", summary: "Discard a dead job (audited)", roles: OWNER },
  // analytics (proxied to the FastAPI service)
  { method: "get", path: "/projects/{projectId}/analytics/health", tag: "Analytics", summary: "Project health score with reasons (from the analytics service)", roles: ALL, errors: [503] },
  { method: "get", path: "/projects/{projectId}/analytics/delivery", tag: "Analytics", summary: "Delivery forecast", roles: ALL, errors: [503] },
  { method: "get", path: "/projects/{projectId}/analytics/cycle-time", tag: "Analytics", summary: "Cycle time statistics", roles: ALL, errors: [503] },
  { method: "post", path: "/projects/{projectId}/analytics/briefing", tag: "Analytics", summary: "AI risk briefing: computed facts explained by the model, every item cited; falls back to a second model, then to rules (`mode`, `confidence`)", roles: ALL, errors: [429, 503], rateLimited: true },
  { method: "get", path: "/analytics/workload", tag: "Analytics", summary: "Workload across the organization", roles: MANAGE, errors: [503] },
  // assistant and agents
  { method: "post", path: "/projects/{projectId}/assistant/answers", tag: "Assistant", summary: "Ask the project assistant. Streams NDJSON events: meta (sources, prompt version), delta (text), proposal (a change waiting for approval), done (citations, redactions) or error", body: askBody, roles: EDIT, rateLimited: true, errors: [429, 503], example: { messages: [{ role: "user", content: "What's overdue?" }] } },
  { method: "post", path: "/assistant/answers/{id}/feedback", tag: "Assistant", summary: "Rate an answer (helpful / not helpful)", body: feedbackBody, roles: EDIT },
  { method: "post", path: "/assistant/actions/{id}/confirm", tag: "Assistant", summary: "Confirm a proposed change; it runs as the asker through the normal services. Confirming twice returns the same result", roles: EDIT, errors: [409, 412], idempotent: "Confirming an already-confirmed action returns the stored result" },
  { method: "post", path: "/assistant/actions/{id}/reject", tag: "Assistant", summary: "Reject a proposed change", roles: EDIT, errors: [409] },
  { method: "post", path: "/assistant/actions/{id}/undo", tag: "Assistant", summary: "Undo a confirmed change within AI_UNDO_MINUTES", roles: EDIT, errors: [409, 412] },
  { method: "get", path: "/assistant/actions", tag: "Assistant", summary: "The caller's pending and recent changes", roles: EDIT },
  { method: "get", path: "/assistant/tools", tag: "Assistant", summary: "Tools this deployment allows (see agent-tools.json for schemas)", roles: EDIT },
  { method: "post", path: "/projects/{projectId}/agent-runs", tag: "Agents", summary: "Start the triage agent for overdue work", roles: MANAGE, status: 201, errors: [409] },
  { method: "get", path: "/projects/{projectId}/agent-runs", tag: "Agents", summary: "Agent runs of a project", roles: MANAGE },
  { method: "get", path: "/agent-runs/{id}", tag: "Agents", summary: "A run with its steps and plan (state: queued, gathering, planning, awaiting_approval, executing, completed, escalated, cancelled, expired)", roles: MANAGE },
  { method: "post", path: "/agent-runs/{id}/approve", tag: "Agents", summary: "Approve some or all planned actions; they run as the approver", roles: MANAGE, errors: [409] },
  { method: "post", path: "/agent-runs/{id}/cancel", tag: "Agents", summary: "Cancel a run", roles: MANAGE, errors: [409] },
  // integrations
  { method: "get", path: "/me/integrations", tag: "Integrations", summary: "Calendar feed, API tokens and email preferences of the caller", roles: EDIT },
  { method: "patch", path: "/me/preferences", tag: "Integrations", summary: "Email notification preferences", body: preferencesBody, roles: ALL },
  { method: "post", path: "/me/calendar-feed", tag: "Integrations", summary: "Create (or rotate) a private ICS calendar feed URL", roles: EDIT, status: 201 },
  { method: "delete", path: "/me/calendar-feed", tag: "Integrations", summary: "Turn the calendar feed off", roles: EDIT, status: 204 },
  { method: "get", path: "/me/api-tokens", tag: "Integrations", summary: "Personal access tokens (for the MCP server)", roles: EDIT },
  { method: "post", path: "/me/api-tokens", tag: "Integrations", summary: "Create a scoped personal access token; the secret is shown once", body: createTokenBody(90), roles: EDIT, status: 201 },
  { method: "delete", path: "/me/api-tokens/{id}", tag: "Integrations", summary: "Revoke a token", roles: EDIT, status: 204 },
  { method: "get", path: "/calendar/{file}", tag: "Integrations", summary: "ICS feed for calendar apps; the file name carries the feed secret", public: true },
  { method: "post", path: "/mcp", tag: "MCP", summary: "Model Context Protocol endpoint (JSON-RPC over streamable HTTP) for external AI clients. Authenticated with a personal access token whose scopes limit the tools; write tools create proposals only", public: true, rateLimited: true, errors: [401, 403, 503], notes: "Send `Authorization: Bearer wsp_...` (a personal access token, not a session token)." },
  { method: "post", path: "/webhooks/email", tag: "Webhooks", summary: "Email delivery webhook (Resend/Svix format). Signature checked (HMAC-SHA256, whsec_ secret, 5 min tolerance); duplicate deliveries are ignored by message id", public: true, errors: [401, 503], idempotent: "Deduplicated on the webhook message id" },
];

const errorSchema = {
  type: "object",
  required: ["error"],
  properties: {
    error: {
      type: "object",
      required: ["code", "message", "requestId"],
      properties: {
        code: { type: "string", enum: ["VALIDATION", "UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "CONFLICT", "PRECONDITION_FAILED", "RATE_LIMITED", "UNAVAILABLE", "INTERNAL"] },
        message: { type: "string" },
        details: { type: "object", additionalProperties: { type: "string" }, description: "Field errors for VALIDATION" },
        requestId: { type: "string", description: "Same as the X-Request-Id response header; quote it when reporting a problem" },
      },
    },
  },
  example: { error: { code: "VALIDATION", message: "Some fields are invalid.", details: { title: "Too small: expected string to have >=1 characters" }, requestId: "4f1c…" } },
};

const ERROR_TEXT: Record<number, string> = {
  400: "VALIDATION: the body or query failed validation; `details` names each field",
  401: "UNAUTHENTICATED: missing, expired or revoked token",
  403: "FORBIDDEN: the role may not do this (auditors are read-only)",
  404: "NOT_FOUND: does not exist, or belongs to another organization",
  409: "CONFLICT: stale `version`, duplicate, or the item is in another state",
  412: "PRECONDITION_FAILED: e.g. checksum mismatch, undo window passed",
  429: "RATE_LIMITED: see the Retry-After header",
  503: "UNAVAILABLE: an optional dependency (AI, analytics, storage, Redis) is off or down; core features keep working",
};

function jsonSchema(schema: z.ZodType, io: "input" | "output" = "input") {
  const json = z.toJSONSchema(schema, { io, unrepresentable: "any" }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

function queryParams(query: z.ZodObject) {
  const json = jsonSchema(query) as { properties?: Record<string, unknown>; required?: string[] };
  return Object.entries(json.properties ?? {}).map(([name, schema]) => ({ name, in: "query", required: (json.required ?? []).includes(name) && !(schema as { default?: unknown }).default, schema }));
}

export function buildOpenApi(serverUrl = "http://localhost:4000") {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of routes) {
    try {
      addRoute(paths, r);
    } catch (err) {
      throw new Error(`OpenAPI: ${r.method} ${r.path}: ${(err as Error).message}`);
    }
  }
  return document(paths, serverUrl);
}

function addRoute(paths: Record<string, Record<string, unknown>>, r: Route) {
  {
    const params = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } }));
    const status = r.status ?? (r.method === "post" ? 200 : 200);
    const responses: Record<string, unknown> = {};
    if (status === 204) responses["204"] = { description: "Done, no content" };
    else if (r.path.endsWith("/assistant/answers")) {
      responses["200"] = { description: "NDJSON stream, one event per line", content: { "application/x-ndjson": { schema: jsonSchema(streamEvent, "output") } } };
    } else if (r.path === "/events") {
      responses["200"] = { description: "text/event-stream", content: { "text/event-stream": { schema: { type: "string" } } } };
    } else {
      const data = r.paged
        ? { type: "object", properties: { data: { type: "array", items: { type: "object" } }, meta: { $ref: "#/components/schemas/PageMeta" } } }
        : { type: "object", properties: { data: { type: "object" } } };
      responses[String(status)] = { description: "Success", content: { "application/json": { schema: data } } };
    }
    const errorCodes = new Set<number>([...(r.body || r.query ? [400] : []), ...(r.public ? [] : [401, 403, 404]), ...(r.errors ?? []), ...(r.rateLimited ? [429] : [])]);
    for (const code of [...errorCodes].sort()) responses[String(code)] = { description: ERROR_TEXT[code], content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } }, ...(code === 429 ? { headers: { "Retry-After": { schema: { type: "integer" }, description: "Seconds to wait" } } } : {}) };

    const description = [
      r.public ? "No authentication." : `Roles: ${r.roles ?? ALL}.`,
      r.paged ? "Paginated with `page` and `pageSize`; the response carries `meta.total` and `meta.totalPages`." : "",
      r.rateLimited ? "Rate limited per user (minute and day windows); 429 with Retry-After when exceeded." : "",
      r.idempotent ? `Idempotency: ${r.idempotent}.` : "",
      r.notes ?? "",
    ].filter(Boolean).join("\n\n");

    paths[r.path] ??= {};
    paths[r.path][r.method] = {
      tags: [r.tag],
      summary: r.summary,
      description,
      operationId: `${r.method}${r.path.replace(/\{(\w+)\}/g, "By_$1").replace(/[^a-zA-Z0-9]+(.)/g, (_, c: string) => c.toUpperCase())}`,
      ...(r.public ? { security: [] } : {}),
      parameters: [...params, ...(r.query ? queryParams(r.query) : [])],
      ...(r.body ? { requestBody: { required: true, content: { "application/json": { schema: jsonSchema(r.body), ...(r.example ? { example: r.example } : {}) } } } } : {}),
      responses,
    };
  }
}

function document(paths: Record<string, Record<string, unknown>>, serverUrl: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "WorkSphere API",
      version: "1.0.0",
      description: [
        "The business API of WorkSphere: organizations, projects, tasks, collaboration, workflow rules, notifications, audit, analytics (proxied to the FastAPI service) and the WorkSphere Assistant.",
        "**Versioning:** every route lives under `/api/v1`; breaking changes get a new prefix.",
        "**Authentication:** `Authorization: Bearer <access token>` from `POST /auth/login` (HS256 JWT, 15 minutes, checked against the session on every request). MCP clients use personal access tokens with scopes.",
        "**Tenancy:** every resource belongs to one organization; another organization's resource answers 404, never 403.",
        "**Errors:** always `{ error: { code, message, details?, requestId } }`. Every response carries `X-Request-Id` (send your own to correlate).",
        "**Pagination:** `page` (from 1) and `pageSize`; responses carry `meta: { page, pageSize, total, totalPages }`.",
        "**Concurrency:** tasks carry a `version`; send it back on update, a stale one gets 409.",
        "**Rate limits:** sign-in, refresh, the assistant, briefings and MCP are limited per user; 429 responses carry `Retry-After`.",
        "**Webhooks:** `POST /webhooks/email` verifies the provider's HMAC signature and deduplicates by message id.",
        "**Agent tools:** machine-readable schemas in `docs/api/agent-tools.json`; write tools only ever create proposals that a person confirms.",
      ].join("\n\n"),
    },
    servers: [{ url: `${serverUrl.replace(/\/+$/, "")}/api/v1` }],
    security: [{ bearerAuth: [] }],
    tags: [...new Set(routes.map((r) => r.tag))].map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
      schemas: {
        Error: errorSchema,
        PageMeta: { type: "object", properties: { page: { type: "integer" }, pageSize: { type: "integer" }, total: { type: "integer" }, totalPages: { type: "integer" } } },
      },
    },
  };
}

export const OPENAPI_ROUTE_COUNT = routes.length;

/** Swagger UI page; assets come from a pinned CDN build. */
export const SWAGGER_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>WorkSphere API</title>
<link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5.17.14/swagger-ui.css"></head>
<body><div id="ui"></div>
<script src="https://unpkg.com/swagger-ui-dist@5.17.14/swagger-ui-bundle.js" crossorigin></script>
<script>window.ui = SwaggerUIBundle({ url: "/api/v1/openapi.json", dom_id: "#ui" });</script>
</body></html>`;
