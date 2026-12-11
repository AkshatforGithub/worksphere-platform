# syntax=docker/dockerfile:1.7
# WorkSphere analytics service (FastAPI). Build from the repository root:
#   docker build -f services/analytics/Dockerfile .

FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim AS build
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never
# The shared reports package is a path dependency.
COPY packages/worksphere-reports/pyproject.toml /app/packages/worksphere-reports/
COPY packages/worksphere-reports/src /app/packages/worksphere-reports/src
WORKDIR /app/services/analytics
COPY services/analytics/pyproject.toml services/analytics/uv.lock ./
# Dependencies first (cached), then the service itself. Installed, not editable,
# so the runtime image needs only the virtualenv.
RUN --mount=type=cache,target=/root/.cache/uv uv sync --frozen --no-dev --no-editable --no-install-project
COPY services/analytics/src ./src
RUN --mount=type=cache,target=/root/.cache/uv uv sync --frozen --no-dev --no-editable

FROM python:3.12-slim-bookworm AS runtime
RUN useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin app
# Same path as in the build stage: scripts in the venv point at it.
COPY --from=build /app/services/analytics/.venv /app/services/analytics/.venv
ENV PATH=/app/services/analytics/.venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PORT=8100
WORKDIR /app/services/analytics
USER app
EXPOSE 8100
HEALTHCHECK --interval=15s --timeout=3s --start-period=15s --retries=3 \
  CMD python -c "import os,urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/health' % os.environ.get('PORT','8100'), timeout=2)"
CMD ["worksphere-analytics"]
