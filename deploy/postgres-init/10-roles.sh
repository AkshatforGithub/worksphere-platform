#!/bin/sh
# Runs once, when the database volume is first created (docker-entrypoint-initdb.d).
# Least-privilege roles for the services. The owner role (POSTGRES_USER) runs
# migrations and the seed; the services never use it.
#   worksphere_app        API and worker: read and write rows. No TRUNCATE (it would
#                         bypass the append-only audit trigger), no DDL.
#   worksphere_analytics  analytics service: SELECT only.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v app_pw="$APP_DB_PASSWORD" -v analytics_pw="$ANALYTICS_DB_PASSWORD" -v owner="$POSTGRES_USER" <<'SQL'
CREATE ROLE worksphere_app LOGIN PASSWORD :'app_pw';
CREATE ROLE worksphere_analytics LOGIN PASSWORD :'analytics_pw';
GRANT USAGE ON SCHEMA public TO worksphere_app, worksphere_analytics;
-- Tables are created later by migrations, as the owner; these apply to them.
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO worksphere_app;
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO worksphere_app;
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public GRANT SELECT ON TABLES TO worksphere_analytics;
-- Analytics queries can never run long enough to hurt the API.
ALTER ROLE worksphere_analytics SET statement_timeout = '10s';
ALTER ROLE worksphere_analytics SET default_transaction_read_only = on;
SQL
