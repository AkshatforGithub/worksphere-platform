"""FastAPI application factory. Dependencies can be swapped for tests (models, retriever, pool)."""

from __future__ import annotations

import logging
import re
import time
import uuid
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from typing import Any

import httpx
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from psycopg import OperationalError
from psycopg_pool import PoolTimeout

from . import __version__
from .ai.briefing import BriefingService
from .ai.limits import ConcurrencyGate, RateLimiter
from .ai.providers import ChatModel, FakeChat, OpenAICompatibleChat
from .ai.retriever import PgVectorRetriever, Retriever
from .config import Settings
from .db import create_pool
from .errors import ServiceError
from .logs import request_id, setup_logging
from .metrics import Metrics
from .repository import Pool, Repository
from .routers import ops, projects

log = logging.getLogger("worksphere.analytics")
REQUEST_ID = re.compile(r"^[A-Za-z0-9._-]{8,64}$")


def build_models(settings: Settings, client: httpx.AsyncClient) -> list[ChatModel]:
    if settings.ai_provider == "fake":
        return [FakeChat()]
    if (
        settings.ai_provider != "openai-compatible"
        or not settings.ai_model
        or not settings.ai_api_key.get_secret_value()
    ):
        return []
    names = [settings.ai_model] + (
        [settings.ai_fallback_model]
        if settings.ai_fallback_model and settings.ai_fallback_model != settings.ai_model
        else []
    )
    return [
        OpenAICompatibleChat(
            client,
            base_url=settings.ai_base_url,
            api_key=settings.ai_api_key.get_secret_value(),
            model=name,
            timeout=settings.ai_timeout_seconds,
            max_retries=settings.ai_max_retries,
        )
        for name in names
    ]


def create_app(
    settings: Settings,
    *,
    models: Sequence[ChatModel] | None = None,
    retriever: Retriever | None = None,
    pool: Pool | None = None,
) -> FastAPI:
    setup_logging(settings.log_level)
    metrics = Metrics()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        db_pool = pool or create_pool(settings)
        # Don't wait for the database: the service starts, /ready reports it, queries fail with 503.
        await db_pool.open(wait=False)
        async with httpx.AsyncClient() as client:
            chosen = list(models) if models is not None else build_models(settings, client)
            app.state.repo = Repository(db_pool)
            app.state.briefing = BriefingService(
                models=chosen,
                retriever=retriever
                or PgVectorRetriever(db_pool, model=settings.embedding_model, version=settings.embedding_version),
                limiter=RateLimiter(settings.ai_rate_limit_per_minute),
                gate=ConcurrencyGate(settings.ai_max_concurrency, settings.ai_queue_wait_seconds),
                metrics=metrics,
                enabled=settings.ai_provider != "off" and bool(chosen),
                max_output_tokens=settings.ai_max_output_tokens,
                retrieval_k=settings.retrieval_k,
            )
            log.info(
                "analytics service started",
                extra={"ai": settings.ai_provider, "models": [m.name for m in chosen], "version": __version__},
            )
            try:
                yield
            finally:
                if pool is None:
                    await db_pool.close()
                log.info("analytics service stopped")

    app = FastAPI(
        title="WorkSphere analytics",
        version=__version__,
        lifespan=lifespan,
        description="Project health, cycle time, workload, delivery forecasts and AI briefings. Called by the WorkSphere API only.",
    )
    app.state.settings = settings
    app.state.metrics = metrics

    def error(
        status: int, code: str, message: str, details: Any = None, headers: dict[str, str] | None = None
    ) -> JSONResponse:
        body: dict[str, Any] = {"code": code, "message": message, "requestId": request_id.get()}
        if details:
            body["details"] = details
        return JSONResponse({"error": body}, status_code=status, headers=headers)

    @app.exception_handler(ServiceError)
    async def on_service_error(_: Request, err: ServiceError) -> JSONResponse:
        return error(
            err.status,
            err.code,
            err.message,
            err.details,
            {"retry-after": str(err.retry_after)} if err.retry_after else None,
        )

    @app.exception_handler(RequestValidationError)
    async def on_invalid(_: Request, err: RequestValidationError) -> JSONResponse:
        details: dict[str, str] = {}
        for e in err.errors():
            field = ".".join(str(p) for p in e["loc"][1:]) or str(e["loc"][0])
            details.setdefault(field, e["msg"])
        return error(400, "VALIDATION", "Some fields are invalid.", details)

    @app.exception_handler(OperationalError)
    @app.exception_handler(PoolTimeout)
    async def on_db_down(_: Request, err: Exception) -> JSONResponse:
        log.error("database unavailable", extra={"error": type(err).__name__})
        return error(503, "UNAVAILABLE", "Analytics data is temporarily unavailable", headers={"retry-after": "5"})

    @app.exception_handler(Exception)
    async def on_unexpected(_: Request, err: Exception) -> JSONResponse:
        log.exception("unhandled error")
        return error(500, "INTERNAL", "Something went wrong")

    @app.middleware("http")
    async def request_context(request: Request, call_next: Any) -> Any:
        incoming = request.headers.get("x-request-id", "")
        rid = incoming if REQUEST_ID.match(incoming) else str(uuid.uuid4())
        token = request_id.set(rid)
        started = time.monotonic()
        status = 500
        try:
            response = await call_next(request)
            status = response.status_code
            response.headers["x-request-id"] = rid
            return response
        finally:
            route = request.scope.get("route")
            template = getattr(route, "path", "unmatched")
            seconds = time.monotonic() - started
            metrics.requests.labels(route=template, method=request.method, status=str(status)).observe(seconds)
            if template not in ("/health", "/metrics"):
                log.info(
                    "request",
                    extra={"method": request.method, "route": template, "status": status, "ms": round(seconds * 1000)},
                )
            request_id.reset(token)

    app.include_router(ops.router)
    app.include_router(projects.router)
    return app


def main() -> None:
    import uvicorn

    settings = Settings()  # values come from the environment
    uvicorn.run(create_app(settings), host="0.0.0.0", port=settings.port, log_config=None, timeout_graceful_shutdown=10)
