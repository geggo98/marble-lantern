// Integration tests against the real local signalling service (docs/plans/2026-12-08-online-transport.spec.md, "Testing strategy").
// Each file starts its own `wrangler dev --local` from ../signal and skips with a reason when it cannot (src/online/transport/testing/local-service.ts).
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.integration.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 90_000,
    fileParallelism: false, // one service at a time: the service's rate limits are per service, the CPU is not
  },
});
