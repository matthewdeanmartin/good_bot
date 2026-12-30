-- Collection is shared. Reading progress belongs to one MCP grant.
CREATE TABLE reply_events (
  owner TEXT NOT NULL, account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
  status_id TEXT NOT NULL, peer TEXT NOT NULL, incoming INTEGER NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(owner,account,status_id)
);
CREATE INDEX replies_by_peer ON reply_events(owner,account,peer,at);
CREATE INDEX replies_age ON reply_events(at);
CREATE TABLE reading_peers (
  owner TEXT NOT NULL, account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
  peer TEXT NOT NULL, mutual INTEGER NOT NULL, checked INTEGER NOT NULL, visited INTEGER,
  PRIMARY KEY(owner,account,peer)
);
CREATE TABLE reading_sync (
  owner TEXT NOT NULL, account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT '{}', lease INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(owner,account)
);
CREATE TABLE reading_budget (
  owner TEXT PRIMARY KEY, day INTEGER NOT NULL, calls INTEGER NOT NULL, targeted INTEGER NOT NULL
);
-- No post bodies. Recheck visibility, edits and filters when paging.
CREATE TABLE reading_posts (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  owner TEXT NOT NULL, account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
  source TEXT NOT NULL, status_id TEXT NOT NULL, uri TEXT NOT NULL, peer TEXT NOT NULL,
  person TEXT NOT NULL, at INTEGER NOT NULL, UNIQUE(owner,account,source,uri)
);
CREATE INDEX reading_feed ON reading_posts(owner,source,at);
CREATE INDEX reading_age ON reading_posts(at);
CREATE TABLE reading_pages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, reader TEXT NOT NULL,
  source TEXT NOT NULL, entries TEXT NOT NULL, issued INTEGER NOT NULL
);
CREATE INDEX reading_pages_age ON reading_pages(issued);
CREATE TABLE reading_seen (
  owner TEXT NOT NULL, reader TEXT NOT NULL, source TEXT NOT NULL, uri TEXT NOT NULL,
  at INTEGER NOT NULL, PRIMARY KEY(owner,reader,source,uri)
);
CREATE INDEX reading_seen_age ON reading_seen(at);
INSERT INTO schema_version VALUES(15,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'reading progress and reciprocal replies');
