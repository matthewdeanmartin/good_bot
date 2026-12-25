-- Watches belong to one owned account. `ref` is an mcp_refs key of kind
-- 'watch', so the account binding is checked like any other source ref.
CREATE TABLE watches (
  ref TEXT PRIMARY KEY, owner TEXT NOT NULL, account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('tag','query','account')),
  term TEXT NOT NULL, remote_id TEXT, note TEXT, created_at INTEGER NOT NULL,
  next_at INTEGER NOT NULL DEFAULT 0, checked_at INTEGER, problem TEXT
);
CREATE INDEX watches_due ON watches(owner,account,next_at);
-- One row per post for the owner, whichever watch or account saw it first.
CREATE TABLE watch_hits (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  owner TEXT NOT NULL, account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
  watch TEXT NOT NULL REFERENCES watches(ref) ON DELETE CASCADE,
  uri TEXT NOT NULL, status_id TEXT NOT NULL, at INTEGER NOT NULL, found_at INTEGER NOT NULL,
  reply INTEGER NOT NULL, bot INTEGER NOT NULL, author TEXT NOT NULL, permalink TEXT,
  cw TEXT, withheld TEXT, snippet TEXT, acked_at INTEGER,
  UNIQUE(owner,uri)
);
CREATE INDEX hits_watch ON watch_hits(watch,seq);
CREATE INDEX hits_account ON watch_hits(owner,account,seq);
CREATE INDEX hits_pending ON watch_hits(owner,watch) WHERE acked_at IS NULL;
CREATE INDEX hits_age ON watch_hits(found_at);
CREATE TABLE shift_watches (
  packet TEXT NOT NULL REFERENCES shift_packets(id) ON DELETE CASCADE,
  watch TEXT NOT NULL REFERENCES watches(ref) ON DELETE CASCADE,
  through INTEGER NOT NULL, ordinal INTEGER NOT NULL, projection TEXT NOT NULL,
  PRIMARY KEY(packet,watch)
);
CREATE INDEX items_status ON items(owner,account,status_id);
INSERT INTO schema_version VALUES(14,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'watches');
