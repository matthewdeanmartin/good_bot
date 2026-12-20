-- Refund only uncompleted tickets issued outside the retention window.
UPDATE follow_candidates SET ticket=NULL,day=NULL
WHERE ticket IS NOT NULL AND verdict IS NULL AND last_touch<unixepoch()-7776000;
ALTER TABLE follow_candidates ADD COLUMN screening TEXT;
ALTER TABLE follow_candidates ADD COLUMN checked INTEGER;
ALTER TABLE follow_candidates ADD COLUMN score INTEGER DEFAULT 0;
ALTER TABLE follow_candidates ADD COLUMN metrics TEXT;
ALTER TABLE follow_candidates ADD COLUMN preference TEXT;
ALTER TABLE follow_candidates ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
CREATE TABLE discovery_settings (
 owner TEXT NOT NULL, account TEXT NOT NULL, settings TEXT NOT NULL,
 PRIMARY KEY(owner,account)
);
-- The empty account key holds the owner's defaults.
CREATE TRIGGER discovery_purge AFTER DELETE ON owned_accounts BEGIN
 DELETE FROM discovery_settings WHERE owner=old.owner AND account=old.id;
END;
CREATE VIEW discovery_pool AS
 SELECT c.*,a.label,a.instance,coalesce(s.settings,d.settings,'{}') AS rules
 FROM follow_candidates c JOIN owned_accounts a ON c.account=a.id AND c.owner=a.owner
 LEFT JOIN discovery_settings s ON s.owner=c.owner AND s.account=c.account
 LEFT JOIN discovery_settings d ON d.owner=c.owner AND d.account=''
 WHERE a.status='active' AND a.discovery=1;
INSERT INTO schema_version VALUES(11,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'people discovery screening');
