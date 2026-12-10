/**
 * Runs a registry tool for a caller, the same way for every channel (the
 * in-app assistant and MCP clients):
 *
 *   tool known -> write tools switched on (AI_TOOLS) -> token scope -> role
 *   permission -> arguments valid -> project in the caller's organization ->
 *   run under a timeout -> output valid and redacted -> recorded.
 *
 * Read tools return data. Write tools return a proposal; nothing changes until
 * the person confirms it in WorkSphere.
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { assistantActions, toolInvocations } from "../db/schema.js";
import { isUniqueViolation } from "../lib/db-errors.js";
import { AppError } from "../lib/errors.js";
import { newId } from "../lib/ids.js";
import type { Logger } from "../lib/logger.js";
import { can } from "../lib/permissions.js";
import { getProject } from "../modules/projects/service.js";
import { redactText } from "./safety.js";
import { isToolName, projectIdArg, proposalOutput, TOOLS, ToolError, type ToolCtx, type ToolDefinition, type ToolName, type ToolScope, type WriteTool } from "./tools.js";

export type Channel = "assistant" | "mcp";
export const OUTPUT_MAX_BYTES = 32_000;

export type InvokeOptions = {
  channel: Channel;
  /** Token scopes (MCP). Undefined: the channel isn't scoped (the in-app assistant). */
  scopes?: ReadonlySet<ToolScope>;
  /** Write tools this deployment allows (AI_TOOLS). */
  allowedWrite: readonly ToolName[];
  /** The open project, for channels where the caller doesn't pass one (the in-app assistant). */
  projectId?: string;
  proposalTtlMinutes: number;
  idempotencyKey?: string;
  answerId?: string | null;
  logger: Logger;
};

/** AppErrors from services become tool errors with the same meaning. */
export function toToolError(err: unknown): ToolError {
  if (err instanceof ToolError) return err;
  if (err instanceof z.ZodError) {
    const details: Record<string, string> = {};
    for (const issue of err.issues) details[issue.path.join(".") || "arguments"] ??= issue.message;
    return new ToolError("INVALID_ARGUMENTS", "The arguments don't match the tool's input schema.", details);
  }
  if (err instanceof AppError) {
    const map: Partial<Record<AppError["code"], ToolError["code"]>> = {
      VALIDATION: "INVALID_ARGUMENTS",
      NOT_FOUND: "NOT_FOUND",
      FORBIDDEN: "FORBIDDEN",
      CONFLICT: "CONFLICT",
      PRECONDITION_FAILED: "CONFLICT",
      RATE_LIMITED: "RATE_LIMITED",
      UNAVAILABLE: "UNAVAILABLE",
    };
    return new ToolError(map[err.code] ?? "INTERNAL", map[err.code] ? err.message : "The tool failed unexpectedly.", err.details);
  }
  return new ToolError("INTERNAL", "The tool failed unexpectedly.");
}

/** Redacts every string in a tool result (emails, secrets, links), like assistant output. */
export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redactText(value).text as T;
  if (Array.isArray(value)) return value.map(redactDeep) as T;
  if (value && typeof value === "object" && !(value instanceof Date)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v)])) as T;
  return value;
}

export async function withTimeout<T>(ms: number, work: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work(), new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new ToolError("TIMEOUT", `The tool took longer than ${ms} ms.`)), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

export async function recordInvocation(db: Db, ctx: ToolCtx, row: { tool: string; kind: "read" | "write"; channel: Channel; outcome: "ok" | "error"; errorCode?: string; ms: number }) {
  await db
    .insert(toolInvocations)
    .values({ id: newId("tcl"), orgId: ctx.user.orgId, userId: ctx.user.id, tool: row.tool.slice(0, 64), kind: row.kind, channel: row.channel, outcome: row.outcome, errorCode: row.errorCode ?? null, durationMs: row.ms, requestId: ctx.requestId })
    .catch(() => undefined);
}

export function checkAccess(ctx: ToolCtx, name: string, opts: Pick<InvokeOptions, "scopes" | "allowedWrite">): ToolDefinition {
  if (!isToolName(name)) throw new ToolError("NOT_FOUND", `There is no tool named ${name.slice(0, 64)}.`);
  const tool = TOOLS[name];
  if (tool.kind === "write" && !opts.allowedWrite.includes(name)) throw new ToolError("FORBIDDEN", `${name} is switched off on this server.`);
  if (opts.scopes && !opts.scopes.has(tool.scope)) throw new ToolError("FORBIDDEN", `This token doesn't have the ${tool.scope} scope.`);
  if (tool.permission && !can(ctx.user.role, tool.permission)) throw new ToolError("FORBIDDEN", "Your role doesn't allow this.");
  return tool;
}

