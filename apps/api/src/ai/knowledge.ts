/**
 * The assistant's searchable knowledge: project, task and comment text, split
 * into chunks and embedded into document_chunks.
 *
 * Indexing is incremental. Each source's text is hashed; only sources whose hash
 * changed are re-embedded, and chunks of sources that no longer exist are
 * removed. Deletions are also applied inside the transaction that deletes the
 * record (see the remove* helpers), so deleted content is never searchable,
 * even if a later sync fails.
 *
 * Every search filters by organization, project, the caller's role, retention
 * and the active embedding model and version, in SQL, before ranking.
 */
import { createHash } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import type { Db, Tx } from "../db/client.js";
import { documentChunks } from "../db/schema.js";
import { newId } from "../lib/ids.js";
import type { WorkspaceRole } from "../lib/permissions.js";
import { chunkText } from "./chunking.js";
import type { Embedder } from "./embeddings.js";

export type SourceType = "project" | "task" | "comment";
export type KnowledgeSource = { sourceType: SourceType; sourceId: string; sourceRef: string; text: string; allowedRoles: OrgRole[] };
export type OrgRole = WorkspaceRole;
export type RetrievedChunk = { sourceType: SourceType; sourceId: string; sourceRef: string; content: string; score: number };

const ALL_ROLES: OrgRole[] = ["org_owner", "project_manager", "member"];
const EMBED_BATCH = 64;
/** How long revoked chunks (archived projects) are kept before purging. */
export const REVOKED_RETENTION_DAYS = 30;

const hashOf = (s: KnowledgeSource) => createHash("sha256").update(`${s.text}\u0000${s.allowedRoles.join(",")}`).digest("hex");
const keyOf = (type: string, id: string) => `${type}:${id}`;

/** Current text of everything searchable in one project. */
export async function loadSources(db: Db | Tx, orgId: string, projectId: string): Promise<KnowledgeSource[]> {
  const { rows } = await db.execute<{ source_type: SourceType; source_id: string; source_ref: string; text: string }>(sql`
    select 'project' as source_type, p.id as source_id, p.key as source_ref,
           p.name || E'\n' || p.description as text
      from projects p
     where p.id = ${projectId} and p.org_id = ${orgId} and p.archived_at is null
    union all
    select 'task', t.id, p.key || '-' || t.number,
           p.key || '-' || t.number || ': ' || t.title || E'\n' || t.description
      from tasks t join projects p on p.id = t.project_id and p.org_id = t.org_id
     where t.project_id = ${projectId} and t.org_id = ${orgId} and p.archived_at is null
    union all
    select 'comment', c.id, p.key || '-' || t.number,
           u.name || ' commented on ' || p.key || '-' || t.number || ': ' || c.body
      from comments c
      join tasks t on t.id = c.task_id and t.org_id = c.org_id
      join projects p on p.id = t.project_id and p.org_id = t.org_id
      join users u on u.id = c.author_id
     where t.project_id = ${projectId} and c.org_id = ${orgId} and c.deleted_at is null and p.archived_at is null
  `);
  return rows.map((r) => ({ sourceType: r.source_type, sourceId: r.source_id, sourceRef: r.source_ref, text: r.text.trim(), allowedRoles: ALL_ROLES }));
}

export type IndexResult = { embeddedSources: number; removedSources: number; chunksWritten: number; unchanged: number };

/** Brings one project's chunks in line with its current records. Safe to run concurrently. */
export async function indexProject(db: Db, embedder: Embedder, orgId: string, projectId: string, signal?: AbortSignal): Promise<IndexResult> {
  const sources = (await loadSources(db, orgId, projectId)).filter((s) => s.text.length > 0);
  const { rows: existing } = await db.execute<{ source_type: string; source_id: string; content_hash: string }>(sql`
    select distinct source_type, source_id, content_hash from document_chunks
     where org_id = ${orgId} and project_id = ${projectId} and revoked_at is null
       and embedding_model = ${embedder.model} and embedding_version = ${embedder.version}
  `);
  const indexed = new Map(existing.map((r) => [keyOf(r.source_type, r.source_id), r.content_hash]));
  const current = new Set(sources.map((s) => keyOf(s.sourceType, s.sourceId)));

  const changed = sources.map((s) => ({ ...s, hash: hashOf(s) })).filter((s) => indexed.get(keyOf(s.sourceType, s.sourceId)) !== s.hash);
  const stale = existing.filter((r) => !current.has(keyOf(r.source_type, r.source_id)));
  if (changed.length === 0 && stale.length === 0) return { embeddedSources: 0, removedSources: 0, chunksWritten: 0, unchanged: sources.length };

  // Embed outside the transaction: it may be a network call.
  const pieces = changed.flatMap((s) => chunkText(s.text).map((content, chunkIndex) => ({ source: s, content, chunkIndex })));
  const vectors: number[][] = [];
  for (let i = 0; i < pieces.length; i += EMBED_BATCH) {
    vectors.push(...(await embedder.embed(pieces.slice(i, i + EMBED_BATCH).map((p) => p.content), signal)));
  }

  await db.transaction(async (tx) => {
    // One sync per project at a time; a second one waits, then finds little to do.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`knowledge:${projectId}`}))`);
    const replace = [...changed.map((s) => [s.sourceType, s.sourceId]), ...stale.map((r) => [r.source_type, r.source_id])];
    await tx.execute(sql`
      delete from document_chunks
       where org_id = ${orgId} and project_id = ${projectId}
         and embedding_model = ${embedder.model} and embedding_version = ${embedder.version}
         and (source_type, source_id) in (${sql.join(replace.map(([t, id]) => sql`(${t}, ${id})`), sql`, `)})
    `);
    if (pieces.length) {
      await tx
        .insert(documentChunks)
        .values(
          pieces.map((p, i) => ({
            id: newId("chk"),
            orgId,
            projectId,
            sourceType: p.source.sourceType,
            sourceId: p.source.sourceId,
            sourceRef: p.source.sourceRef,
            chunkIndex: p.chunkIndex,
            content: p.content,
            contentHash: p.source.hash,
            embedding: vectors[i],
            embeddingModel: embedder.model,
            embeddingVersion: embedder.version,
            allowedRoles: p.source.allowedRoles,
          })),
        )
        .onConflictDoNothing();
    }
  });
  return { embeddedSources: changed.length, removedSources: stale.length, chunksWritten: pieces.length, unchanged: sources.length - changed.length };
}

