-- The account tools use when an agent names none.
ALTER TABLE owned_accounts ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0;
-- Which received message a reply answered, so the inbox can say so.
ALTER TABLE deliveries ADD COLUMN parent TEXT;
CREATE INDEX IF NOT EXISTS audit_age ON audit_log(at);
-- Write permissions were offered for a feature that was never built.
UPDATE owned_accounts SET capabilities='[]';
INSERT INTO schema_version VALUES(20,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'default account, answered messages and log retention');
