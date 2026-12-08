CREATE TABLE items (
  owner TEXT NOT NULL, account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
  event_key TEXT NOT NULL, ref TEXT NOT NULL UNIQUE, bucket TEXT NOT NULL, kind TEXT NOT NULL,
  sender_id TEXT, status_id TEXT, visibility TEXT, cw TEXT, snippet TEXT, body TEXT,
  received_at INTEGER NOT NULL, count INTEGER NOT NULL DEFAULT 1, rule_version INTEGER NOT NULL,
  acked_shift TEXT, acked_at INTEGER, PRIMARY KEY(owner,account,event_key)
);
CREATE INDEX items_sender ON items(owner,account,sender_id,received_at);
CREATE INDEX items_retention ON items(acked_at) WHERE acked_at IS NOT NULL;

CREATE INDEX items_recent ON items(owner,account,received_at);

CREATE TABLE cursors (
  owner TEXT NOT NULL, account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
  stream TEXT NOT NULL, position TEXT NOT NULL DEFAULT '0', revision INTEGER NOT NULL DEFAULT 0,
  tick INTEGER NOT NULL DEFAULT -1, pages INTEGER NOT NULL DEFAULT 0, backlog INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(owner,account,stream)
);
CREATE TABLE account_health (
  owner TEXT NOT NULL, account TEXT NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
  retry_at INTEGER NOT NULL DEFAULT 0, remaining INTEGER, reset_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(owner,account)
);
-- Host budgets are intentionally shared by all accounts on this instance.
CREATE TABLE poll_hosts (
  owner TEXT NOT NULL, instance TEXT NOT NULL, window_end INTEGER NOT NULL, used INTEGER NOT NULL,
  retry_at INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT 'rate_limited',
  PRIMARY KEY(owner,instance)
);
INSERT INTO schema_version VALUES(4,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'poll cursors, triage, retention and rate budgets');
