import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        // Pure code and static checks: plain Node, no Cloudflare imports.
        test: { name: "pure", include: ["test/pure/**/*.test.ts"], environment: "node" },
      },
      {
        // Worker and Durable Object: inside workerd.
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.jsonc" },
            miniflare: {
              bindings: {
                ALLOWED_ORIGINS: "http://localhost:5173, http://localhost:5174",
                STUN_URLS: "stun:stun.cloudflare.com:3478,stun:stun.cloudflare.com:53",
                RL_PEPPER: "test-pepper-not-a-secret",
                TURN_KEY_ID: "test-key-id",
                TURN_KEY_API_TOKEN: "test-api-token-123",
                RELAY_MODE: "both",
              },
            },
          }),
        ],
        test: { name: "workers", include: ["test/workers/**/*.test.ts"], setupFiles: ["./test/support/setup.ts"], testTimeout: 15000, fileParallelism: false },
      },
    ],
  },
});
