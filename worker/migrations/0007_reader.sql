ALTER TABLE owned_accounts ADD COLUMN secondary_attention INTEGER NOT NULL DEFAULT 0 CHECK(secondary_attention IN (0,1));
ALTER TABLE owned_accounts ADD COLUMN discovery INTEGER NOT NULL DEFAULT 0 CHECK(discovery IN (0,1));
CREATE TABLE reader_decisions (
  owner TEXT NOT NULL, account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('pass','seen')), ref TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(owner,account,kind,ref)
);
INSERT INTO schema_version VALUES(7,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'reader preferences and review decisions');
