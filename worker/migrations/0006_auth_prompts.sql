-- Sign-in (src/auth.ts), each radiologist's own settings (src/specialties.ts) and the prompt
-- editor's versions (src/promptstore.ts).

-- A signed-in session. The token is random and only its SHA-256 is stored.
CREATE TABLE sessions (
	token_hash TEXT PRIMARY KEY,
	user TEXT NOT NULL,
	name TEXT NOT NULL,
	role TEXT NOT NULL,          -- radiologist | admin
	via TEXT NOT NULL,           -- password | sso
	expires_at INTEGER NOT NULL, -- epoch ms
	created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX sessions_expiry ON sessions (expires_at);

-- Single sign-on in flight: the OIDC state, PKCE verifier and nonce; the one-time code the
-- page redeems for its session; and the simulated identity provider's authorization codes.
CREATE TABLE sso_pending (
	key TEXT PRIMARY KEY,        -- state:<state> | handoff:<code> | idp:<code>
	value TEXT NOT NULL,
	expires_at INTEGER NOT NULL
);

-- A radiologist's own settings: subspecialty, style, own guidance lines and quick questions.
CREATE TABLE user_settings (
	user TEXT PRIMARY KEY,
	value TEXT NOT NULL,
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Every saved version of an edited system prompt; the newest per key is in use. A reset to the
-- built-in prompt is a version with segments NULL.
CREATE TABLE prompt_versions (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	key TEXT NOT NULL,           -- agent | history | review | ask
	segments TEXT,               -- JSON: [{kind: text|rule, id, text, on}]
	note TEXT,
	by_name TEXT,
	t INTEGER NOT NULL
);
CREATE INDEX prompt_versions_key ON prompt_versions (key, id);
