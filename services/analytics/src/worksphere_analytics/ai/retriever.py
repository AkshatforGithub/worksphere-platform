"""
Evidence for briefings: the same chunks the assistant searches (document_chunks,
pgvector), with the same filters: organization, project, the caller's role,
retention, revocation and the embedding model/version the chunks were made with.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

from worksphere_reports.knowledge.embeddings import LocalHashEmbedder

from ..auth import Caller
from ..repository import Pool


@dataclass(frozen=True, slots=True)
class Evidence:
    ref: str
    source_type: str
    content: str
    score: float


class Retriever(Protocol):
    async def search(self, caller: Caller, project_id: str, query: str, k: int) -> list[Evidence]: ...


class PgVectorRetriever:
    def __init__(self, pool: Pool, *, model: str, version: int) -> None:
        if model != "local-hash":
            raise ValueError("only the local-hash embedder is available to this service")
        self.pool = pool
        self.model = model
        self.version = version
        self.embedder = LocalHashEmbedder(version=version)

    async def search(self, caller: Caller, project_id: str, query: str, k: int) -> list[Evidence]:
        vector = "[" + ",".join(f"{x:.8g}" for x in self.embedder.embed([query])[0]) + "]"
        sql = """
            select source_ref, source_type, content, 1 - (embedding <=> %(q)s::vector) as score
              from document_chunks
             where org_id = %(org)s and project_id = %(project)s and %(role)s = any(allowed_roles)
               and revoked_at is null and (retain_until is null or retain_until > now())
               and embedding_model = %(model)s and embedding_version = %(version)s
             order by embedding <=> %(q)s::vector
             limit %(k)s
        """
        async with self.pool.connection() as conn, conn.transaction():
            # Keep scanning the HNSW index until enough rows pass the filters.
            await conn.execute("set local hnsw.iterative_scan = relaxed_order")
            cur = await conn.execute(
                sql,
                {
                    "q": vector,
                    "org": caller.org_id,
                    "project": project_id,
                    "role": caller.role,
                    "model": self.model,
                    "version": self.version,
                    "k": k,
                },
            )
            rows = await cur.fetchall()
        return [Evidence(r["source_ref"], r["source_type"], r["content"], round(float(r["score"]), 4)) for r in rows]


class NoRetriever:
    """Used when retrieval is switched off; briefings then rest on computed facts alone."""

    async def search(self, caller: Caller, project_id: str, query: str, k: int) -> list[Evidence]:
        return []
