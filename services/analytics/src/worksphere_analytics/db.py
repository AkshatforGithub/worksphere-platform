"""
Database access. PostgreSQL stays the system of record, owned by the Express
API; this service only reads. Every connection is opened read-only with a
statement timeout, so a bug here cannot change data or hold locks for long.
Production should also give it a role with SELECT only (see the docs).
"""

from __future__ import annotations

from psycopg import AsyncConnection
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

from .config import Settings


def create_pool(settings: Settings) -> AsyncConnectionPool[AsyncConnection[dict[str, object]]]:
    async def configure(conn: AsyncConnection[dict[str, object]]) -> None:
        await conn.set_autocommit(True)
        # Session-level, so it also covers autocommit statements.
        await conn.execute("set default_transaction_read_only = on")
        await conn.execute(f"set statement_timeout = {int(settings.db_statement_timeout_ms)}")

    return AsyncConnectionPool(
        settings.database_url,
        min_size=1,
        max_size=settings.db_pool_max,
        kwargs={"row_factory": dict_row},
        configure=configure,
        open=False,
        timeout=5,
        name="analytics",
    )
