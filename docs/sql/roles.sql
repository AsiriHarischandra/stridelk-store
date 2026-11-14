-- StrideLK database roles (template). NO PASSWORDS ARE STORED IN THIS FILE.
--
-- Run once per Neon branch/project, connected as neondb_owner in the Neon SQL Editor.
-- Create these roles WITH SQL (not in the Neon Console): Console-created roles become
-- members of neon_superuser (which includes pg_write_all_data).
--
-- Before running: replace each REPLACE_WITH_GENERATED_PASSWORD with a long random value
-- generated just for this role (Neon requires high-entropy passwords for SQL-created roles).
-- Store the resulting connection URLs only where docs/db-runbook.md says. Never commit them.

-- Runtime role for the website (Vercel). No DELETE except carts, no TRUNCATE, owns nothing.
CREATE ROLE stridelk_app WITH LOGIN PASSWORD 'REPLACE_WITH_GENERATED_PASSWORD';

-- Read-only role for backups (pg_dump), the deploy migration gate, and inspection.
CREATE ROLE stridelk_readonly WITH LOGIN PASSWORD 'REPLACE_WITH_GENERATED_PASSWORD';

GRANT CONNECT ON DATABASE neondb TO stridelk_app, stridelk_readonly;
GRANT USAGE ON SCHEMA public TO stridelk_app, stridelk_readonly;

-- Default permissions for tables/sequences that migrations (run as neondb_owner) will create.
-- Set BEFORE the first migration so stridelk_readonly can read _prisma_migrations immediately.
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE ON TABLES TO stridelk_app;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO stridelk_app;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT SELECT ON TABLES TO stridelk_readonly;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT SELECT ON SEQUENCES TO stridelk_readonly;

-- Order: roles.sql (this file) -> apply migrations -> docs/sql/grants.sql -> deploy.
