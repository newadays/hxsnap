-- Model connections (src/keys.ts): a user's own key per provider (anthropic or openai), each
-- with the model chosen for it, and which connection their runs use, with their daily cap.
-- Keys stay encrypted as before; existing ones become Anthropic connections on Sonnet 5.5.
CREATE TABLE user_keys_p (
	user TEXT NOT NULL,
	provider TEXT NOT NULL DEFAULT 'anthropic', -- anthropic | openai
	cipher TEXT NOT NULL,
	iv TEXT NOT NULL,
	hint TEXT NOT NULL,
	model TEXT NOT NULL,                        -- the model this connection runs, e.g. claude-sonnet-5-5
	created_at INTEGER NOT NULL,
	PRIMARY KEY (user, provider)
);
INSERT INTO user_keys_p (user, provider, cipher, iv, hint, model, created_at)
	SELECT user, 'anthropic', cipher, iv, hint, 'claude-sonnet-5-5', created_at FROM user_keys;

-- Which connection a user's runs use, and their own daily cap across both providers.
CREATE TABLE user_model (
	user TEXT PRIMARY KEY,
	provider TEXT,                              -- NULL: no connection chosen
	cap_usd REAL
);
INSERT INTO user_model (user, provider, cap_usd) SELECT user, 'anthropic', cap_usd FROM user_keys;

DROP TABLE user_keys;
ALTER TABLE user_keys_p RENAME TO user_keys;
