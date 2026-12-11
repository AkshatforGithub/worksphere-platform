"use server";
/**
 * Server actions. Each one validates its input for fast feedback, then calls the
 * API as the signed-in user. The API is the authority: it re-checks the session,
 * the role, the organization and the input, and its answer is what counts.
 */
import { redirect } from "next/navigation";
import { z } from "zod";
import { canAccess, homeFor, safeNextPath } from "@/lib/auth/access";
import { fail, ok, validationFailure, type ActionErrorCode, type ActionResult } from "@/lib/action-result";
import { createProjectSchema, inviteMemberSchema, loginSchema, toRuleBody, workflowRuleSchema } from "@/lib/schemas";
import { api, apiAsUser, ApiError, clientInfo } from "@/server/api/client";
import { endSession, getSessionUser, startSession } from "@/server/auth/session";
import type { TokenPair } from "@/server/auth/tokens";
import type { Briefing } from "@/features/analytics/types";
import type { AgentRun } from "@/features/agents/types";
import type { NotificationItem } from "@/features/notifications/types";
import type { Attachment, SignedUpload } from "@/features/attachments/types";
import type { NewApiToken, PendingAction } from "@/features/integrations/types";
import type { WorkflowRule, WorkflowRun } from "@/features/workflows/types";

const CODES: readonly ActionErrorCode[] = ["VALIDATION", "UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "CONFLICT"];

/** Turns an API error into a form result; anything unexpected becomes a generic message. */
function fromApiError(err: unknown): ActionResult<never> {
  if (!(err instanceof ApiError)) throw err;
  // Temporary conditions keep the API's own wording ("try again in a moment").
  if (err.code === "UNAVAILABLE" || err.code === "RATE_LIMITED") return fail("INTERNAL", err.message);
  // "Not yet" answers (e.g. the file hasn't finished uploading) are worth showing as they are.
  if (err.code === "PRECONDITION_FAILED") return fail("CONFLICT", err.message);
  const code = CODES.includes(err.code as ActionErrorCode) ? (err.code as ActionErrorCode) : "INTERNAL";
  const message = code === "INTERNAL" ? "Something went wrong. Try again." : err.message;
  return fail(code, message, err.details);
}

/** Signs in with email and password; the API sets the rules (hashing, rate limits, sessions). */
export async function signInAction(input: unknown, next?: string | null): Promise<ActionResult<{ redirectTo: string }>> {
  const parsed = loginSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  try {
    const { data } = await api<{ data: TokenPair }>("/auth/login", {
      method: "POST",
      body: { email: parsed.data.email.toLowerCase(), password: parsed.data.password },
      client: await clientInfo(),
    });
    await startSession(data);
    const target = safeNextPath(next);
    // Only honour `next` when this role may actually open it; otherwise go home.
    return ok({ redirectTo: target && canAccess(data.user.role, target) ? target : homeFor(data.user.role) });
  } catch (err) {
    return fromApiError(err);
  }
}

export async function signOutAction(): Promise<void> {
  await endSession();
  redirect("/login");
}

async function signedIn(): Promise<ActionResult<never> | null> {
  const user = await getSessionUser();
  return !user || !user.orgId ? fail("UNAUTHENTICATED", "Your session has expired. Sign in again.") : null;
}

export async function createProjectAction(input: unknown): Promise<ActionResult<{ id: string }>> {
  const parsed = createProjectSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  const { name, key, description, dueDate } = parsed.data;
  try {
    const { data } = await apiAsUser<{ data: { id: string } }>("/projects", { method: "POST", body: { name, key, description, dueDate } });
    return ok({ id: data.id });
  } catch (err) {
    return fromApiError(err);
  }
}

export async function inviteMemberAction(input: unknown): Promise<ActionResult<{ email: string }>> {
  const parsed = inviteMemberSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  try {
    // The invitation is recorded; the worker emails it (Assessment 08).
    await apiAsUser("/invitations", { method: "POST", body: parsed.data });
    return ok({ email: parsed.data.email });
  } catch (err) {
    return fromApiError(err);
  }
}

const feedbackSchema = z.object({
  answerId: z.string().min(1).max(64),
  rating: z.enum(["up", "down"]),
  correction: z.string().trim().max(2000, "Keep the correction under 2000 characters").nullish(),
});

/** Feedback on an assistant answer. The API only accepts it from the person who asked. */
export async function assistantFeedbackAction(
  input: unknown,
): Promise<ActionResult<{ rating: "up" | "down"; correction: string | null }>> {
  const parsed = feedbackSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  const { answerId, rating, correction } = parsed.data;
  try {
    const { data } = await apiAsUser<{ data: { rating: "up" | "down"; correction: string | null } }>(
      `/assistant/answers/${encodeURIComponent(answerId)}/feedback`,
      { method: "POST", body: { rating, correction: correction || null } },
    );
    return ok(data);
  } catch (err) {
    return fromApiError(err);
  }
}

const decisionSchema = z.object({ actionId: z.string().min(1).max(64), decision: z.enum(["confirm", "reject", "undo"]) });
export type DecisionResult = { status: string; summary: string; result: { taskId?: string; key?: string } | null };

/**
 * The person who asked confirms or dismisses a change the assistant proposed,
 * or undoes one they confirmed. The API re-checks who may decide, the allowlist
 * and the permissions, and runs the change as this user.
 */
export async function assistantDecisionAction(input: unknown): Promise<ActionResult<DecisionResult>> {
  const parsed = decisionSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  const { actionId, decision } = parsed.data;
  try {
    const { data } = await apiAsUser<{ data: DecisionResult }>(`/assistant/actions/${encodeURIComponent(actionId)}/${decision}`, { method: "POST" });
    return ok(data);
  } catch (err) {
    return fromApiError(err);
  }
}

const briefingSchema = z.object({
  projectId: z.string().min(1).max(64),
  focus: z.string().trim().max(300, "Keep the focus under 300 characters").optional(),
});

/** Asks for an AI health briefing; the API and the analytics service decide how it is produced. */
export async function projectBriefingAction(input: unknown): Promise<ActionResult<Briefing>> {
  const parsed = briefingSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  const { projectId, focus } = parsed.data;
  try {
    const { data } = await apiAsUser<{ data: { briefing: Briefing } }>(`/projects/${encodeURIComponent(projectId)}/analytics/briefing`, {
      method: "POST",
      body: focus ? { focus } : {},
    });
    return ok(data.briefing);
  } catch (err) {
    return fromApiError(err);
  }
}

/** The caller's latest notifications. The API only ever returns the caller's own. */
export async function listNotificationsAction(): Promise<ActionResult<{ items: NotificationItem[]; unread: number }>> {
  const denied = await signedIn();
  if (denied) return denied;
  try {
    const res = await apiAsUser<{ data: NotificationItem[]; unread: number }>("/notifications?limit=20");
    return ok({ items: res.data, unread: res.unread });
  } catch (err) {
    return fromApiError(err);
  }
}

const markReadSchema = z.union([
  z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(100) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);

export async function markNotificationsReadAction(input: unknown): Promise<ActionResult<{ marked: number; unread: number }>> {
  const parsed = markReadSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  try {
    const { data } = await apiAsUser<{ data: { marked: number; unread: number } }>("/notifications/read", { method: "POST", body: parsed.data });
    return ok(data);
  } catch (err) {
    return fromApiError(err);
  }
}

const startTriageSchema = z.object({
  projectId: z.string().min(1).max(64),
  goal: z.string().trim().max(300, "Keep the goal under 300 characters").optional(),
});
const runIdSchema = z.object({ runId: z.string().min(1).max(64) });
const approveTriageSchema = runIdSchema.extend({
  version: z.number().int().positive(),
  actionIds: z.array(z.string().regex(/^a\d{1,2}$/)).min(1, "Choose at least one change to apply").max(20),
});
const cancelTriageSchema = runIdSchema.extend({ version: z.number().int().positive() });

/** Starts the triage agent for a project. It only plans; nothing changes until someone approves. */
export async function startTriageAction(input: unknown): Promise<ActionResult<AgentRun>> {
  const parsed = startTriageSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  try {
    const { data } = await apiAsUser<{ data: AgentRun }>(`/projects/${encodeURIComponent(parsed.data.projectId)}/agent-runs`, {
      method: "POST",
      body: { goal: parsed.data.goal ?? "" },
    });
    return ok(data);
  } catch (err) {
    return fromApiError(err);
  }
}

export async function getAgentRunAction(input: unknown): Promise<ActionResult<AgentRun>> {
  const parsed = runIdSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  try {
    const { data } = await apiAsUser<{ data: AgentRun }>(`/agent-runs/${encodeURIComponent(parsed.data.runId)}`);
    return ok(data);
  } catch (err) {
    return fromApiError(err);
  }
}

/** The approval gate: only the ticked actions are applied, as this user. */
export async function approveTriageAction(input: unknown): Promise<ActionResult<AgentRun>> {
  const parsed = approveTriageSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  const { runId, version, actionIds } = parsed.data;
  try {
    const { data } = await apiAsUser<{ data: AgentRun }>(`/agent-runs/${encodeURIComponent(runId)}/approve`, { method: "POST", body: { version, actionIds } });
    return ok(data);
  } catch (err) {
    return fromApiError(err);
  }
}

export async function cancelTriageAction(input: unknown): Promise<ActionResult<AgentRun>> {
  const parsed = cancelTriageSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  const { runId, version } = parsed.data;
  try {
    const { data } = await apiAsUser<{ data: AgentRun }>(`/agent-runs/${encodeURIComponent(runId)}/cancel`, { method: "POST", body: { version } });
    return ok(data);
  } catch (err) {
    return fromApiError(err);
  }
}

// ---------------------------------------------------------------- integrations (A08)

const id = z.string().min(1).max(64);

/** The caller's assistant proposals (in-app or from an MCP client) that are waiting, or still undoable. */
export async function listPendingActionsAction(input: unknown): Promise<ActionResult<PendingAction[]>> {
  const parsed = z.object({ projectId: id }).safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  try {
    const { data } = await apiAsUser<{ data: PendingAction[] }>(`/assistant/actions?projectId=${encodeURIComponent(parsed.data.projectId)}`);
    return ok(data);
  } catch (err) {
    return fromApiError(err);
  }
}

const uploadSchema = z.object({
  taskId: id,
  fileName: z.string().min(1, "Choose a file").max(255, "The file name is too long"),
  contentType: z.string().min(1).max(200),
  sizeBytes: z.number().int().positive("The file is empty"),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

/** Step 1 of an upload: the API records the file and returns a short-lived signed URL for the bytes. */
export async function startUploadAction(input: unknown): Promise<ActionResult<{ attachment: Attachment; upload: SignedUpload }>> {
  const parsed = uploadSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  const { taskId, ...file } = parsed.data;
  try {
    const { data } = await apiAsUser<{ data: { attachment: Attachment; upload: SignedUpload } }>(`/tasks/${encodeURIComponent(taskId)}/attachments`, { method: "POST", body: file });
    return ok(data);
  } catch (err) {
    return fromApiError(err);
  }
}

/** Step 3: the API reads the uploaded bytes back and checks size and checksum before showing the file. */
export async function completeUploadAction(input: unknown): Promise<ActionResult<Attachment>> {
  const parsed = z.object({ attachmentId: id }).safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  try {
    const { data } = await apiAsUser<{ data: Attachment }>(`/attachments/${encodeURIComponent(parsed.data.attachmentId)}/complete`, { method: "POST" });
    return ok(data);
  } catch (err) {
    return fromApiError(err);
  }
}

export async function deleteAttachmentAction(input: unknown): Promise<ActionResult<{ attachmentId: string }>> {
  const parsed = z.object({ attachmentId: id }).safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  try {
    await apiAsUser(`/attachments/${encodeURIComponent(parsed.data.attachmentId)}`, { method: "DELETE" });
    return ok(parsed.data);
  } catch (err) {
    return fromApiError(err);
  }
}

export async function setEmailPreferenceAction(input: unknown): Promise<ActionResult<{ emailNotifications: boolean }>> {
  const parsed = z.object({ emailNotifications: z.boolean() }).safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  try {
    const { data } = await apiAsUser<{ data: { emailNotifications: boolean } }>("/me/preferences", { method: "PATCH", body: parsed.data });
    return ok(data);
  } catch (err) {
    return fromApiError(err);
  }
}

/** Creates or replaces the calendar link. The URL is shown once; the old one stops working. */
export async function rotateCalendarFeedAction(): Promise<ActionResult<{ url: string }>> {
  const denied = await signedIn();
  if (denied) return denied;
  try {
    const { data } = await apiAsUser<{ data: { url: string } }>("/me/calendar-feed", { method: "POST" });
    return ok(data);
  } catch (err) {
    return fromApiError(err);
  }
}

export async function revokeCalendarFeedAction(): Promise<ActionResult<{ revoked: true }>> {
  const denied = await signedIn();
  if (denied) return denied;
  try {
    await apiAsUser("/me/calendar-feed", { method: "DELETE" });
    return ok({ revoked: true });
  } catch (err) {
    return fromApiError(err);
  }
}

const tokenSchema = z.object({
  name: z.string().trim().min(1, "Name the token, e.g. the app that will use it").max(60, "Keep the name under 60 characters"),
  scopes: z.array(z.enum(["tasks:read", "knowledge:read", "calendar:read", "tasks:propose", "comments:propose"])).min(1, "Pick at least one scope"),
  expiresInDays: z.number().int().min(1).max(90),
});

/** A personal access token for an MCP client. The secret is returned once and never stored in the browser. */
export async function createApiTokenAction(input: unknown): Promise<ActionResult<NewApiToken>> {
  const parsed = tokenSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  try {
    const { data } = await apiAsUser<{ data: NewApiToken }>("/me/api-tokens", { method: "POST", body: parsed.data });
    return ok(data);
  } catch (err) {
    return fromApiError(err);
  }
}

export async function revokeApiTokenAction(input: unknown): Promise<ActionResult<{ id: string }>> {
  const parsed = z.object({ id }).safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  try {
    await apiAsUser(`/me/api-tokens/${encodeURIComponent(parsed.data.id)}`, { method: "DELETE" });
    return ok(parsed.data);
  } catch (err) {
    return fromApiError(err);
  }
}

const ruleId = z.string().min(1).max(64);
const createRuleSchema = z.object({ projectId: z.string().min(1).max(64), values: workflowRuleSchema });

/** Creates a workflow rule. The API checks the role (owners and project managers), the project's tenant and the rule. */
export async function createWorkflowRuleAction(input: unknown): Promise<ActionResult<WorkflowRule>> {
  const parsed = createRuleSchema.safeParse(input);
  if (!parsed.success) {
    // Field errors are reported by the form's own field names, without the `values.` prefix.
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) fieldErrors[String(issue.path.at(-1) ?? "form")] ??= issue.message;
    return fail("VALIDATION", "Please fix the highlighted fields.", fieldErrors);
  }
  const denied = await signedIn();
  if (denied) return denied;
  try {
    const { data } = await apiAsUser<{ data: WorkflowRule }>(`/projects/${encodeURIComponent(parsed.data.projectId)}/workflow-rules`, {
      method: "POST",
      body: toRuleBody(parsed.data.values),
    });
    return ok(data);
  } catch (err) {
    const res = fromApiError(err);
    // The API names nested fields ("action.userId"); the form knows them by their last part.
    if (!res.ok && res.fieldErrors) res.fieldErrors = Object.fromEntries(Object.entries(res.fieldErrors).map(([k, m]) => [k.split(".").at(-1)!, m]));
    return res;
  }
}

/** Pauses or resumes a rule. `version` is the one the person saw; a stale one is refused (409). */
export async function setWorkflowRuleEnabledAction(input: unknown): Promise<ActionResult<WorkflowRule>> {
  const parsed = z.object({ ruleId, version: z.number().int().positive(), enabled: z.boolean() }).safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  try {
    const { ruleId: id, version, enabled } = parsed.data;
    const { data } = await apiAsUser<{ data: WorkflowRule }>(`/workflow-rules/${encodeURIComponent(id)}`, { method: "PATCH", body: { version, enabled } });
    return ok(data);
  } catch (err) {
    return fromApiError(err);
  }
}

export async function deleteWorkflowRuleAction(input: unknown): Promise<ActionResult<{ ruleId: string }>> {
  const parsed = z.object({ ruleId }).safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  try {
    await apiAsUser(`/workflow-rules/${encodeURIComponent(parsed.data.ruleId)}`, { method: "DELETE" });
    return ok({ ruleId: parsed.data.ruleId });
  } catch (err) {
    return fromApiError(err);
  }
}

export async function listWorkflowRunsAction(input: unknown): Promise<ActionResult<WorkflowRun[]>> {
  const parsed = z.object({ ruleId }).safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const denied = await signedIn();
  if (denied) return denied;
  try {
    return ok((await apiAsUser<{ data: WorkflowRun[] }>(`/workflow-rules/${encodeURIComponent(parsed.data.ruleId)}/runs`)).data);
  } catch (err) {
    return fromApiError(err);
  }
}
