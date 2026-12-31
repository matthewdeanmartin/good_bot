-- Older approvals can be upgraded only after their full contact list still matches.
ALTER TABLE couriers ADD COLUMN trust_pins TEXT;
INSERT INTO schema_version VALUES(16,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'owned courier recipients');
