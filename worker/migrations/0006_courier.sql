CREATE TABLE couriers(owner TEXT PRIMARY KEY, account TEXT NOT NULL, host TEXT NOT NULL, secret TEXT NOT NULL, pins TEXT, primary_id TEXT, suspended INTEGER NOT NULL DEFAULT 1);
CREATE TABLE deliveries(owner TEXT NOT NULL, account TEXT NOT NULL, request TEXT NOT NULL, digest TEXT NOT NULL, at INTEGER NOT NULL, recipient TEXT NOT NULL, external INTEGER NOT NULL, status TEXT, PRIMARY KEY(owner,account,request));
CREATE TABLE courier_stops(owner TEXT NOT NULL,account TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(owner,account,status));
CREATE TRIGGER pause_courier AFTER INSERT ON courier_stops BEGIN
 INSERT INTO owner_control(owner,paused) VALUES(NEW.owner,1) ON CONFLICT(owner) DO UPDATE SET paused=1;
END;
CREATE INDEX sent_threads ON deliveries(owner,account,status);
CREATE INDEX sent_budget ON deliveries(owner,account,at);
INSERT INTO schema_version VALUES(6,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'private courier');