export type RetrieveArgs = {
  orgId: string;
  projectId: string;
  role: OrgRole;
  query: string;
  limit?: number;
  minScore?: number;
  /** Allowlist of content types search may return (AI_DATA_SOURCES). Default: all. */
  sourceTypes?: SourceType[];
};
const SOURCE_TYPES: SourceType[] = ["project", "task", "comment"];

/** The chunks closest to the question that this user may see, best first. */
export async function retrieve(db: Db, embedder: Embedder, args: RetrieveArgs, signal?: AbortSignal): Promise<RetrievedChunk[]> {
  const { orgId, projectId, role, query, limit = 6, minScore = 0.1 } = args;
  const types = (args.sourceTypes ?? SOURCE_TYPES).filter((t) => SOURCE_TYPES.includes(t));
  if (!query.trim() || types.length === 0) return [];
  const [vector] = await embedder.embed([query], signal);
  const literal = JSON.stringify(vector);
  return db.transaction(async (tx) => {
    // Keep scanning the HNSW index until enough rows pass the filters.
    await tx.execute(sql`set local hnsw.iterative_scan = relaxed_order`);
    const { rows } = await tx.execute<{ source_type: SourceType; source_id: string; source_ref: string; content: string; score: number }>(sql`
      select source_type, source_id, source_ref, content, 1 - (embedding <=> ${literal}::vector) as score
        from document_chunks
       where org_id = ${orgId} and project_id = ${projectId}
         and ${role} = any(allowed_roles)
         and source_type = any(${`{${types.join(",")}}`}::text[])
         and revoked_at is null
         and (retain_until is null or retain_until > now())
         and embedding_model = ${embedder.model} and embedding_version = ${embedder.version}
       order by embedding <=> ${literal}::vector
       limit ${limit}
    `);
    return rows
      .map((r) => ({ sourceType: r.source_type, sourceId: r.source_id, sourceRef: r.source_ref, content: r.content, score: Number(r.score) }))
      .filter((r) => r.score >= minScore);
  });
}

const deleteChunks = (tx: Tx, orgId: string, where: SQL) => tx.execute(sql`delete from document_chunks where org_id = ${orgId} and (${where})`);

/** In the deleting transaction: a task, its subtasks and their comments leave the index. */
export function removeTaskKnowledge(tx: Tx, orgId: string, taskId: string) {
  return deleteChunks(
    tx,
    orgId,
    sql`(source_type, source_id) in (
      with recursive tree as (
        select id from tasks where id = ${taskId} and org_id = ${orgId}
        union all
        select t.id from tasks t join tree on t.parent_id = tree.id
      )
      select 'task', id from tree
      union all
      select 'comment', c.id from comments c where c.task_id in (select id from tree)
    )`,
  );
}

/** In the deleting transaction: a comment leaves the index. */
export function removeCommentKnowledge(tx: Tx, orgId: string, commentId: string) {
  return deleteChunks(tx, orgId, sql`source_type = 'comment' and source_id = ${commentId}`);
}

/** In the archiving transaction: a project's chunks stop being searchable and are purged later. */
export function revokeProjectKnowledge(tx: Tx, orgId: string, projectId: string) {
  return tx.execute(sql`
    update document_chunks
       set revoked_at = now(), retain_until = now() + make_interval(days => ${REVOKED_RETENTION_DAYS})
     where org_id = ${orgId} and project_id = ${projectId} and revoked_at is null
  `);
}

/** Deletes chunks past their retention date and chunks from inactive embedding versions. */
export async function purgeKnowledge(db: Db, active: { model: string; version: number }): Promise<number> {
  const { rowCount } = await db.execute(sql`
    delete from document_chunks
     where retain_until <= now()
        or embedding_model <> ${active.model} or embedding_version <> ${active.version}
  `);
  return rowCount ?? 0;
}
