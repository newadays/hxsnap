-- Bring your own key (src/keys.ts): each signed-in user's Claude API key, encrypted with the
-- KEY_ENCRYPTION_KEY secret (AES-256-GCM, the user name as associated data), and what their runs
-- cost on it. The key itself is never stored in the clear, logged or sent back to a browser.
CREATE TABLE user_keys (
	user TEXT PRIMARY KEY,
	cipher TEXT NOT NULL,        -- v1:<base64 ciphertext and tag>
	iv TEXT NOT NULL,            -- base64, 12 bytes, new for every save
	hint TEXT NOT NULL,          -- the key's last 4 characters, to tell keys apart
	cap_usd REAL,                -- the user's own daily cap on their key; NULL: none
	created_at INTEGER NOT NULL  -- epoch ms
);

-- Estimated spend on a user's own key per UTC day (the platform key's is in spend).
CREATE TABLE user_spend (
	user TEXT NOT NULL,
	day TEXT NOT NULL,           -- YYYY-MM-DD, UTC
	usd REAL NOT NULL,
	PRIMARY KEY (user, day)
);
