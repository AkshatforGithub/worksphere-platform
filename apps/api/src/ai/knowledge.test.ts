/**
 * Search over project content. The important promises: results never cross
 * organizations, projects or roles, and deleted, archived or expired content
 * is never returned.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { as, db, makeApp, pool, resetDb } from "../test/helpers.js";
import { LocalEmbedder, type Embedder } from "./embeddings.js";
import { indexProject, purgeKnowledge, retrieve, type RetrieveArgs } from "./knowledge.js";

beforeEach(resetDb);
afterAll(() => pool.end());

/** Counts how many texts were embedded, to prove unchanged content is skipped. */
class CountingEmbedder implements Embedder {
  readonly model = "local-hash";
  embedded = 0;
  constructor(readonly version = 1, private readonly inner = new LocalEmbedder(version)) {}
  async embed(texts: string[]) {
    this.embedded += texts.length;
    return this.inner.embed(texts);
  }
}

const acme = (over: Partial<RetrieveArgs> = {}): RetrieveArgs => ({ orgId: "org_acme", projectId: "p_platform", role: "member", query: "label reviewer stub", ...over });
const refs = (rows: { sourceRef: string; sourceType: string }[]) => rows.map((r) => `${r.sourceType}:${r.sourceRef}`);

describe("indexing", () => {
  it("indexes the project brief, tasks and live comments, then skips unchanged content", async () => {
    const e = new CountingEmbedder();
    const first = await indexProject(db, e, "org_acme", "p_platform");
    // The brief, 7 tasks and 2 comments, each short enough for one chunk.
    expect(first).toEqual({ embeddedSources: 10, removedSources: 0, chunksWritten: 10, unchanged: 0 });
    const { rows } = await pool.query(`select source_type, count(*)::int as n from document_chunks where project_id = 'p_platform' group by 1 order by 1`);
    expect(rows).toEqual([{ source_type: "comment", n: 2 }, { source_type: "project", n: 1 }, { source_type: "task", n: 7 }]);

    const before = e.embedded;
    expect(await indexProject(db, e, "org_acme", "p_platform")).toMatchObject({ embeddedSources: 0, chunksWritten: 0 });
    expect(e.embedded).toBe(before);
  });

  it("re-embeds only what changed", async () => {
    const e = new CountingEmbedder();
    await indexProject(db, e, "org_acme", "p_platform");
    await as(makeApp(), "u_pm").patch("/api/v1/tasks/t4").send({ version: 1, description: "Burndown chart now also shows scope changes from the gantt importer." });
    const before = e.embedded;
    expect(await indexProject(db, e, "org_acme", "p_platform")).toMatchObject({ embeddedSources: 1, removedSources: 0 });
    expect(e.embedded - before).toBe(1);
    expect(refs(await retrieve(db, e, acme({ query: "gantt importer scope" })))[0]).toBe("task:WS-138");
  });

  it("keeps versions apart and purges inactive ones", async () => {
    await indexProject(db, new CountingEmbedder(1), "org_acme", "p_platform");
    const v2 = new CountingEmbedder(2);
    expect(await retrieve(db, v2, acme())).toEqual([]); // nothing indexed for v2 yet
    await indexProject(db, v2, "org_acme", "p_platform");
    expect((await retrieve(db, v2, acme())).length).toBeGreaterThan(0);
    const purged = await purgeKnowledge(db, { model: v2.model, version: 2 });
    expect(purged).toBeGreaterThan(0);
    const { rows } = await pool.query(`select distinct embedding_version from document_chunks`);
    expect(rows).toEqual([{ embedding_version: 2 }]);
  });
});

