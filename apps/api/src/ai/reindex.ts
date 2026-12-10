/**
 * Re-indexes every active project for the configured embedder, then removes
 * expired chunks and chunks from other embedding versions. Run after changing
 * EMBEDDING_MODEL or EMBEDDING_VERSION:  npm run ai:reindex
 * (A background worker takes this over in Assessment 07.)
 */
import { isNull } from "drizzle-orm";
import { loadConfig } from "../config.js";
import { createDb } from "../db/client.js";
import { projects } from "../db/schema.js";
import { embedderFromConfig } from "./embeddings.js";
import { indexProject, purgeKnowledge } from "./knowledge.js";

const config = loadConfig();
const embedder = embedderFromConfig(config);
const { db, pool } = createDb(config.DATABASE_URL);
try {
  const active = await db.select({ id: projects.id, orgId: projects.orgId, key: projects.key }).from(projects).where(isNull(projects.archivedAt));
  for (const p of active) {
    const result = await indexProject(db, embedder, p.orgId, p.id);
    console.log(`${p.key}: ${result.embeddedSources} embedded, ${result.removedSources} removed, ${result.unchanged} unchanged`);
  }
  console.log(`purged ${await purgeKnowledge(db, embedder)} old chunks (active: ${embedder.model} v${embedder.version})`);
} finally {
  await pool.end();
}
