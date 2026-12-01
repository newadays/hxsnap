-- Deployment settings chosen in the page's Settings drawer (src/settings.ts): which model runs.
CREATE TABLE settings (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL,
	updated_by TEXT,
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
