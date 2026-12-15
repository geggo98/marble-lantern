// Playwright configuration of the fault-injection controller. The browsers run in the player containers (lib/rig.ts connects to them), so this file
// starts no browser and no web server. One worker and serial files: the scenarios share the players, the proxies and the interfaces.
import { defineConfig } from '@playwright/test';

const runId = process.env.FI_RUN_ID ?? 'local';

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts/,
  outputDir: `/results/${runId}/playwright-output`,
  timeout: 600_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['./reporters/summary.ts'], ['json', { outputFile: `/results/${runId}/playwright.json` }]],
});
