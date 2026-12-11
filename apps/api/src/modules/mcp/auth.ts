/**
 * Authentication for external AI clients: `Authorization: Bearer wsp_...`.
 * The token is looked up by hash and must be live; the person's role comes
 * from their membership as it is now (not as it was when the token was made),
 * and the token's scopes narrow what that role allows.
 */
import { sql } from "drizzle-orm";
import type { RequestHandler } from "express";
import type { ToolScope } from "../../ai/tools.js";
import { AppError } from "../../lib/errors.js";
import type { Deps } from "../../types.js";
import { hashToken } from "../integrations/tokens.js";

type TokenRow = { id: string; org_id: string; user_id: string; scopes: string[]; role: "org_owner" | "project_manager" | "member" | "auditor"; name: string; email: string; org_name: string; stale: boolean };

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set for requests authenticated with a personal access token. */
      apiToken?: { id: string; scopes: ReadonlySet<ToolScope> };
    }
  }
}

export function authenticateApiToken({ db }: Deps): RequestHandler {
  return async (req, res, next) => {
    const header = req.get("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const refuse = () => {
      res.set("www-authenticate", 'Bearer realm="worksphere-mcp", error="invalid_token"');
      return new AppError("UNAUTHENTICATED", "A valid WorkSphere access token is required.");
    };
    if (!/^wsp_[A-Za-z0-9_-]{43}$/.test(token)) throw refuse();
    const { rows } = await db.execute<TokenRow>(sql`
      select t.id, t.org_id, t.user_id, t.scopes, m.role, u.name, u.email, o.name as org_name,
             (t.last_used_at is null or t.last_used_at < now() - interval '1 minute') as stale
        from api_tokens t
        join memberships m on m.org_id = t.org_id and m.user_id = t.user_id
        join users u on u.id = t.user_id
        join organizations o on o.id = t.org_id
       where t.token_hash = ${hashToken(token)} and t.revoked_at is null and t.expires_at > now()`);
    const row = rows[0];
    if (!row) throw refuse();
    // Written at most once a minute per token, so busy clients don't turn every call into a write.
    if (row.stale) await db.execute(sql`update api_tokens set last_used_at = now() where id = ${row.id}`);
    req.auth = { id: row.user_id, name: row.name, email: row.email, role: row.role, orgId: row.org_id, orgName: row.org_name };
    // An auditor (e.g. someone moved to that role after making the token) keeps read scopes only.
    const scopes = (row.scopes as ToolScope[]).filter((s) => row.role !== "auditor" || s.endsWith(":read"));
    req.apiToken = { id: row.id, scopes: new Set(scopes) };
    next();
  };
}
