"use server";
/**
 * Server actions. Each one re-reads the session, checks the permission and
 * validates the input itself: the form's own checks are only for feedback.
 */
import { redirect } from "next/navigation";
import { canAccess, homeFor, safeNextPath } from "@/lib/auth/access";
import { can } from "@/lib/auth/roles";
import { fail, ok, validationFailure, type ActionResult } from "@/lib/action-result";
import { createProjectSchema, inviteMemberSchema, loginSchema } from "@/lib/schemas";
import { endSession, getSessionUser, startSession } from "@/server/auth/session";
import { db, newId, simulateLatency } from "@/server/mock/db";

/**
 * MOCK demo sign-in: looks the account up by email, no password.
 * Replaced by real authentication in Assessment 04.
 */
export async function signInAction(input: unknown, next?: string | null): Promise<ActionResult<{ redirectTo: string }>> {
  const parsed = loginSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  await simulateLatency();

  const user = db.users.find((u) => u.email.toLowerCase() === parsed.data.email.toLowerCase());
  // Same message whether or not the account exists, to avoid account enumeration.
  if (!user) return fail("UNAUTHENTICATED", "We couldn't sign you in with that email.");

  await startSession(user);
  const target = safeNextPath(next);
  // Only honour `next` when this role may actually open it; otherwise go home.
  return ok({ redirectTo: target && canAccess(user.role, target) ? target : homeFor(user.role) });
}

export async function signOutAction(): Promise<void> {
  await endSession();
  redirect("/login");
}

export async function createProjectAction(input: unknown): Promise<ActionResult<{ id: string }>> {
  const user = await getSessionUser();
  if (!user || !user.orgId) return fail("UNAUTHENTICATED", "Your session has expired. Sign in again.");
  if (!can(user.role, "project:create")) return fail("FORBIDDEN", "You don't have permission to create projects.");

  const parsed = createProjectSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const { name, key, description, dueDate } = parsed.data;
  await simulateLatency();

  // Keys are unique per organization (the database enforces this from Assessment 03).
  if (db.projects.some((p) => p.orgId === user.orgId && p.key === key)) {
    return fail("CONFLICT", `A project with key ${key} already exists.`, { key: "This key is already in use" });
  }

  const id = newId("p");
  db.projects.push({
    id, orgId: user.orgId, key, name, description, status: "active", dueDate,
    milestone: null, createdBy: user.id, createdAt: new Date().toISOString(),
  });
  return ok({ id });
}

export async function inviteMemberAction(input: unknown): Promise<ActionResult<{ email: string }>> {
  const user = await getSessionUser();
  if (!user || !user.orgId) return fail("UNAUTHENTICATED", "Your session has expired. Sign in again.");
  if (!can(user.role, "member:invite")) return fail("FORBIDDEN", "Only organization owners can invite members.");

  const parsed = inviteMemberSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const { email, role } = parsed.data;
  await simulateLatency();

  const orgId = user.orgId;
  const alreadyMember = db.users.some((u) => u.orgId === orgId && u.email.toLowerCase() === email);
  const alreadyInvited = db.invitations.some((i) => i.orgId === orgId && i.email === email);
  if (alreadyMember || alreadyInvited) {
    return fail("CONFLICT", `${email} is already a member or has a pending invitation.`, {
      email: "Already a member or invited",
    });
  }

  // Assessment 08 sends the invitation email; here it is only recorded.
  db.invitations.push({ id: newId("inv"), orgId, email, role, invitedBy: user.id, createdAt: new Date().toISOString() });
  return ok({ email });
}
