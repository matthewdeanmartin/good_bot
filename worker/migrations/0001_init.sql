-- good_bot schema bookkeeping.
--
-- Wrangler records applied migrations in its own d1_migrations table. This table
-- exists so /health can answer "is this database migrated, and to what?" with a
-- single cheap query. Every migration appends one row.
--
-- Real tables (owners, owned_accounts, instance_apps, audit_log) arrive in sprint 02.
CREATE TABLE schema_version (
  version    INTEGER PRIMARY KEY,
  applied_at TEXT    NOT NULL,
  note       TEXT    NOT NULL
);

INSERT INTO schema_version (version, applied_at, note)
VALUES (1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'init');
