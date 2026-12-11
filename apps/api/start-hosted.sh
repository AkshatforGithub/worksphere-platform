#!/bin/sh
# Start command for hosting with a single instance and no pre-deploy step
# (Render's free plan): apply migrations as the database owner, then start the
# API, which also runs the worker when WORKER_IN_PROCESS=true.
set -eu

# Render gives the Key Value host and port, not a URL.
if [ -z "${REDIS_URL:-}" ] && [ -n "${REDIS_HOST:-}" ]; then
  export REDIS_URL="redis://${REDIS_HOST}:${REDIS_PORT:-6379}"
fi
# Links in signed uploads and calendar feeds point at this service's own address.
if [ -z "${PUBLIC_API_URL:-}" ] && [ -n "${RENDER_EXTERNAL_URL:-}" ]; then
  export PUBLIC_API_URL="$RENDER_EXTERNAL_URL"
fi
# Migrations need the owner role; the API itself runs with a role that can't change the schema.
if [ -n "${MIGRATE_DATABASE_URL:-}" ]; then
  DATABASE_URL="$MIGRATE_DATABASE_URL" node dist/db/migrate.js
fi
unset MIGRATE_DATABASE_URL
exec node dist/index.js
