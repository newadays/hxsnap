-- Audit trail, Clinical History drafts and approvals (AGENT_INSTRUCTIONS.md, Step 4).
-- Every row is about synthetic patients; never store real patient data here.

-- One row per agent step and clinician event. t is epoch milliseconds.
CREATE TABLE audit (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	acc TEXT NOT NULL,
	t INTEGER NOT NULL,
	actor TEXT NOT NULL,
	to_actor TEXT,
	action TEXT NOT NULL,
	stage INTEGER,
	detail_json TEXT
);
CREATE INDEX audit_acc ON audit (acc, id);

-- The Clinical History field per study. origin: 'hxsnap' (the agent's draft), 'user' or 'none'.
CREATE TABLE drafts (
	acc TEXT PRIMARY KEY,
	text TEXT NOT NULL,
	origin TEXT NOT NULL,
	updated_at INTEGER NOT NULL
);

-- At most one approval per study; editing the draft deletes it.
CREATE TABLE approvals (
	acc TEXT PRIMARY KEY,
	by_name TEXT NOT NULL,
	text TEXT NOT NULL,
	approved_at INTEGER NOT NULL
);
