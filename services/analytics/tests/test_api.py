"""HTTP behaviour: service auth, tenant scoping, validation, the read-only database and failure paths."""

from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient

from worksphere_analytics.app import create_app

from .conftest import TEST_URL, auth, make_settings, token


def get(client: TestClient, path: str, **kw: Any) -> Any:
    return client.get(path, headers=auth(**kw))


def test_project_health_matches_the_worked_example(client: TestClient) -> None:
    res = get(client, "/v1/projects/p_web/health?asOf=2026-11-20")
    assert res.status_code == 200, res.text
    h = res.json()["data"]
    assert h["project"]["key"] == "WEB"
    assert {r["code"]: r["impact"] for r in h["reasons"]} == {
        "overdue": -13,
        "high_priority_overdue": -10,
        "unassigned": -5,
        "due_soon_not_started": -2,
        "forecast_late": -15,
    }
    assert (h["score"], h["status"]) == (55, "at_risk")
    assert h["counts"] == {
        "total": 9,
        "open": 6,
        "done": 3,
        "byStatus": {"todo": 3, "in_progress": 2, "review": 1, "done": 3},
        "overdue": 2,
        "dueSoon": 1,
        "unassigned": 2,
    }
    # WEB-9 moved to done and back: reopened work does not count as completed.
    assert [w["completed"] for w in h["throughput"]][-3:] == [1, 1, 1]
    assert h["forecast"] == {"completedPerWeek": 0.75, "finishDate": "2027-01-15", "projectDueDate": "2026-12-15"}
    assert [o["key"] for o in h["overdueTasks"]] == ["WEB-4", "WEB-5"]
    assert res.headers["x-request-id"]


def test_cycle_time_uses_the_activity_log_and_falls_back_to_updates(client: TestClient) -> None:
    c = get(client, "/v1/projects/p_web/cycle-time?asOf=2026-11-20").json()["data"]
    assert c["count"] == 3 and c["medianDays"] == 4.0 and c["maxDays"] == 7.0  # 7, 2 and 4 days
    assert c["byPriority"]["high"]["count"] == 1


def test_delivery_forecast_per_milestone(client: TestClient) -> None:
    d = get(client, "/v1/projects/p_web/delivery?asOf=2026-11-20").json()["data"]
    assert {m["name"]: m["state"] for m in d["milestones"]} == {"Alpha": "done", "Beta": "at_risk", "GA": "on_track"}
    assert d["onTrack"] is False


def test_workload_is_for_owners_and_managers(client: TestClient) -> None:
    res = get(client, "/v1/workload?asOf=2026-11-20")
    assert res.status_code == 200
    w = res.json()["data"]
    people = {p["userId"]: p for p in w["people"]}
    assert set(people) == {"u_owner", "u_pm", "u_dev", "u_member"}  # Globex people never appear
    assert (people["u_dev"]["open"], people["u_dev"]["overdue"], people["u_dev"]["highPriority"]) == (3, 1, 1)
    assert w["unassignedOpen"] == 2
    assert get(client, "/v1/workload", user="u_dev", role="member").status_code == 403


def test_other_organizations_projects_are_not_found(client: TestClient) -> None:
    for path in ["/v1/projects/p_fleet/health", "/v1/projects/p_fleet/delivery", "/v1/workload?projectId=p_fleet"]:
        res = get(client, path)
        assert res.status_code == 404 and res.json()["error"]["code"] == "NOT_FOUND"
    assert (
        get(client, "/v1/projects/p_web/health", user="u_gowner", org="org_globex", role="org_owner").status_code == 404
    )


@pytest.mark.parametrize(
    ("headers", "why"),
    [
        ({}, "missing"),
        ({"authorization": "Basic abc"}, "wrong scheme"),
        ({"authorization": f"Bearer {token(secret='x' * 40)}"}, "wrong secret"),
        ({"authorization": f"Bearer {token(ttl=-30)}"}, "expired"),
        ({"authorization": f"Bearer {token(ttl=3600)}"}, "lives too long"),
        ({"authorization": f"Bearer {token(aud='worksphere')}"}, "a user access token"),
        ({"authorization": f"Bearer {token(role='platform_admin')}"}, "no org role"),
        ({"authorization": f"Bearer {token(org=None)}"}, "no org"),
    ],
)
def test_service_token_is_required_and_strict(client: TestClient, headers: dict[str, str], why: str) -> None:
    res = client.get("/v1/projects/p_web/health", headers=headers)
    assert res.status_code == 401, why
    assert res.json()["error"]["code"] == "UNAUTHENTICATED"


