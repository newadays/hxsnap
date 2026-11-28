import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
	// The D1 schema, applied to the test database by test/setup.ts.
	const migrations = await readD1Migrations("./migrations");
	return {
		plugins: [
			cloudflareTest({
				wrangler: { configPath: "./wrangler.jsonc" },
				// A dummy key: tests replace the Claude API with a scripted fake and never call it.
				miniflare: { bindings: { TEST_MIGRATIONS: migrations, ANTHROPIC_API_KEY: "test-key" } },
			}),
		],
		test: { setupFiles: ["./test/setup.ts"] },
	};
});
