-- Existing grants were issued to the original public client.
ALTER TABLE mcp_grants ADD COLUMN client_id TEXT NOT NULL DEFAULT 'good_bot_dot';
INSERT INTO schema_version VALUES(12,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'registered MCP clients');
