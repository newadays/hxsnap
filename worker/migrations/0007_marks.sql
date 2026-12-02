-- What the worklist marks on each study (src/store.ts putMarks): its safety lines and how many
-- conflicts its latest briefing has, so the worklist need not load every briefing. Written when a
-- briefing arrives; a study whose run predates this table gets its row when it is first opened.
CREATE TABLE marks (
	acc TEXT PRIMARY KEY,
	safety TEXT NOT NULL,   -- JSON [{text, flag}], the briefing's safety lines
	conflicts INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);
