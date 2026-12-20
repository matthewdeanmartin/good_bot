ALTER TABLE mcp_grants ADD COLUMN role TEXT NOT NULL DEFAULT 'look'
  CHECK (role IN ('look','secretary','courier'));
INSERT INTO schema_version VALUES(8,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'owner-managed Dot roles');
