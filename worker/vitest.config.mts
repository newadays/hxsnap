import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
	// The D1 schema, applied to the test database by test/setup.ts.
	const migrations = await readD1Migrations("./migrations");
	return {
		plugins: [
			cloudflareTest({
				wrangler: { configPath: "./wrangler.jsonc" },
				// A dummy key: tests replace the Claude API with a scripted fake and never call it. AUTH=off:
				// no sign-in needed, except in auth.spec.ts and keys.spec.ts, which pass their own env.
				// KEY_ENCRYPTION_KEY: a test-only value (32 zero bytes) for the users' saved keys.
				miniflare: {
					bindings: {
						TEST_MIGRATIONS: migrations,
						ANTHROPIC_API_KEY: "test-key",
						AUTH: "off",
						KEY_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
					},
				},
			}),
		],
		test: { setupFiles: ["./test/setup.ts"] },
	};
});
