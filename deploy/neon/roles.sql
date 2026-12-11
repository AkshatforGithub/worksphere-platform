-- WorkSphere on Neon: least-privilege roles for the services.
-- Run once in the Neon SQL Editor, connected to the neondb database as the owner
-- (neondb_owner by default; replace the name below if yours differs).
-- Replace both passwords first (long and random, e.g. `openssl rand -hex 24`).
-- Roles made with SQL, unlike roles made in the Neon console, are not members of
-- neon_superuser, so they get only what is granted here.
--
--   neondb_owner          migrations and the seed (MIGRATE_DATABASE_URL on Render)
--   worksphere_app        API and worker: read and write rows; no TRUNCATE (it would
--                         bypass the append-only audit trigger), no DDL
--   worksphere_analytics  analytics service: SELECT only, read-only transactions

CREATE ROLE worksphere_app LOGIN PASSWORD 'replace-with-a-long-random-password';
CREATE ROLE worksphere_analytics LOGIN PASSWORD 'replace-with-another-long-random-password';

GRANT CONNECT ON DATABASE neondb TO worksphere_app, worksphere_analytics;
GRANT USAGE ON SCHEMA public TO worksphere_app, worksphere_analytics;

-- Tables the migrations create later.
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO worksphere_app;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO worksphere_app;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public GRANT SELECT ON TABLES TO worksphere_analytics;

-- Tables that already exist (safe to run again after migrating).
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO worksphere_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO worksphere_app;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO worksphere_analytics;

ALTER ROLE worksphere_analytics SET statement_timeout = '10s';
ALTER ROLE worksphere_analytics SET default_transaction_read_only = on;
