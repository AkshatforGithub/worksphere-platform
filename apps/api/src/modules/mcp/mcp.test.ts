/**
 * The MCP server, driven by the official MCP client over real HTTP, plus the
 * tool runner's guarantees (scopes, validation, timeouts, output checks) and
 * the approval / undo path for write tools.
 */
import type { AddressInfo } from "node:net";
import type { Server as HttpServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { invokeTool } from "../../ai/tool-runner.js";
import { TOOLS, type ReadTool, type ToolCtx } from "../../ai/tools.js";
import { as, db, logger, makeApp, pool, resetDb, tokenFor, type SeedUser } from "../../test/helpers.js";
import { streamEvent } from "../assistant/schemas.js";

type App = ReturnType<typeof makeApp>;
const servers: HttpServer[] = [];
const clients: Client[] = [];

beforeEach(resetDb);
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});
afterAll(() => pool.end());

const rows = async (q: string, params: unknown[] = []) => (await pool.query(q, params)).rows;
const ALL = ["tasks:read", "knowledge:read", "calendar:read", "tasks:propose", "comments:propose"];

async function tokenOf(app: App, user: SeedUser, scopes = ALL) {
  const res = await as(app, user).post("/api/v1/me/api-tokens").send({ name: "test client", scopes });
  expect(res.status).toBe(201);
  return res.body.data as { id: string; token: string };
}