export async function invokeTool(ctx: ToolCtx, name: string, rawArgs: unknown, opts: InvokeOptions): Promise<unknown> {
  const started = Date.now();
  let kind: "read" | "write" = "read";
  try {
    const tool = checkAccess(ctx, name, opts);
    kind = tool.kind;
    const raw = (rawArgs ?? {}) as Record<string, unknown>;
    if (typeof raw !== "object" || Array.isArray(raw)) throw new ToolError("INVALID_ARGUMENTS", "Arguments must be an object.");
    let projectId: string | null = null;
    let rest = raw;
    if (tool.projectScoped) {
      if (opts.projectId) projectId = opts.projectId;
      else {
        const { projectId: given, ...others } = raw;
        projectId = projectIdArg.parse(given);
        rest = others;
      }
    }
    const args = tool.input.parse(rest);
    const output = await withTimeout(tool.timeoutMs, async () => {
      // Another organization's project is "not found", exactly as in the REST API.
      if (projectId) await getProject(ctx, projectId);
      if (tool.kind === "read") return tool.run(ctx, args, projectId);
      const prepared = await tool.prepare(ctx, args, projectId!);
      return createProposal(ctx, tool, { projectId: projectId!, ...prepared, source: opts.channel === "mcp" ? "mcp" : "assistant", answerId: opts.answerId ?? null, idempotencyKey: opts.idempotencyKey, ttlMinutes: opts.proposalTtlMinutes });
    });
    // The model only ever gets output that matches the declared schema, with personal data and links removed.
    const checked = (tool.kind === "read" ? tool.output : proposalOutput).safeParse(output);
    if (!checked.success) {
      opts.logger.error({ requestId: ctx.requestId, tool: name, issues: checked.error.issues.slice(0, 3).map((i) => i.path.join(".")) }, "tool output failed validation");
      throw new ToolError("INVALID_OUTPUT", "The tool's result failed validation and was withheld.");
    }
    const safe = redactDeep(checked.data);
    if (Buffer.byteLength(JSON.stringify(safe)) > OUTPUT_MAX_BYTES) throw new ToolError("INVALID_OUTPUT", "The result is too large; narrow the request.");
    await recordInvocation(ctx.db, ctx, { tool: name, kind, channel: opts.channel, outcome: "ok", ms: Date.now() - started });
    return safe;
  } catch (err) {
    const toolErr = toToolError(err);
    if (toolErr.code === "INTERNAL") opts.logger.error({ requestId: ctx.requestId, tool: name, err: String(err) }, "tool failed");
    await recordInvocation(ctx.db, ctx, { tool: name, kind, channel: opts.channel, outcome: "error", errorCode: toolErr.code, ms: Date.now() - started });
    throw toolErr;
  }
}

type ProposalInput = { projectId: string; args: Record<string, unknown>; summary: string; source: "assistant" | "mcp"; answerId: string | null; idempotencyKey?: string; ttlMinutes: number };

export const proposalView = (row: typeof assistantActions.$inferSelect) => ({
  actionId: row.id,
  status: row.status as z.infer<typeof proposalOutput>["status"],
  summary: row.summary,
  expiresAt: row.expiresAt.toISOString(),
  next:
    row.status === "proposed"
      ? "Waiting for the user to confirm or dismiss it in WorkSphere (project board, Pending changes). Nothing has changed yet."
      : `This proposal is ${row.status}.`,
});

/**
 * Stores a proposal for the caller. With an idempotency key, calling again
 * returns the same proposal; the same key with different arguments is a conflict.
 */
export async function createProposal(ctx: ToolCtx, tool: WriteTool, p: ProposalInput) {
  const existing = async () => {
    if (!p.idempotencyKey) return null;
    const [row] = await ctx.db
      .select()
      .from(assistantActions)
      .where(and(eq(assistantActions.orgId, ctx.user.orgId), eq(assistantActions.proposedFor, ctx.user.id), eq(assistantActions.idempotencyKey, p.idempotencyKey)))
      .limit(1);
    if (!row) return null;
    if (row.tool !== tool.name || row.projectId !== p.projectId || JSON.stringify(row.args) !== JSON.stringify(p.args)) {
      throw new ToolError("CONFLICT", "This idempotency key was already used for a different request.");
    }
    return proposalView(row);
  };
  const found = await existing();
  if (found) return found;
  try {
    const [row] = await ctx.db
      .insert(assistantActions)
      .values({
        id: newId("act"),
        orgId: ctx.user.orgId,
        projectId: p.projectId,
        answerId: p.answerId,
        source: p.source,
        idempotencyKey: p.idempotencyKey ?? null,
        proposedFor: ctx.user.id,
        tool: tool.name,
        args: p.args,
        summary: p.summary,
        status: "proposed",
        expiresAt: new Date(Date.now() + p.ttlMinutes * 60_000),
      })
      .returning();
    return proposalView(row);
  } catch (err) {
    // Two identical calls racing: the loser returns the winner's proposal.
    if (isUniqueViolation(err)) {
      const again = await existing();
      if (again) return again;
    }
    throw err;
  }
}
