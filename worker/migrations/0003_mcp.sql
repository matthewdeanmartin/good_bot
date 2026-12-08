CREATE TABLE mcp_grants (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, audience TEXT NOT NULL, redirect_uri TEXT NOT NULL,
  code_hash TEXT UNIQUE, challenge TEXT NOT NULL, expires_at INTEGER NOT NULL,
  access_hash TEXT UNIQUE, access_until INTEGER, refresh_hash TEXT UNIQUE,
  created_at INTEGER NOT NULL, calls INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE mcp_refs (
  ref TEXT PRIMARY KEY, owner TEXT NOT NULL, account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
  instance TEXT NOT NULL, kind TEXT NOT NULL, remote_id TEXT NOT NULL,
  UNIQUE(owner, account, instance, kind, remote_id)
);
CREATE TABLE owner_control (owner TEXT PRIMARY KEY, paused INTEGER NOT NULL CHECK(paused IN (0,1)));
INSERT INTO schema_version VALUES (3, strftime('%Y-%m-%dT%H:%M:%SZ','now'), 'MCP grants, account-scoped refs and pause state');