def test_alg_none_is_rejected(client: TestClient) -> None:
    import jwt

    forged = jwt.encode(
        {
            "sub": "u_pm",
            "orgId": "org_acme",
            "role": "org_owner",
            "iat": 1,
            "exp": 9999999999,
            "aud": "worksphere-analytics",
            "iss": "worksphere-api",
            "jti": "x",
        },
        key=None,
        algorithm="none",
    )
    assert client.get("/v1/projects/p_web/health", headers={"authorization": f"Bearer {forged}"}).status_code == 401


def test_invalid_input_gets_field_errors(client: TestClient) -> None:
    for path, field in [
        ("/v1/projects/p_web/health?asOf=yesterday", "asOf"),
        ("/v1/projects/p_web/cycle-time?windowDays=3", "windowDays"),
        ("/v1/projects/p_web/health?asOf=1999-01-01", "asOf"),
        ("/v1/projects/bad%20id!/health", "project_id"),
    ]:
        res = get(client, path)
        assert res.status_code == 400, path
        body = res.json()["error"]
        assert body["code"] == "VALIDATION" and field in body["details"] and body["requestId"]
    res = client.post("/v1/projects/p_web/briefing", headers=auth(), json={"focus": "x" * 301})
    assert res.status_code == 400 and "focus" in res.json()["error"]["details"]
    assert (
        client.post("/v1/projects/p_web/briefing", headers=auth(), json={"focus": "a", "extra": 1}).status_code == 400
    )


def test_request_id_is_carried_through(client: TestClient) -> None:
    res = client.get("/v1/projects/p_web/health", headers={**auth(), "x-request-id": "req-from-express-123"})
    assert res.headers["x-request-id"] == "req-from-express-123"
    assert (
        client.get("/health", headers={"x-request-id": "bad id\nnewline"}).headers["x-request-id"] != "bad id\nnewline"
    )


def test_health_ready_and_metrics(client: TestClient) -> None:
    assert client.get("/health").json() == {"status": "ok"}
    assert client.get("/ready").json() == {"status": "ready", "checks": {"ai": "fake", "database": "ok"}}
    get(client, "/v1/projects/p_web/health")
    text = client.get("/metrics").text
    assert (
        'analytics_http_request_seconds_count{method="GET",route="/v1/projects/{project_id}/health",status="200"}'
        in text
    )


def test_database_down_means_not_ready_and_503() -> None:
    settings = make_settings(database_url="postgresql://worksphere:worksphere@127.0.0.1:1/none")
    with TestClient(create_app(settings), raise_server_exceptions=False) as c:
        ready = c.get("/ready")
        assert ready.status_code == 503 and ready.json()["checks"]["database"] == "unavailable"
        assert c.get("/health").status_code == 200  # still alive
        res = c.get("/v1/projects/p_web/health", headers=auth())
        assert (
            res.status_code == 503
            and res.json()["error"]["code"] == "UNAVAILABLE"
            and res.headers["retry-after"] == "5"
        )
        assert "Traceback" not in res.text and "psycopg" not in res.text


def test_connections_are_read_only(client: TestClient) -> None:
    async def try_write() -> str:
        async with client.app.state.repo.pool.connection() as conn:  # type: ignore[attr-defined]
            try:
                await conn.execute("update tasks set title = 'hacked' where id = 't1'")
            except psycopg.errors.ReadOnlySqlTransaction:
                return "refused"
            return "written"

    assert client.portal.call(try_write) == "refused"  # type: ignore[union-attr]
    with psycopg.connect(TEST_URL) as conn:
        assert conn.execute("select title from tasks where id = 't1'").fetchone() == ("Task 1",)


def test_tasks_created_already_done_have_no_completion_time(client: TestClient) -> None:
    with psycopg.connect(TEST_URL, autocommit=True) as conn:
        conn.execute("""insert into tasks (id, org_id, project_id, number, title, status, priority, created_by, created_at, updated_at)
                        values ('t_imported', 'org_acme', 'p_web', 50, 'Imported', 'done', 'low', 'u_pm', '2026-11-18T10:00Z', '2026-11-18T10:00Z')""")
    c = get(client, "/v1/projects/p_web/cycle-time?asOf=2026-11-20").json()["data"]
    assert c["count"] == 3  # unchanged: no zero-day cycle time invented
    h = get(client, "/v1/projects/p_web/health?asOf=2026-11-20").json()["data"]
    assert h["counts"]["done"] == 4 and h["throughput"][-1]["completed"] == 1
