/**
 * The database's own rules, tested with raw SQL that bypasses the API: these
 * must hold even if a future query forgets a check.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "./migrate.js";
import { as, db, makeApp, pool, resetDb } from "../test/helpers.js";

beforeEach(resetDb);
afterAll(() => pool.end());

/** Runs SQL and returns the Postgres error code, or "ok". */
async function attempt(statement: string): Promise<string> {
  try {
    await pool.query(statement);
    return "ok";
  } catch (err) {
    return (err as { code: string }).code;
  }
}
const FK = "23503";
const CHECK = "23514";
const UNIQUE = "23505";

describe("tenant integrity", () => {
  it("keeps a task in the same organization as its project", async () => {
    expect(await attempt(`insert into tasks (id, org_id, project_id, number, title, created_by) values ('x1', 'org_globex', 'p_platform', 900, 'Cross-tenant', 'u_gowner')`)).toBe(FK);
    expect(await attempt(`update tasks set org_id = 'org_globex' where id = 't1'`)).toBe(FK);
  });

  it("keeps a task's milestone and parent in the same project", async () => {
    expect(await attempt(`update tasks set milestone_id = 'ms_design' where id = 't1'`)).toBe(FK);
    expect(await attempt(`update tasks set parent_id = 't8' where id = 't1'`)).toBe(FK);
    expect(await attempt(`update tasks set parent_id = 't1' where id = 't1'`)).toBe(CHECK);
  });

  it("only lets members of the organization be assigned or join teams", async () => {
    expect(await attempt(`update tasks set assignee_id = 'u_gmember' where id = 't1'`)).toBe(FK);
    expect(await attempt(`insert into team_members (team_id, user_id, org_id) values ('team_core', 'u_gmember', 'org_acme')`)).toBe(FK);
    expect(await attempt(`insert into team_members (team_id, user_id, org_id) values ('team_core', 'u_gmember', 'org_globex')`)).toBe(FK);
  });

  it("keeps comments and attachments with their task's organization", async () => {
    expect(await attempt(`insert into comments (id, org_id, task_id, author_id, body) values ('x2', 'org_globex', 't1', 'u_gowner', 'hi')`)).toBe(FK);
    expect(
      await attempt(`insert into attachments (id, org_id, task_id, uploaded_by, file_name, content_type, size_bytes, storage_key, sha256)
                     values ('x3', 'org_globex', 't1', 'u_gowner', 'a.pdf', 'application/pdf', 10, 'k1', '${"a".repeat(64)}')`),
    ).toBe(FK);
  });

  it("unassigns tasks when someone leaves the organization", async () => {
    await pool.query(`delete from memberships where user_id = 'u_member' and org_id = 'org_acme'`);
    const { rows } = await pool.query(`select count(*)::int as n from tasks where assignee_id = 'u_member'`);
    expect(rows[0].n).toBe(0);
  });

  it("keeps activity history when a task is deleted", async () => {
    await as(makeApp(), "u_pm").patch("/api/v1/tasks/t1").send({ version: 1, status: "in_progress" });
    await pool.query(`delete from tasks where id = 't1'`);
    const { rows } = await pool.query(`select task_id from activity_events where type = 'task.updated'`);
    expect(rows).toEqual([{ task_id: null }]);
  });
});

describe("value checks and uniqueness", () => {
  it("rejects bad values the API would also reject", async () => {
    expect(await attempt(`update projects set key = 'lower' where id = 'p_platform'`)).toBe(CHECK);
    expect(await attempt(`update tasks set status = 'blocked' where id = 't1'`)).toBe(CHECK);
    expect(await attempt(`update users set email = 'not-an-email' where id = 'u_pm'`)).toBe(CHECK);
    expect(await attempt(`update comments set body = '' where id = 'c1'`)).toBe(CHECK);
    expect(await attempt(`update organizations set slug = 'Has Spaces' where id = 'org_acme'`)).toBe(CHECK);
    expect(
      await attempt(`insert into attachments (id, org_id, task_id, uploaded_by, file_name, content_type, size_bytes, storage_key, sha256)
                     values ('x4', 'org_acme', 't1', 'u_pm', 'big.zip', 'application/zip', 30000000, 'k2', '${"b".repeat(64)}')`),
    ).toBe(CHECK);
  });

  it("enforces uniqueness per tenant, case-insensitively where it matters", async () => {
    expect(await attempt(`insert into users (id, email, name) values ('x5', 'PM@ACME.TEST', 'Dup')`)).toBe(UNIQUE);
    expect(await attempt(`insert into projects (id, org_id, key, name, created_by) values ('x6', 'org_acme', 'WS', 'Dup', 'u_pm')`)).toBe(UNIQUE);
    // The same key in another organization is fine.
    expect(await attempt(`insert into projects (id, org_id, key, name, created_by) values ('x7', 'org_globex', 'WS', 'Globex WS', 'u_gowner')`)).toBe("ok");
    expect(await attempt(`insert into tasks (id, org_id, project_id, number, title, created_by) values ('x8', 'org_acme', 'p_platform', 142, 'Dup number', 'u_pm')`)).toBe(UNIQUE);
  });
});

describe("audit log", () => {
  it("records security-relevant changes with the request id", async () => {
    await as(makeApp(), "u_owner").delete("/api/v1/projects/p_portal").set("x-request-id", "req-archive-1");
    const { rows } = await pool.query(`select action, entity_id, actor_id, request_id, after from audit_events where action = 'project.archived'`);
    expect(rows).toEqual([{ action: "project.archived", entity_id: "p_portal", actor_id: "u_owner", request_id: "req-archive-1", after: { archived: true } }]);
  });

  it("can't be edited or deleted", async () => {
    await as(makeApp(), "u_pm").delete("/api/v1/tasks/t1");
    expect(await attempt(`update audit_events set action = 'nothing'`)).toBe("42501");
    expect(await attempt(`delete from audit_events`)).toBe("42501");
  });
});

describe("migrations", () => {
  it("are already applied, so running them again changes nothing", async () => {
    const before = await pool.query(`select count(*)::int as n from drizzle.__drizzle_migrations`);
    await runMigrations(process.env.DATABASE_URL!);
    const after = await pool.query(`select count(*)::int as n from drizzle.__drizzle_migrations`);
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it("create the indexes the common queries rely on", async () => {
    const { rows } = await pool.query(`select indexname from pg_indexes where schemaname = 'public'`);
    const names = rows.map((r) => r.indexname);
    for (const name of ["tasks_open_due_idx", "tasks_org_project_status_idx", "projects_org_key_unique", "invitations_pending_email_unique", "chunks_embedding_hnsw", "activity_org_project_created_idx"]) {
      expect(names).toContain(name);
    }
  });

  it("uses the overdue index for the overdue-tasks query", async () => {
    await pool.query("set enable_seqscan = off");
    const { rows } = await pool.query(`explain select id from tasks where org_id = 'org_acme' and status <> 'done' and due_date < '2026-12-10'`);
    await pool.query("set enable_seqscan = on");
    expect(rows.map((r) => r["QUERY PLAN"]).join("\n")).toContain("tasks_open_due_idx");
  });

  it("has the pgvector extension", async () => {
    expect((await db.execute(`select extname from pg_extension where extname = 'vector'`)).rows).toHaveLength(1);
  });
});
