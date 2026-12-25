-- One ordered candidate list per first-page request, so later pages neither
-- reshuffle nor scan the feed again. IDs, scores and reasons only. No post text.
CREATE TABLE snapshots (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  owner TEXT NOT NULL, account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
  scope TEXT NOT NULL, created_at INTEGER NOT NULL,
  entries TEXT NOT NULL, coverage TEXT NOT NULL
);
CREATE INDEX snapshots_scope ON snapshots(owner,account,scope,created_at);
CREATE INDEX snapshots_age ON snapshots(created_at);
INSERT INTO schema_version VALUES(13,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'ranked feed snapshots');
