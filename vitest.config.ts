import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, "workers", "migrations"));
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.test.jsonc" },
        miniflare: {
          limits: { cpuMs: 10 },
          bindings: {
            RESEARCH_CARD_3DS: "false",
            SECRET_KEY: "local-test-secret-at-least-32-characters",
            CORS_ORIGINS: "https://hoangdzstore.pages.dev,http://localhost:5500,http://127.0.0.1:5500,http://localhost:5501,http://127.0.0.1:5501",
            VNPAY_ENABLED: "true",
            VNPAY_TMN_CODE: "TEST0001",
            VNPAY_HASH_SECRET: "test-only-vnpay-hash-secret",
            TEST_MIGRATIONS: migrations
          }
        }
      })
    ],
    test: {
      include: ["tests/**/*.test.ts"],
      setupFiles: ["./tests/apply-migrations.ts"]
    }
  };
});
