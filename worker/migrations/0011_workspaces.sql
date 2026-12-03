-- Own workspaces (src/store.ts, src/api.ts): every signed-in user's runs, versions and drafts are
-- their own. ws '' is the shared base, written by the platform (the interface engine, scripts) and
-- by everyone where SHARED_WORKSPACE=1 (the simulated EHR: one hospital, one worklist). A user's
-- workspace is their user name. A study is copied from the base into a user's workspace the
-- first time they change it (ws_studies); until then they read the base.

ALTER TABLE audit ADD COLUMN ws TEXT NOT NULL DEFAULT '';
ALTER TABLE deliveries ADD COLUMN ws TEXT NOT NULL DEFAULT '';

DROP INDEX audit_acc;
DROP INDEX audit_runs;
CREATE INDEX audit_ws_acc ON audit (ws, acc, id);
CREATE INDEX audit_runs ON audit (ws, actor, action, acc, id);
DROP INDEX deliveries_acc;
CREATE INDEX deliveries_acc ON deliveries (ws, acc, id);

-- drafts, versions and marks get the workspace in their primary keys: rebuilt, rows kept as the base.
CREATE TABLE drafts_ws (
	ws TEXT NOT NULL DEFAULT '',
	acc TEXT NOT NULL,
	text TEXT NOT NULL,
	origin TEXT NOT NULL,
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (ws, acc)
);
INSERT INTO drafts_ws (ws, acc, text, origin, updated_at) SELECT '', acc, text, origin, updated_at FROM drafts;
DROP TABLE drafts;
ALTER TABLE drafts_ws RENAME TO drafts;

CREATE TABLE versions_ws (
	ws TEXT NOT NULL DEFAULT '',
	acc TEXT NOT NULL,
	n INTEGER NOT NULL,
	text TEXT NOT NULL,
	origin TEXT NOT NULL,
	focus TEXT,
	t INTEGER NOT NULL,
	PRIMARY KEY (ws, acc, n)
);
INSERT INTO versions_ws (ws, acc, n, text, origin, focus, t) SELECT '', acc, n, text, origin, focus, t FROM versions;
DROP TABLE versions;
ALTER TABLE versions_ws RENAME TO versions;

CREATE TABLE marks_ws (
	ws TEXT NOT NULL DEFAULT '',
	acc TEXT NOT NULL,
	safety TEXT NOT NULL,
	conflicts INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (ws, acc)
);
INSERT INTO marks_ws (ws, acc, safety, conflicts, updated_at) SELECT '', acc, safety, conflicts, updated_at FROM marks;
DROP TABLE marks;
ALTER TABLE marks_ws RENAME TO marks;

-- The studies a user has changed, and so reads from their own workspace.
CREATE TABLE ws_studies (
	ws TEXT NOT NULL,
	acc TEXT NOT NULL,
	forked_at INTEGER NOT NULL,
	PRIMARY KEY (ws, acc)
);
