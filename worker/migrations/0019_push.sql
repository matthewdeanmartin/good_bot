-- The owner may forbid timed polling, leave it to the agent, or keep it on.
ALTER TABLE polling_settings ADD COLUMN mode TEXT NOT NULL DEFAULT 'agent' CHECK(mode IN ('never','agent','always'));
ALTER TABLE event_subscriptions ADD COLUMN poll INTEGER NOT NULL DEFAULT 0;
ALTER TABLE event_subscriptions ADD COLUMN mail_seen INTEGER NOT NULL DEFAULT 0;
ALTER TABLE couriers ADD COLUMN push INTEGER NOT NULL DEFAULT 0;

-- Web Push registrations, used as doorbells. target is 'courier' or an owned account.
CREATE TABLE push_bells (
 target TEXT PRIMARY KEY, owner TEXT NOT NULL,
 bell TEXT NOT NULL UNIQUE, origin TEXT NOT NULL, server_key TEXT,
 credential TEXT NOT NULL, alerts TEXT NOT NULL,
 checked_at INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0, problem TEXT,
 rung_at INTEGER, last_ring INTEGER
);

-- Which answers to the courier were seen, never what they say.
CREATE TABLE courier_mail (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, account TEXT NOT NULL,
 status TEXT NOT NULL, at INTEGER NOT NULL, UNIQUE(owner,account,status)
);
INSERT INTO schema_version VALUES(19,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'push doorbells, polling choice and courier replies');