describe("retrieval", () => {
  const e = new LocalEmbedder();

  it("finds the passage that answers the question, with its task key", async () => {
    await indexProject(db, e, "org_acme", "p_platform");
    const found = await retrieve(db, e, acme({ query: "how will large audit exports avoid running out of memory?" }));
    expect(found[0]).toMatchObject({ sourceType: "task", sourceRef: "WS-127" });
    expect(found[0].content).toContain("stream");
    expect(refs(await retrieve(db, e, acme({ query: "who is stubbing the label service and when" })))).toContain("comment:WS-131");
  });

  it("never returns another organization's or another project's content", async () => {
    for (const [org, project] of [["org_acme", "p_platform"], ["org_acme", "p_portal"], ["org_globex", "p_fleet"]]) await indexProject(db, e, org, project);
    const gps = "GPS pings from trucks every 30 seconds";
    expect(refs(await retrieve(db, e, { orgId: "org_globex", projectId: "p_fleet", role: "member", query: gps }))).toContain("task:FL-7");
    // The same question asked by Acme, even naming Globex's project id with Acme's org, finds nothing of Globex's.
    for (const args of [acme({ query: gps }), acme({ query: gps, projectId: "p_fleet" }), acme({ query: gps, projectId: "p_portal" })]) {
      expect((await retrieve(db, e, args)).every((r) => !r.content.includes("Globex"))).toBe(true);
    }
    expect(await retrieve(db, e, acme({ query: "SAML OIDC requirements" }))).not.toContainEqual(expect.objectContaining({ sourceRef: "CP-13" }));
  });

  it("only returns chunks the caller's role is allowed to see", async () => {
    await indexProject(db, e, "org_acme", "p_platform");
    await pool.query(`update document_chunks set allowed_roles = '{org_owner}' where source_ref = 'WS-127'`);
    const q = "audit log exports stream memory";
    expect(refs(await retrieve(db, e, acme({ query: q, role: "member" })))).not.toContain("task:WS-127");
    expect(refs(await retrieve(db, e, acme({ query: q, role: "project_manager" })))).not.toContain("task:WS-127");
    expect(refs(await retrieve(db, e, acme({ query: q, role: "org_owner" })))).toContain("task:WS-127");
  });

  it("drops deleted tasks, their subtasks and comments at once, without a re-index", async () => {
    await indexProject(db, e, "org_acme", "p_platform");
    const app = makeApp();
    const sub = await as(app, "u_pm").post("/api/v1/projects/p_platform/tasks").send({ title: "Stub label service for beta", parentId: "t3", description: "Return needs-review for every label." });
    expect(sub.status).toBe(201);
    await indexProject(db, e, "org_acme", "p_platform");
    expect(refs(await retrieve(db, e, acme({ query: "stub label service needs-review" })))).toEqual(expect.arrayContaining(["task:WS-131", `task:${sub.body.data.key}`, "comment:WS-131"]));

    expect((await as(app, "u_pm").delete("/api/v1/tasks/t3")).status).toBe(204);
    const { rows } = await pool.query(`select source_type, source_ref from document_chunks where source_ref in ('WS-131', $1)`, [sub.body.data.key]);
    expect(rows).toEqual([]);
  });

  it("drops a deleted comment at once", async () => {
    await indexProject(db, e, "org_acme", "p_platform");
    expect((await as(makeApp(), "u_member").delete("/api/v1/comments/c2")).status).toBe(204);
    expect(await retrieve(db, e, acme({ query: "Stubbing it today, PR by Friday" }))).not.toContainEqual(expect.objectContaining({ sourceId: "c2" }));
    // A later sync doesn't bring it back.
    await indexProject(db, e, "org_acme", "p_platform");
    expect(await retrieve(db, e, acme({ query: "Stubbing it today, PR by Friday" }))).not.toContainEqual(expect.objectContaining({ sourceId: "c2" }));
  });

  it("hides an archived project's content and purges it after the retention period", async () => {
    await indexProject(db, e, "org_acme", "p_portal");
    expect((await as(makeApp(), "u_owner").delete("/api/v1/projects/p_portal")).status).toBe(204);
    expect(await retrieve(db, e, acme({ projectId: "p_portal", query: "SAML OIDC requirements" }))).toEqual([]);
    expect(await indexProject(db, e, "org_acme", "p_portal")).toMatchObject({ embeddedSources: 0 });

    await pool.query(`update document_chunks set retain_until = now() - interval '1 second' where project_id = 'p_portal'`);
    expect(await purgeKnowledge(db, { model: e.model, version: e.version })).toBeGreaterThan(0);
    expect((await pool.query(`select 1 from document_chunks where project_id = 'p_portal'`)).rowCount).toBe(0);
  });

  it("ignores expired chunks and weak matches", async () => {
    await indexProject(db, e, "org_acme", "p_platform");
    await pool.query(`update document_chunks set retain_until = now() - interval '1 minute' where source_ref = 'WS-127'`);
    expect(refs(await retrieve(db, e, acme({ query: "audit log exports stream memory" })))).not.toContain("task:WS-127");
    expect(await retrieve(db, e, acme({ query: "zebra quantum saxophone" }))).toEqual([]);
    expect(await retrieve(db, e, acme({ query: "   " }))).toEqual([]);
  });
});
