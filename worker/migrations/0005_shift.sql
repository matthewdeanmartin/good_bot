CREATE TABLE shift_packets (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, created_at INTEGER NOT NULL,
 closed_at INTEGER, more INTEGER NOT NULL, wake TEXT NOT NULL, omitted INTEGER NOT NULL
);
CREATE UNIQUE INDEX shift_open ON shift_packets(owner) WHERE closed_at IS NULL;
CREATE TABLE shift_accounts (
 packet TEXT NOT NULL REFERENCES shift_packets(id) ON DELETE CASCADE,
 account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
 label TEXT NOT NULL, counts TEXT NOT NULL, ordinal INTEGER NOT NULL, shown INTEGER NOT NULL, PRIMARY KEY(packet,account)
);
CREATE TABLE shift_rows (
 packet TEXT NOT NULL REFERENCES shift_packets(id) ON DELETE CASCADE,
 account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
 ref TEXT NOT NULL REFERENCES items(ref) ON DELETE CASCADE, quantity INTEGER NOT NULL,
 ordinal INTEGER NOT NULL, projection TEXT NOT NULL, PRIMARY KEY(packet,ref)
);
ALTER TABLE items ADD COLUMN parent_id TEXT;
ALTER TABLE items ADD COLUMN review TEXT;
CREATE INDEX items_pending ON items(owner,account,bucket,received_at) WHERE acked_at IS NULL;
CREATE INDEX items_thread ON items(owner,account,parent_id);
INSERT INTO schema_version VALUES(5,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'secretary shift packets');
