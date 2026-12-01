-- The history is no longer approved in HxSnap: it goes straight to the dictation system and the
-- radiologist reviews it in their report. HxSnap keeps every version it wrote (automatic and
-- steered), what was delivered where, standing preferences that steer new runs, and feedback.
-- Synthetic patients only.

-- One row per distinct history text per study. origin: 'hxsnap' (automatic) or 'steered'.
CREATE TABLE versions (
	acc TEXT NOT NULL,
	n INTEGER NOT NULL,
	text TEXT NOT NULL,
	origin TEXT NOT NULL,
	focus TEXT,
	t INTEGER NOT NULL,
	PRIMARY KEY (acc, n)
);

-- Each delivery of a history text, by the interface engine (or the page, without one).
CREATE TABLE deliveries (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	acc TEXT NOT NULL,
	text TEXT NOT NULL,
	powerscribe TEXT,
	dragon TEXT,
	t INTEGER NOT NULL
);
CREATE INDEX deliveries_acc ON deliveries (acc, id);

-- Standing guidance for new runs. scope: 'all' or an exam profile key such as 'onc_chest'.
CREATE TABLE preferences (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	scope TEXT NOT NULL,
	text TEXT NOT NULL,
	by_name TEXT,
	t INTEGER NOT NULL
);

-- What radiologists said was wrong or missing, to turn into test scenarios (ehr/scenarios.py).
CREATE TABLE feedback (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	acc TEXT NOT NULL,
	kind TEXT NOT NULL,
	note TEXT NOT NULL,
	text TEXT NOT NULL,
	by_name TEXT,
	t INTEGER NOT NULL
);

-- Histories written before versions existed become version 1.
INSERT INTO versions (acc, n, text, origin, focus, t)
	SELECT acc, 1, text, 'hxsnap', NULL, updated_at FROM drafts WHERE origin = 'hxsnap' AND text <> '';

-- Approvals and the dictated report fields moved to the dictation system. Nothing reads these
-- tables any more; they are renamed, not dropped, so the approvals and the Findings/Impression
-- dictated before this change stay in the database (pending the owner's decision on them).
ALTER TABLE approvals RENAME TO archived_approvals;
ALTER TABLE report_fields RENAME TO archived_report_fields;
