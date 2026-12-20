-- Per owned account, local Mastodon IDs have meaning only on that instance.
CREATE TABLE follow_candidates (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  owner TEXT NOT NULL, account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
  remote_id TEXT NOT NULL, handle TEXT NOT NULL, kind TEXT NOT NULL,
  last_touch INTEGER NOT NULL, strength INTEGER NOT NULL, touches INTEGER NOT NULL DEFAULT 1,
  eligible_at INTEGER DEFAULT 0, day TEXT, identity TEXT, ticket TEXT UNIQUE,
  verdict TEXT CHECK(verdict IN ('follow','wait','skip')), reason TEXT, reviewed_at INTEGER,
  UNIQUE(owner, account, remote_id)
);
-- Seed only retained non-DM events with a sender. Older reaction rollups
-- have no sender. Resolve the handle live before a review is issued.
WITH signals AS (
  SELECT i.owner,i.account,i.sender_id,i.received_at,
    CASE i.kind WHEN 'reply' THEN 6 WHEN 'mention' THEN 5 WHEN 'follow' THEN 4 ELSE 3 END AS rank
  FROM items i JOIN owned_accounts a ON a.owner=i.owner AND a.id=i.account
  WHERE a.status='active' AND a.discovery=1 AND i.sender_id IS NOT NULL
    AND i.sender_id<>a.account_id AND i.kind IN ('reply','mention','follow','follow_request')
    AND i.visibility IS NOT 'direct' AND i.received_at>=unixepoch()-7776000
)
INSERT INTO follow_candidates(owner,account,remote_id,handle,kind,last_touch,strength,touches)
SELECT owner,account,sender_id,'',
  CASE max(rank) WHEN 6 THEN 'reply' WHEN 5 THEN 'mention' WHEN 4 THEN 'follow' ELSE 'follow_request' END,
  max(received_at),max(rank),count(*) FROM signals GROUP BY owner,account,sender_id;
CREATE INDEX follow_queue ON follow_candidates(owner,account,strength DESC,last_touch DESC) WHERE eligible_at IS NOT NULL;
CREATE INDEX follow_history ON follow_candidates(owner,account,seq DESC) WHERE reviewed_at IS NOT NULL;
CREATE INDEX follow_days ON follow_candidates(owner,day);
CREATE TABLE follow_rubrics (
  owner TEXT NOT NULL, account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
  rubric TEXT NOT NULL, revised_at INTEGER NOT NULL, PRIMARY KEY(owner,account)
);
INSERT INTO schema_version VALUES(10,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'private follow reviews');
