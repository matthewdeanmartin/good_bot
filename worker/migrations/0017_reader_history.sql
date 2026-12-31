ALTER TABLE owned_accounts ADD COLUMN reading_history INTEGER NOT NULL DEFAULT 0 CHECK(reading_history IN (0,1));
ALTER TABLE couriers ADD COLUMN last_ready_at INTEGER;
ALTER TABLE couriers ADD COLUMN suspension_reason TEXT;

-- Only returned post references, never post text. Forget them on opt-out or revocation.
CREATE TABLE surfaced_posts (
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 grant_id TEXT NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE,
 account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
 ref TEXT NOT NULL REFERENCES mcp_refs(ref) ON DELETE CASCADE,
 at INTEGER NOT NULL, UNIQUE(grant_id,ref)
);
CREATE INDEX surfaced_account ON surfaced_posts(account,grant_id,seq DESC);
CREATE INDEX surfaced_age ON surfaced_posts(at);
CREATE TRIGGER clear_surfaced AFTER UPDATE OF reading_history,status ON owned_accounts
WHEN NEW.reading_history=0 OR NEW.status!='active' BEGIN
 DELETE FROM surfaced_posts WHERE account=NEW.id;
END;
CREATE TRIGGER limit_surfaced AFTER INSERT ON surfaced_posts BEGIN
 DELETE FROM surfaced_posts WHERE account=NEW.account AND grant_id=NEW.grant_id AND seq <=
 (SELECT seq FROM surfaced_posts WHERE account=NEW.account AND grant_id=NEW.grant_id ORDER BY seq DESC LIMIT 1 OFFSET 200);
END;

CREATE TABLE watched_threads (
 id INTEGER PRIMARY KEY AUTOINCREMENT, grant_id TEXT NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE,
 account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
 ref TEXT NOT NULL REFERENCES mcp_refs(ref) ON DELETE CASCADE, since INTEGER NOT NULL,
 root_id TEXT NOT NULL, label TEXT, baseline TEXT NOT NULL, UNIQUE(grant_id,ref)
);
CREATE TABLE thread_seen (
 watch INTEGER NOT NULL REFERENCES watched_threads(id) ON DELETE CASCADE,
 status TEXT NOT NULL, PRIMARY KEY(watch,status)
);
CREATE TABLE thread_pages (
 id INTEGER PRIMARY KEY AUTOINCREMENT, watch INTEGER NOT NULL REFERENCES watched_threads(id) ON DELETE CASCADE,
 statuses TEXT NOT NULL, issued INTEGER NOT NULL, UNIQUE(watch,statuses)
);
CREATE INDEX thread_pages_age ON thread_pages(issued);
CREATE TRIGGER clear_thread_watches AFTER UPDATE OF status ON owned_accounts
WHEN NEW.status!='active' BEGIN DELETE FROM watched_threads WHERE account=NEW.id; END;
INSERT INTO schema_version VALUES(17,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'reader history and courier diagnostics');
