-- Sprint 02: owner sessions, owned accounts, audit log.
--
-- Single owner (README D1): `owner` is the constant 'owner'. Rows are still keyed
-- by it so a second tenant would be a migration, not a rewrite.
-- Mastodon IDs are TEXT, never INTEGER.

-- Owner UI sessions. Only a SHA-256 of the bearer token is stored.
CREATE TABLE owner_sessions (
  token_hash   TEXT    PRIMARY KEY,
  owner        TEXT    NOT NULL,
  handle       TEXT    NOT NULL,   -- which owner account signed in
  created_at   INTEGER NOT NULL,   -- unix seconds
  last_seen_at INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL    -- hard maximum lifetime
);

CREATE TABLE owned_accounts (
  id                   TEXT    PRIMARY KEY,
  owner                TEXT    NOT NULL,
  instance             TEXT    NOT NULL,   -- host[:port], lowercase
  account_id           TEXT    NOT NULL,   -- Mastodon ID on `instance`
  handle               TEXT    NOT NULL,   -- username@instance, lowercase
  actor_uri            TEXT,
  label                TEXT    NOT NULL,
  purpose              TEXT    NOT NULL DEFAULT '',
  capabilities         TEXT    NOT NULL,   -- JSON array, see src/capabilities.ts
  scopes_granted       TEXT,               -- space-separated, NULL when unverifiable
  approver             INTEGER NOT NULL DEFAULT 0 CHECK (approver IN (0, 1)),
  -- Fail closed: the courier never touches an account until the owner opts in.
  courier_ok           INTEGER NOT NULL DEFAULT 0 CHECK (courier_ok IN (0, 1)),
  status               TEXT    NOT NULL CHECK (status IN ('active', 'revoked')),
  health               TEXT    NOT NULL DEFAULT 'ok',
  token_sealed         TEXT,               -- vault envelope; NULL once revoked
  client_id            TEXT,
  client_secret_sealed TEXT,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  last_verified_at     INTEGER,
  UNIQUE (owner, instance, account_id),
  UNIQUE (owner, label)
);

-- What happened, never with tokens or message bodies (SECURITY.md §3).
CREATE TABLE audit_log (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  at      INTEGER NOT NULL,
  owner   TEXT    NOT NULL,
  actor   TEXT    NOT NULL,   -- e.g. 'owner:me@example.social', 'system'
  action  TEXT    NOT NULL,
  target  TEXT,
  outcome TEXT    NOT NULL,
  detail  TEXT
);
CREATE INDEX audit_log_owner_at ON audit_log (owner, at);

INSERT INTO schema_version (version, applied_at, note)
VALUES (2, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'owner sessions, owned accounts, audit log');