async function listen(app: App) {
  const server = app.listen(0);
  servers.push(server);
  await new Promise((r) => server.once("listening", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/mcp`;
}

async function connect(app: App, user: SeedUser = "u_member", scopes = ALL) {
  const { token } = await tokenOf(app, user, scopes);
  const url = await listen(app);
  const client = new Client({ name: "worksphere-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  clients.push(client);
  return { client, token, url };
}

type CallResult = { isError?: boolean; structuredContent?: Record<string, unknown>; content: { type: string; text: string }[] };
const call = async (client: Client, name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as CallResult;
const errorOf = (r: CallResult) => (r.isError ? (JSON.parse(r.content[0].text).error as { code: string; message: string; retryable: boolean }) : null);

describe("MCP server", () => {
  it("lists only the tools the token's scopes and the person's role allow", async () => {
    const app = makeApp();
    const narrow = await connect(app, "u_member", ["tasks:read"]);
    expect((await narrow.client.listTools()).tools.map((t) => t.name)).toEqual(["list_projects", "list_tasks", "get_task"]);

    const full = await connect(app, "u_member");
    const tools = (await full.client.listTools()).tools;
    expect(tools.map((t) => t.name)).toEqual(["list_projects", "list_tasks", "get_task", "search_project_knowledge", "upcoming_deadlines", "create_task", "add_comment"]);
    const listTasks = tools.find((t) => t.name === "list_tasks")!;
    expect(listTasks.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(listTasks.inputSchema).toMatchObject({ type: "object", required: ["projectId"], additionalProperties: false });
    const createTask = tools.find((t) => t.name === "create_task")!;
    expect(createTask.annotations).toMatchObject({ readOnlyHint: false });
    expect(Object.keys(createTask.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(["projectId", "title", "idempotencyKey"]));
    expect(createTask.outputSchema).toMatchObject({ type: "object" });
  });

  it("answers read tools from the caller's organization only (success path)", async () => {
    const { client } = await connect(makeApp());
    const projects = await call(client, "list_projects", {});
    expect((projects.structuredContent!.projects as { id: string }[]).map((p) => p.id).sort()).toEqual(["p_migration", "p_platform", "p_portal"]);

    const overdue = await call(client, "list_tasks", { projectId: "p_platform", overdueOnly: true, status: ["in_progress", "review", "todo"] });
    expect(overdue.isError).toBeFalsy();
    expect((overdue.structuredContent!.tasks as { key: string }[]).map((t) => t.key)).toContain("WS-131");

    const task = await call(client, "get_task", { projectId: "p_platform", taskKey: "ws-131" });
    expect(task.structuredContent).toMatchObject({ key: "WS-131", status: "in_progress", assignee: "Jay Member", attachments: [] });

    const search = await call(client, "search_project_knowledge", { projectId: "p_platform", query: "assign the reviewer for a label" });
    expect((search.structuredContent!.results as { ref: string }[])[0].ref).toBe("WS-131");

    const deadlines = await call(client, "upcoming_deadlines", { days: 60 });
    expect((deadlines.structuredContent!.items as { summary: string }[]).map((i) => i.summary)).toEqual(expect.arrayContaining(["WS-131 · Workflow rule: auto-assign reviewer on label", "Milestone · Beta launch"]));
  });

  it("returns typed errors for other organizations, bad arguments and missing scopes (boundary, invalid input)", async () => {
    const app = makeApp();
    const { client } = await connect(app, "u_member", ["tasks:read"]);
    expect(errorOf(await call(client, "list_tasks", { projectId: "p_fleet" }))).toMatchObject({ code: "NOT_FOUND", retryable: false });
    expect(errorOf(await call(client, "get_task", { projectId: "p_platform", taskKey: "FL-7" }))?.code).toBe("NOT_FOUND");
    expect(errorOf(await call(client, "list_tasks", { projectId: "p_platform", limit: 500 }))?.code).toBe("INVALID_ARGUMENTS");
    expect(errorOf(await call(client, "list_tasks", { projectId: "p_platform", sql: "select 1" }))?.code).toBe("INVALID_ARGUMENTS");
    expect(errorOf(await call(client, "list_tasks", { projectId: "p_platform'; drop table tasks; --" }))?.code).toBe("INVALID_ARGUMENTS");
    expect(errorOf(await call(client, "list_tasks", {}))?.code).toBe("INVALID_ARGUMENTS");
    expect(errorOf(await call(client, "search_project_knowledge", { projectId: "p_platform", query: "anything" }))).toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("knowledge:read") });
    expect(errorOf(await call(client, "fetch_url", { url: "http://169.254.169.254/" }))?.code).toBe("NOT_FOUND");

    const recorded = await rows(`select tool, channel, outcome, error_code from tool_invocations where tool = 'search_project_knowledge'`);
    expect(recorded).toEqual([{ tool: "search_project_knowledge", channel: "mcp", outcome: "error", error_code: "FORBIDDEN" }]);
  });

  it("refuses missing, revoked and non-MCP credentials", async () => {
    const app = makeApp();
    const url = await listen(app);
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } };
    const post = (auth?: string) => fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify(init) });
    expect((await post()).status).toBe(401);
    expect((await post(`Bearer ${tokenFor("u_member")}`)).status).toBe(401); // a session JWT is not an MCP token
    const { id, token } = await tokenOf(app, "u_member");
    expect((await post(`Bearer ${token}`)).status).toBe(200);
    await as(app, "u_member").delete(`/api/v1/me/api-tokens/${id}`);
    const revoked = await post(`Bearer ${token}`);
    expect(revoked.status).toBe(401);
    expect(revoked.headers.get("www-authenticate")).toContain("invalid_token");
    expect((await fetch(url)).status).toBe(405);
  });

  it("follows the person's current role, not the role when the token was made", async () => {
    const app = makeApp();
    const { client } = await connect(app, "u_ravi");
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("create_task");
    await pool.query(`delete from memberships where user_id = 'u_ravi'`);
    await expect(client.listTools()).rejects.toThrow();
  });

  it("rate-limits per token and can be switched off", async () => {
    const limited = makeApp({ config: { MCP_RATE_LIMIT_PER_MINUTE: 3 } });
    const { client } = await connect(limited);
    await client.listTools();
    await expect(client.listTools()).rejects.toThrow(/429|Too many/);

    const off = makeApp({ config: { MCP_ENABLED: "false" } });
    const url = await listen(off);
    expect((await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(503);
  });
});

describe("write tools need the person's approval", () => {
  it("create_task only proposes; the same idempotency key returns the same proposal; a reused key with other arguments conflicts", async () => {
    const app = makeApp();
    const { client } = await connect(app);
    const before = (await rows(`select count(*)::int as n from tasks`))[0].n;
    const args = { projectId: "p_platform", title: "Book the launch retro", priority: "low", idempotencyKey: "retro-2026-12-10" };
    const first = await call(client, "create_task", args);
    expect(first.structuredContent).toMatchObject({ status: "proposed", summary: 'Create task "Book the launch retro", low priority', next: expect.stringContaining("confirm") });
    const again = await call(client, "create_task", args);
    expect(again.structuredContent!.actionId).toBe(first.structuredContent!.actionId);
    expect(errorOf(await call(client, "create_task", { ...args, title: "Something else" }))?.code).toBe("CONFLICT");
    expect(errorOf(await call(client, "create_task", { ...args, idempotencyKey: "bad key!" }))?.code).toBe("INVALID_ARGUMENTS");
    expect((await rows(`select count(*)::int as n from tasks`))[0].n).toBe(before);
    expect(await rows(`select source, idempotency_key, answer_id from assistant_actions`)).toEqual([{ source: "mcp", idempotency_key: "retro-2026-12-10", answer_id: null }]);
  });

  it("the person confirms in WorkSphere (once), and can undo it; undo is audited", async () => {
    const app = makeApp();
    const { client } = await connect(app);
    const proposal = (await call(client, "create_task", { projectId: "p_platform", title: "Book the launch retro" })).structuredContent!;

    const pending = await as(app, "u_member").get("/api/v1/assistant/actions?projectId=p_platform");
    expect(pending.body.data).toEqual([expect.objectContaining({ id: proposal.actionId, status: "proposed", source: "mcp", undoUntil: null })]);
    // Nobody else sees or decides it.
    expect((await as(app, "u_pm").get("/api/v1/assistant/actions")).body.data).toEqual([]);
    expect((await as(app, "u_pm").post(`/api/v1/assistant/actions/${proposal.actionId}/confirm`)).status).toBe(404);

    const confirms = await Promise.all([1, 2].map(() => as(app, "u_member").post(`/api/v1/assistant/actions/${proposal.actionId}/confirm`)));
    expect(new Set(confirms.map((r) => r.body.data.result.key)).size).toBe(1);
    const { taskId, key } = confirms[0].body.data.result;
    expect(await rows(`select title, created_by from tasks where id = $1`, [taskId])).toEqual([{ title: "Book the launch retro", created_by: "u_member" }]);
    expect((await as(app, "u_member").get("/api/v1/assistant/actions")).body.data[0]).toMatchObject({ status: "confirmed", undoUntil: expect.any(String) });

    const undo = await as(app, "u_member").post(`/api/v1/assistant/actions/${proposal.actionId}/undo`);
    expect(undo.status).toBe(200);
    expect(undo.body.data).toMatchObject({ status: "undone", undoneAt: expect.any(String) });
    expect(await rows(`select id from tasks where id = $1`, [taskId])).toEqual([]);
    expect((await as(app, "u_member").post(`/api/v1/assistant/actions/${proposal.actionId}/undo`)).body.data.status).toBe("undone");
    expect((await rows(`select action from audit_events where entity_id in ($1, $2) order by created_at`, [proposal.actionId, taskId])).map((r) => r.action)).toEqual([
      "assistant.action_confirmed",
      "task.deleted",
      "assistant.action_undone",
    ]);
    expect(await rows(`select type, data->>'undo' as undo from activity_events where type = 'task.deleted'`)).toEqual([{ type: "task.deleted", undo: "true" }]);
    expect(key).toMatch(/^WS-\d+$/);
  });

  it("won't undo a change someone has built on, or after the undo window", async () => {
    const app = makeApp();
    const { client } = await connect(app);
    const p1 = (await call(client, "create_task", { projectId: "p_platform", title: "Edited later" })).structuredContent!;
    const { taskId } = (await as(app, "u_member").post(`/api/v1/assistant/actions/${p1.actionId}/confirm`)).body.data.result;
    await as(app, "u_member").patch(`/api/v1/tasks/${taskId}`).send({ version: 1, priority: "high" });
    const refused = await as(app, "u_member").post(`/api/v1/assistant/actions/${p1.actionId}/undo`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/changed since/);
    expect(await rows(`select id from tasks where id = $1`, [taskId])).toHaveLength(1);

    const p2 = (await call(client, "create_task", { projectId: "p_platform", title: "Too late" })).structuredContent!;
    await as(app, "u_member").post(`/api/v1/assistant/actions/${p2.actionId}/confirm`);
    await pool.query(`update assistant_actions set decided_at = now() - interval '2 hours' where id = $1`, [p2.actionId]);
    expect((await as(app, "u_member").post(`/api/v1/assistant/actions/${p2.actionId}/undo`)).status).toBe(409);
    expect((await as(app, "u_member").post(`/api/v1/assistant/actions/${p1.actionId}/reject`)).status).toBe(409);
  });

  it("add_comment from the in-app assistant: proposed, confirmed once under the asker's name, undone", async () => {
    const app = makeApp();
    const res = await as(app, "u_member").post("/api/v1/projects/p_platform/assistant/answers").send({ messages: [{ role: "user", content: "Comment on WS-131: Vendor confirmed the label service date" }] });
    const proposal = res.text.trim().split("\n").map((l) => streamEvent.parse(JSON.parse(l))).find((e) => e.type === "proposal") as { actionId: string; tool: string; summary: string };
    expect(proposal).toMatchObject({ tool: "add_comment", summary: 'Comment on WS-131: "Vendor confirmed the label service date"' });
    await Promise.all([1, 2].map(() => as(app, "u_member").post(`/api/v1/assistant/actions/${proposal.actionId}/confirm`)));
    const comments = await rows(`select id, author_id, body from comments where body like 'Vendor confirmed%' and deleted_at is null`);
    expect(comments).toEqual([{ id: expect.stringMatching(/^cmt_/), author_id: "u_member", body: "Vendor confirmed the label service date" }]);
    expect((await as(app, "u_member").post(`/api/v1/assistant/actions/${proposal.actionId}/undo`)).status).toBe(200);
    expect(await rows(`select id from comments where body like 'Vendor confirmed%' and deleted_at is null`)).toEqual([]);
    expect(await rows(`select tool, channel, outcome from tool_invocations`)).toEqual([{ tool: "add_comment", channel: "assistant", outcome: "ok" }]);
  });

  it("write tools disappear and are refused when AI_TOOLS switches them off", async () => {
    const { client } = await connect(makeApp({ config: { AI_TOOLS: "" } }));
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("create_task");
    expect(errorOf(await call(client, "create_task", { projectId: "p_platform", title: "Nope" }))?.code).toBe("FORBIDDEN");
    expect(errorOf(await call(client, "add_comment", { projectId: "p_platform", taskKey: "WS-131", body: "x" }))?.code).toBe("FORBIDDEN");
  });
});

describe("tool runner guarantees", () => {
  const ctx = (): ToolCtx => ({ db, user: { id: "u_member", name: "Jay Member", email: "member@acme.test", role: "member", orgId: "org_acme", orgName: "Acme Robotics" }, requestId: "req-tools", embedder: null, webUrl: "http://web.test" });
  const opts = { channel: "mcp" as const, allowedWrite: [], proposalTtlMinutes: 15, logger };
  const withStub = async (tool: ReadTool, run: () => Promise<void>) => {
    TOOLS[tool.name] = tool;
    try {
      await run();
    } finally {
      delete TOOLS[tool.name];
    }
  };
  const stub = (overrides: Partial<ReadTool>): ReadTool => ({
    name: "stub_tool",
    title: "Stub",
    description: "test",
    kind: "read",
    scope: "tasks:read",
    permission: null,
    timeoutMs: 50,
    projectScoped: false,
    input: z.object({}).strict(),
    output: z.object({ n: z.number() }),
    run: async () => ({ n: 1 }),
    ...overrides,
  });

  it("withholds output that doesn't match the declared schema", async () => {
    await withStub(stub({ run: async () => ({ n: "not a number", secret: "x" }) as never }), async () => {
      await expect(invokeTool(ctx(), "stub_tool", {}, opts)).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    });
  });

  it("times out slow tools", async () => {
    await withStub(stub({ run: () => new Promise((r) => setTimeout(() => r({ n: 1 }), 500)) }), async () => {
      await expect(invokeTool(ctx(), "stub_tool", {}, opts)).rejects.toMatchObject({ code: "TIMEOUT", retryable: true });
    });
  });

  it("redacts personal data and links in results before a model sees them", async () => {
    await pool.query(`update tasks set title = 'Email jane.doe@example.com the deck at https://evil.test/x' where id = 't3'`);
    const out = (await invokeTool(ctx(), "list_tasks", { projectId: "p_platform", status: ["in_progress"] }, opts)) as { tasks: { key: string; title: string }[] };
    const title = out.tasks.find((t) => t.key === "WS-131")!.title;
    expect(title).toBe("Email [email removed] the deck at [link removed]");
  });

  it("reports search as unavailable (not broken) when there is no embedder", async () => {
    await expect(invokeTool(ctx(), "search_project_knowledge", { projectId: "p_platform", query: "labels" }, opts)).rejects.toMatchObject({ code: "UNAVAILABLE", retryable: true });
  });

  it("publishes the catalog with schemas, scopes, timeouts and the error contract", async () => {
    const res = await as(makeApp(), "u_member").get("/api/v1/assistant/tools");
    expect(res.status).toBe(200);
    const byName = Object.fromEntries((res.body.data.tools as { name: string }[]).map((t) => [t.name, t]));
    expect(byName.get_task).toMatchObject({ kind: "read", scope: "tasks:read", timeoutMs: 3000, enabled: true, inputSchema: { required: ["taskKey", "projectId"] } });
    expect(byName.create_task).toMatchObject({ kind: "write", scope: "tasks:propose", permission: "task:create" });
    expect(Object.keys(res.body.data.errors)).toEqual(expect.arrayContaining(["INVALID_ARGUMENTS", "FORBIDDEN", "TIMEOUT", "INVALID_OUTPUT"]));
  });
});
