-- The dictated report fields per study (synthetic patients only). The Clinical History has its
-- own table (drafts) because it carries an approval; Findings and Impression do not yet.
CREATE TABLE report_fields (
	acc TEXT PRIMARY KEY,
	findings TEXT NOT NULL DEFAULT '',
	impression TEXT NOT NULL DEFAULT '',
	updated_at INTEGER NOT NULL
);
