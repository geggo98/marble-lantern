// Playwright configuration of the fault-injection controller. The browsers run in the player containers (lib/rig.ts connects to them), so this file
// starts no browser and no web server. One worker and serial files: the scenarios share the players, the proxies and the interfaces.
import { defineConfig } from '@playwright/test';

const runId = process.env.FI_RUN_ID ?? 'local';
// FI_SCOPE picks the files: `smoke` and a named fault run the game of two (scenarios.spec.ts); `ai` runs the game of three with the AI seat only (ai-seat.spec.ts); `three` runs the game of
// three people only (three-player.spec.ts); `undo` runs the take-back of a game of two only (undo-restart.spec.ts); `all` runs every file.
const scope = process.env.FI_SCOPE ?? 'smoke';
const testMatch = scope === 'ai' ? /ai-seat\.spec\.ts$/ : scope === 'undo' ? /undo-restart\.spec\.ts$/ : scope === 'three' ? /three-player\.spec\.ts$/ : scope === 'all' ? /.*\.spec\.ts$/ : /scenarios\.spec\.ts$/;

export default defineConfig({
  testDir: '.',
  testMatch,
  outputDir: `/results/${runId}/playwright-output`,
  timeout: 600_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['./reporters/summary.ts'], ['json', { outputFile: `/results/${runId}/playwright.json` }]],
});
