-- Accounts of one's own (src/auth.ts): a user name and password, confirmed by email. The
-- password is kept as a PBKDF2 hash. The links that confirm an email or reset a password are kept
-- in sso_pending, as the SHA-256 of their token.
CREATE TABLE users (
	user TEXT PRIMARY KEY,         -- lowercase, ^[a-z][a-z0-9._-]{2,29}$
	email TEXT NOT NULL UNIQUE,    -- lowercase
	name TEXT NOT NULL,
	pass TEXT NOT NULL,            -- pbkdf2-sha256$<iterations>$<salt>$<hash>
	role TEXT NOT NULL DEFAULT 'radiologist', -- administrators come from ADMIN_EMAILS at sign-in
	verified_at INTEGER,           -- epoch ms; NULL until the email is confirmed
	created_at INTEGER NOT NULL,
	last_login_at INTEGER
);
CREATE INDEX users_unverified ON users (verified_at, created_at);
