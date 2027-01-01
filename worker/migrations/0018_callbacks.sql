-- Timed polling needs a callback that can wake the agent, and stays inside the owner's day.
CREATE TABLE polling_settings (
 owner TEXT PRIMARY KEY, timezone TEXT NOT NULL,
 start_hour INTEGER NOT NULL CHECK(start_hour BETWEEN 0 AND 23),
 end_hour INTEGER NOT NULL CHECK(end_hour BETWEEN 1 AND 24 AND end_hour!=start_hour)
);

-- MCP Events webhook subscriptions. Revoking the grant forgets the callback.
CREATE TABLE event_subscriptions (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL,
 grant_id TEXT NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE,
 name TEXT NOT NULL, url TEXT NOT NULL,
 secret TEXT NOT NULL, previous_secret TEXT, previous_until INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL, verified_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
 item_seen INTEGER NOT NULL, hit_seen INTEGER NOT NULL,
 pending TEXT, attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0,
 last_at INTEGER, last_result TEXT
);
CREATE INDEX event_grant ON event_subscriptions(grant_id);
INSERT INTO schema_version VALUES(18,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'polling hours and event callbacks');
