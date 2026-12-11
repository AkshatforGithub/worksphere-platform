# syntax=docker/dockerfile:1.7
# WorkSphere API and worker: one image, two commands.
#   api:    node dist/index.js   (default)
#   worker: node dist/worker.js
#   migrate/seed: node dist/db/migrate.js, node dist/db/seed.js
#   hosted, one instance: ./start-hosted.sh (migrate, then the API with the worker inside)
# Build from the repository root: docker build -f apps/api/Dockerfile .

FROM node:25-alpine AS base
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

# Everything needed to compile.
FROM base AS build
RUN --mount=type=cache,target=/root/.npm npm ci -w api --no-audit --no-fund
COPY apps/api/tsconfig.json apps/api/tsconfig.build.json apps/api/
COPY apps/api/src apps/api/src
RUN npm run build -w api

# Runtime dependencies only.
FROM base AS prod-deps
RUN --mount=type=cache,target=/root/.npm npm ci -w api --omit=dev --no-audit --no-fund

FROM node:25-alpine AS runtime
ENV NODE_ENV=production \
    PORT=4000 \
    STORAGE_LOCAL_DIR=/data/uploads
WORKDIR /app
# Code stays owned by root and read-only for the app user; only the upload
# directory (a volume in compose) is writable.
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY apps/api/package.json ./apps/api/
COPY apps/api/drizzle ./apps/api/drizzle
COPY --chmod=755 apps/api/start-hosted.sh ./apps/api/
RUN mkdir -p /data/uploads && chown node:node /data/uploads
WORKDIR /app/apps/api
USER node
EXPOSE 4000
# The worker image overrides this with its own check (WORKER_HEALTH_PORT).
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/index.js"]
