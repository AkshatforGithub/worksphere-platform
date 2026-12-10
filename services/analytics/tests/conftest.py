"""
Tests run against a real PostgreSQL + pgvector: a database of their own
(worksphere_analytics_test), built from the API's migration files so the schema
is exactly what production has. Each test starts from the same small dataset.
"""

from __future__ import annotations

import os
import re
import time
import uuid
from collections.abc import Iterator
from datetime import date
from pathlib import Path
from typing import Any

import jwt
import psycopg
import pytest
from fastapi.testclient import TestClient
from worksphere_reports.knowledge.embeddings import LocalHashEmbedder

from worksphere_analytics.ai.providers import ChatModel, FakeChat
from worksphere_analytics.app import create_app
from worksphere_analytics.config import Settings

ADMIN_URL = os.environ.get("ANALYTICS_TEST_ADMIN_URL", "postgresql://worksphere:worksphere@127.0.0.1:5433/worksphere")
TEST_DB = "worksphere_analytics_test"
TEST_URL = re.sub(r"/[^/]+$", f"/{TEST_DB}", ADMIN_URL)
MIGRATIONS = Path(__file__).parents[3] / "apps" / "api" / "drizzle"
SECRET = "test-analytics-secret-that-is-long-enough"
AS_OF = date(2026, 11, 20)


@pytest.fixture(scope="session", autouse=True)
def database() -> Iterator[None]:
    with psycopg.connect(ADMIN_URL, autocommit=True) as admin:
        admin.execute(f"drop database if exists {TEST_DB} with (force)")
        admin.execute(f"create database {TEST_DB}")
    with psycopg.connect(TEST_URL, autocommit=True) as conn:
        for path in sorted(MIGRATIONS.glob("*.sql")):
            for statement in path.read_text().split("--> statement-breakpoint"):
                if statement.strip():
                    conn.execute(statement)  # type: ignore[call-overload]  # trusted migration files
    yield


def vec(text: str) -> str:
    return "[" + ",".join(f"{x:.8g}" for x in LocalHashEmbedder().embed([text])[0]) + "]"


