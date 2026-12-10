"use server";
/**
 * Server actions. Each one validates its input for fast feedback, then calls the
 * API as the signed-in user. The API is the authority: it re-checks the session,
 * the role, the organization and the input, and its answer is what counts.
 */
import { redirect } from "next/navigation";
import { z } from "zod";
import { canAccess, homeFor, safeNextPath } from "@/lib/auth/access";
import type { Role } from "@/lib/auth/roles";
import { fail, ok, validationFailure, type ActionErrorCode, type ActionResult } from "@/lib/action-result";
import { createProjectSchema, inviteMemberSchema, loginSchema } from "@/lib/schemas";
import { api, apiAsUser, ApiError } from "@/server/api/client";
import { endSession, getSessionUser, startSession } from "@/server/auth/session";

const CODES: readonly ActionErrorCode[] = ["VALIDATION", "UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "CONFLICT"];

/** Turns an API error into a form result; anything unexpected becomes a generic message. */
function fromApiError(err: unknown): ActionResult<never> {
  if (!(err instanceof ApiError)) throw err;
  if (err.code === "UNAVAILABLE") return fail("INTERNAL", err.message);
  const code = CODES.includes(err.code as ActionErrorCode) ? (err.code as ActionErrorCode) : "INTERNAL";
  const message = code === "INTERNAL" ? "Something went wrong. Try again." : err.message;
  return fail(code, message, err.details);
}

/**
 * MOCK demo sign-in: the API looks the account up by email, no password.
 * Replaced by real authentication in Assessment 04.
 */
export async function signInAction(input: unknown, next?: string | null): Promise<ActionResult<{ redirectTo: string }>> {
  const parsed = loginSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  try {
    const { data } = await api<{ data: { token: string; expiresAt: string; user: { role: Role } } }>("/auth/demo-session", {
      method: "POST",
      body: { email: parsed.data.email.toLowerCase() },
    });
    await startSession(data.token, data.expiresAt);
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
    // The invitation is recorded; Assessment 08 sends the email.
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
