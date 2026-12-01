-- Dollars of model use per UTC day, for the demo's daily spending cap (src/spend.ts).
CREATE TABLE spend (
	day TEXT PRIMARY KEY,
	usd REAL NOT NULL DEFAULT 0
);
