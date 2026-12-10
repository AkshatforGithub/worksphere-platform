"""Liveness, readiness and metrics. No authentication: they reveal nothing about tenants."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest

router = APIRouter()


@router.get("/health")
async def health() -> dict[str, str]:
    """Liveness: the process is up and serving."""
    return {"status": "ok"}


@router.get("/ready")
async def ready(request: Request) -> JSONResponse:
    """Readiness: the database answers. AI being off or down does not make the service unready."""
    state = request.app.state
    checks: dict[str, Any] = {"ai": state.settings.ai_provider if state.briefing.enabled else "off"}
    try:
        await state.repo.ping()
        checks["database"] = "ok"
    except Exception:
        checks["database"] = "unavailable"
    ok = checks["database"] == "ok"
    return JSONResponse({"status": "ready" if ok else "unavailable", "checks": checks}, status_code=200 if ok else 503)


@router.get("/metrics")
async def metrics(request: Request) -> Response:
    return Response(generate_latest(request.app.state.metrics.registry), media_type=CONTENT_TYPE_LATEST)