def seed(conn: psycopg.Connection[Any]) -> None:
    conn.execute("truncate organizations, users restart identity cascade")
    conn.execute(
        "insert into organizations (id, name, slug) values ('org_acme', 'Acme', 'acme'), ('org_globex', 'Globex', 'globex')"
    )
    conn.execute("""insert into users (id, email, name) values
        ('u_owner', 'owner@acme.test', 'Omar Owner'), ('u_pm', 'pm@acme.test', 'Maya Manager'),
        ('u_dev', 'dev@acme.test', 'Dana Dev'), ('u_member', 'member@acme.test', 'Jay Member'),
        ('u_gowner', 'owner@globex.test', 'Grace Owner')""")
    conn.execute("""insert into memberships (org_id, user_id, role) values
        ('org_acme', 'u_owner', 'org_owner'), ('org_acme', 'u_pm', 'project_manager'), ('org_acme', 'u_dev', 'member'),
        ('org_acme', 'u_member', 'member'), ('org_globex', 'u_gowner', 'org_owner')""")
    conn.execute("""insert into projects (id, org_id, key, name, due_date, created_by) values
        ('p_web', 'org_acme', 'WEB', 'Website relaunch', '2026-12-15', 'u_pm'),
        ('p_empty', 'org_acme', 'EMP', 'Empty project', null, 'u_pm'),
        ('p_fleet', 'org_globex', 'FL', 'Fleet tracking', null, 'u_gowner')""")
    conn.execute("""insert into milestones (id, org_id, project_id, name, due_date, status) values
        ('m_alpha', 'org_acme', 'p_web', 'Alpha', '2026-11-01', 'open'),
        ('m_beta', 'org_acme', 'p_web', 'Beta', '2026-11-30', 'open'),
        ('m_ga', 'org_acme', 'p_web', 'GA', '2027-01-31', 'open')""")
    tasks = [
        # number, status, priority, assignee, due, created, updated, milestone
        (1, "done", "high", "u_dev", None, "2026-10-27T09:00Z", "2026-11-03T09:00Z", "m_alpha"),
        (2, "done", "medium", "u_dev", None, "2026-11-08T09:00Z", "2026-11-10T09:00Z", None),
        (3, "done", "low", "u_member", None, "2026-11-13T09:00Z", "2026-11-17T09:00Z", None),  # no "done" event
        (4, "in_progress", "high", "u_dev", "2026-11-10", "2026-10-01T09:00Z", "2026-11-01T09:00Z", "m_beta"),
        (5, "todo", "high", None, "2026-11-18", "2026-10-01T09:00Z", "2026-10-01T09:00Z", "m_beta"),
        (6, "todo", "medium", "u_member", "2026-11-24", "2026-10-01T09:00Z", "2026-10-01T09:00Z", "m_beta"),
        (7, "review", "low", "u_dev", "2026-12-30", "2026-10-01T09:00Z", "2026-10-01T09:00Z", "m_ga"),
        (8, "todo", "medium", None, None, "2026-10-01T09:00Z", "2026-10-01T09:00Z", "m_ga"),
        (9, "in_progress", "medium", "u_dev", None, "2026-10-01T09:00Z", "2026-11-12T09:00Z", None),  # reopened
    ]
    for n, status, priority, assignee, due, created, updated, milestone in tasks:
        conn.execute(
            """insert into tasks (id, org_id, project_id, number, title, status, priority, assignee_id, due_date, created_by, created_at, updated_at, milestone_id)
               values (%s, 'org_acme', 'p_web', %s, %s, %s, %s, %s, %s, 'u_pm', %s, %s, %s)""",
            (f"t{n}", n, f"Task {n}", status, priority, assignee, due, created, updated, milestone),
        )
    conn.execute("""insert into tasks (id, org_id, project_id, number, title, status, priority, due_date, created_by)
                    values ('g1', 'org_globex', 'p_fleet', 1, 'GPS ingest', 'todo', 'high', '2026-11-01', 'u_gowner')""")
    events = [("t1", "2026-11-03T09:00Z"), ("t2", "2026-11-10T09:00Z"), ("t9", "2026-11-05T09:00Z")]
    for i, (task, at) in enumerate(events):
        conn.execute(
            """insert into activity_events (id, org_id, project_id, task_id, actor_id, type, data, created_at)
               values (%s, 'org_acme', 'p_web', %s, 'u_dev', 'task.updated', %s, %s)""",
            (f"ev{i}", task, '{"from": {"status": "review"}, "to": {"status": "done"}}', at),
        )
    chunks = [
        (
            "org_acme",
            "p_web",
            "WEB-4",
            "WEB-4: Payment page. Blocked: waiting on the payments vendor sandbox keys.",
            "{org_owner,project_manager,member}",
            None,
        ),
        (
            "org_acme",
            "p_web",
            "WEB-5",
            "WEB-5: Cookie banner. Legal review not booked yet; nobody owns it.",
            "{org_owner,project_manager,member}",
            None,
        ),
        (
            "org_acme",
            "p_web",
            "WEB-6",
            "WEB-6: Owners only: budget overrun risk on the vendor contract.",
            "{org_owner}",
            None,
        ),
        (
            "org_acme",
            "p_web",
            "WEB-7",
            "WEB-7: Revoked note about blockers and delays.",
            "{org_owner,project_manager,member}",
            "2026-11-01T00:00Z",
        ),
        (
            "org_globex",
            "p_fleet",
            "FL-1",
            "FL-1: Globex secret blockers and overdue risks.",
            "{org_owner,project_manager,member}",
            None,
        ),
    ]
    for i, (org, project, ref, content, roles, revoked) in enumerate(chunks):
        conn.execute(
            """insert into document_chunks (id, org_id, project_id, source_type, source_id, source_ref, chunk_index, content, content_hash,
                                             embedding, embedding_model, embedding_version, allowed_roles, revoked_at)
               values (%s, %s, %s, 'task', %s, %s, 0, %s, 'h', %s::vector, 'local-hash', 1, %s, %s)""",
            (f"chk{i}", org, project, f"src{i}", ref, content, vec(content), roles, revoked),
        )


@pytest.fixture(autouse=True)
def data(database: None) -> None:
    with psycopg.connect(TEST_URL, autocommit=True) as conn:
        seed(conn)


def make_settings(**overrides: Any) -> Settings:
    base: dict[str, Any] = {
        "database_url": TEST_URL,
        "analytics_service_secret": SECRET,
        "ai_provider": "fake",
        "log_level": "warning",
    }
    return Settings(_env_file=None, **{**base, **overrides})  # type: ignore[call-arg]


def token(
    user: str = "u_pm",
    org: str = "org_acme",
    role: str = "project_manager",
    *,
    secret: str = SECRET,
    ttl: int = 60,
    aud: str = "worksphere-analytics",
    iss: str = "worksphere-api",
    **extra: Any,
) -> str:
    now = int(time.time())
    claims = {
        "sub": user,
        "orgId": org,
        "role": role,
        "iat": now,
        "exp": now + ttl,
        "aud": aud,
        "iss": iss,
        "jti": uuid.uuid4().hex,
        **extra,
    }
    return jwt.encode({k: v for k, v in claims.items() if v is not None}, secret, algorithm="HS256")


def auth(**kw: Any) -> dict[str, str]:
    return {"authorization": f"Bearer {token(**kw)}"}


@pytest.fixture
def client() -> Iterator[TestClient]:
    with TestClient(create_app(make_settings())) as c:
        yield c


def client_with(models: list[ChatModel] | None = None, **settings: Any) -> TestClient:
    return TestClient(create_app(make_settings(**settings), models=models if models is not None else [FakeChat()]))
