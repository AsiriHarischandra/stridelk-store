-- StrideLK table permissions (template). Safe to run more than once.
-- Run as neondb_owner AFTER migrations have been applied (the tables must exist).
-- Re-run after any migration that adds a table which the app must DELETE from,
-- and add that table to the DELETE grant below in the same pull request.

BEGIN;

-- ---------- stridelk_app (runtime) ----------
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO stridelk_app;
-- Remove any broader rights first, then allow DELETE only where the app needs it.
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM stridelk_app;
GRANT DELETE ON TABLE "Cart", "CartItem" TO stridelk_app;
-- Migration history is read-only for the app.
REVOKE INSERT, UPDATE, DELETE ON TABLE "_prisma_migrations" FROM stridelk_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO stridelk_app;

-- ---------- stridelk_readonly ----------
GRANT SELECT ON ALL TABLES IN SCHEMA public TO stridelk_readonly;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO stridelk_readonly;

-- Schema access and default permissions for future tables are set in docs/sql/roles.sql.

COMMIT;

-- ---------- Read-only verification (expected result in the comment) ----------
SELECT has_table_privilege('stridelk_app', '"Order"', 'DELETE')               AS app_delete_order;        -- false
SELECT has_table_privilege('stridelk_app', '"WebhookEvent"', 'DELETE')        AS app_delete_webhooks;     -- false
SELECT has_table_privilege('stridelk_app', '"Cart"', 'DELETE')                AS app_delete_cart;         -- true
SELECT has_table_privilege('stridelk_app', '"CartItem"', 'DELETE')            AS app_delete_cart_item;    -- true
SELECT has_table_privilege('stridelk_app', '"Order"', 'TRUNCATE')             AS app_truncate_order;      -- false
SELECT has_table_privilege('stridelk_app', '"_prisma_migrations"', 'INSERT')  AS app_write_migrations;    -- false
SELECT has_table_privilege('stridelk_app', '"Order"', 'INSERT')               AS app_insert_order;        -- true
SELECT has_table_privilege('stridelk_readonly', '"Order"', 'SELECT')          AS ro_select_order;         -- true
SELECT has_table_privilege('stridelk_readonly', '"Order"', 'UPDATE')          AS ro_update_order;         -- false
SELECT has_table_privilege('stridelk_readonly', '"_prisma_migrations"', 'SELECT') AS ro_select_migrations; -- true
SELECT pg_has_role('stridelk_app', 'neon_superuser', 'member')                AS app_is_neon_superuser;   -- false
SELECT pg_has_role('stridelk_readonly', 'neon_superuser', 'member')           AS ro_is_neon_superuser;    -- false
