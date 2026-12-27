// Browser tests of the online transport (docs/plans/2026-12-08-online-transport.spec.md, "Testing strategy", "Browser suite"): two Playwright
// browser contexts against the real local signalling service. The offline site's playwright.config.ts serves `vite preview` and ignores this spec.
// Chromium and Firefox are gates; WebKit is informative (Playwright's WebKit is not Safari).
// Run: `npx playwright test -c playwright.online.config.ts --project=chromium` from web/.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { HARNESS_PORT, HARNESS_ORIGIN, SIGNAL_URL } from './e2e/online-ports.ts';
import { CHROMIUM_ARGS } from './e2e/online-browser-args.ts';

// The operator's details of the tests (UI spec, "Texts and languages", rule 10): invented values in a file outside the repository's working tree, which the dev server reads as the build does.
const valuesDir = mkdtempSync(join(tmpdir(), 'ml-privacy-values-'));
export const TEST_VALUES_FILE = join(valuesDir, 'values.json');
writeFileSync(
  TEST_VALUES_FILE,
  JSON.stringify({
    '<operator name>': { en: 'Test Operator', de: 'Testbetreiber' },
    '<postal address>': { en: '1 Example Street, Example City', de: 'Beispielstraße 1, Beispielstadt' },
    '<contact address>': { en: 'operator@example.invalid', de: 'betreiber@example.invalid' },
    '<app origin>': { en: 'https://game.example', de: 'https://game.example' },
    '<host of the app>': { en: 'Example Host Inc.', de: 'Beispiel-Host GmbH' },
    '<supervisory authority>': { en: 'Example Data Protection Authority', de: 'Beispiel-Datenschutzbehörde' },
  }),
);

// the build of the app in the global setup and the dev server read it from the environment, as a release build does
process.env.ML_PRIVACY_VALUES_FILE = TEST_VALUES_FILE;

export default defineConfig({
  testDir: 'e2e',
  testMatch: /online-(transport|activation|contacts|ui|ui-contacts|ui-challenge|ui-game|ui-saved|ui-polish|ui-join|ui-start)\.spec\.ts/,
  outputDir: 'test-results/e2e-online',
  timeout: 240_000,
  expect: { timeout: 60_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: [['list']],
  globalSetup: './e2e/online-global-setup.ts',
  use: {
    baseURL: HARNESS_ORIGIN,
    trace: 'retain-on-failure',
    serviceWorkers: 'block',
    locale: 'en-US',
  },
  webServer: {
    command: `npm exec --no -- vite --config e2e/harness/vite.config.ts --host 127.0.0.1 --port ${HARNESS_PORT} --strictPort`,
    // the gate reads the signal URL from the build environment, as the app does; the harness page `app.html` uses the real gate
    env: { VITE_ML_SIGNAL_URL: SIGNAL_URL, ML_PRIVACY_VALUES_FILE: TEST_VALUES_FILE },
    url: `${HARNESS_ORIGIN}/e2e/harness/online.html`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: { args: CHROMIUM_ARGS } } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] }, metadata: { informative: true } },
  ],
});
