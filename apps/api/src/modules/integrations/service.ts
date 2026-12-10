/**
 * Personal integration settings: email preference, the calendar feed link and
 * access tokens for external AI clients. Secrets are shown once, stored hashed,
 * and every change is audited.
 */
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Config } from "../../config.js";
import { apiTokens, calendarFeeds, users } from "../../db/schema.js";
import { auditFor } from "../../lib/audit.js";
import { notFound } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import type { Ctx } from "../../types.js";
import type { ApiTokenScope } from "./schemas.js";
import { hashToken, newSecret } from "./tokens.js";

export const feedUrl = (config: Pick<Config, "PUBLIC_API_URL">, token: string) => `${config.PUBLIC_API_URL.replace(/\/+$/, "")}/api/v1/calendar/${token}.ics`;

export async function overview(ctx: Ctx, config: Config) {
  const [user] = await ctx.db.select({ emailNotifications: users.emailNotifications }).from(users).where(eq(users.id, ctx.user.id));
  const [feed] = await ctx.db
    .select({ createdAt: calendarFeeds.createdAt, lastUsedAt: calendarFeeds.lastUsedAt })
    .from(calendarFeeds)
    .where(and(eq(calendarFeeds.orgId, ctx.user.orgId), eq(calendarFeeds.userId, ctx.user.id), isNull(calendarFeeds.revokedAt)));
  return {
    emailNotifications: user?.emailNotifications ?? true,
    email: { driver: config.EMAIL_DRIVER },
    storage: { driver: config.STORAGE_DRIVER, maxBytes: config.ATTACHMENT_MAX_BYTES },
    calendarFeed: feed ? { active: true, createdAt: feed.createdAt, lastUsedAt: feed.lastUsedAt } : { active: false, createdAt: null, lastUsedAt: null },
    mcp: { enabled: config.MCP_ENABLED === "true", url: `${config.PUBLIC_API_URL.replace(/\/+$/, "")}/api/v1/mcp` },
    tokens: await listTokens(ctx),
  };
}

export async function setPreferences(ctx: Ctx, input: { emailNotifications: boolean }) {
  await ctx.db.update(users).set({ emailNotifications: input.emailNotifications }).where(eq(users.id, ctx.user.id));
  return input;
}

/** Creates the feed link, or replaces it: the old link stops working in the same transaction. */
export async function rotateCalendarFeed(ctx: Ctx, config: Config) {
  const token = newSecret("wscal");
  await ctx.db.transaction(async (tx) => {
    const revoked = await tx
      .update(calendarFeeds)
      .set({ revokedAt: new Date() })
      .where(and(eq(calendarFeeds.orgId, ctx.user.orgId), eq(calendarFeeds.userId, ctx.user.id), isNull(calendarFeeds.revokedAt)))
      .returning({ id: calendarFeeds.id });
    const id = newId("cal");
    await tx.insert(calendarFeeds).values({ id, orgId: ctx.user.orgId, userId: ctx.user.id, tokenHash: hashToken(token) });
    await auditFor(ctx)(tx, { action: revoked.length ? "calendar_feed.rotated" : "calendar_feed.created", entityType: "calendar_feed", entityId: id, before: revoked.length ? { id: revoked[0].id } : null });
  });
  return { url: feedUrl(config, token) };
}

export async function revokeCalendarFeed(ctx: Ctx) {
  await ctx.db.transaction(async (tx) => {
    const rows = await tx
      .update(calendarFeeds)
      .set({ revokedAt: new Date() })
      .where(and(eq(calendarFeeds.orgId, ctx.user.orgId), eq(calendarFeeds.userId, ctx.user.id), isNull(calendarFeeds.revokedAt)))
      .returning({ id: calendarFeeds.id });
    if (!rows.length) throw notFound("Calendar feed");
    await auditFor(ctx)(tx, { action: "calendar_feed.revoked", entityType: "calendar_feed", entityId: rows[0].id });
  });
}

const tokenView = {
  id: apiTokens.id,
  name: apiTokens.name,
  scopes: apiTokens.scopes,
  createdAt: apiTokens.createdAt,
  expiresAt: apiTokens.expiresAt,
  lastUsedAt: apiTokens.lastUsedAt,
};

/** Live tokens only (not revoked, not expired). */
export const listTokens = (ctx: Ctx) =>
  ctx.db
    .select(tokenView)
    .from(apiTokens)
    .where(and(eq(apiTokens.orgId, ctx.user.orgId), eq(apiTokens.userId, ctx.user.id), isNull(apiTokens.revokedAt), sql`${apiTokens.expiresAt} > now()`))
    .orderBy(desc(apiTokens.createdAt));

export async function createToken(ctx: Ctx, input: { name: string; scopes: ApiTokenScope[]; expiresInDays: number }) {
  const token = newSecret("wsp");
  const id = newId("tok");
  const expiresAt = new Date(Date.now() + input.expiresInDays * 86_400_000);
  await ctx.db.transaction(async (tx) => {
    await tx.insert(apiTokens).values({ id, orgId: ctx.user.orgId, userId: ctx.user.id, name: input.name, tokenHash: hashToken(token), scopes: input.scopes, expiresAt });
    await auditFor(ctx)(tx, { action: "api_token.created", entityType: "api_token", entityId: id, after: { name: input.name, scopes: input.scopes, expiresAt: expiresAt.toISOString() } });
  });
  // The only time the token itself is returned.
  return { id, name: input.name, scopes: input.scopes, expiresAt, token };
}

export async function revokeToken(ctx: Ctx, id: string) {
  await ctx.db.transaction(async (tx) => {
    const rows = await tx
      .update(apiTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiTokens.id, id), eq(apiTokens.orgId, ctx.user.orgId), eq(apiTokens.userId, ctx.user.id), isNull(apiTokens.revokedAt)))
      .returning({ id: apiTokens.id, name: apiTokens.name });
    if (!rows.length) throw notFound("Token");
    await auditFor(ctx)(tx, { action: "api_token.revoked", entityType: "api_token", entityId: id, before: { name: rows[0].name } });
  });
}
