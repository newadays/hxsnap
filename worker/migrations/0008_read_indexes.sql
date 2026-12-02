-- Indexes so the worklist and a study's page read a few rows, not whole tables. D1 counts
-- every row a query scans against the daily allowance; on 2026-12-02 the reading room's
-- study fetches, each scanning the whole audit log, used it up.
CREATE INDEX IF NOT EXISTS audit_runs ON audit (actor, action, acc, id);
