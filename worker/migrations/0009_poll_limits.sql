ALTER TABLE cursors ADD COLUMN page_size INTEGER NOT NULL DEFAULT 10 CHECK(page_size BETWEEN 1 AND 40);
ALTER TABLE cursors ADD COLUMN grow_after INTEGER NOT NULL DEFAULT 0;
INSERT INTO schema_version VALUES(9,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'adaptive polling per account and stream');
