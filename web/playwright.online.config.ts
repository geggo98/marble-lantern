// Browser tests of the online transport (docs/plans/2026-12-08-online-transport.spec.md, "Testing strategy", "Browser suite"): two Playwright
// browser contexts against the real local signalling service. The offline site's playwright.config.ts serves `vite preview` and ignores this spec.
// Chromium and Firefox are gates; WebKit is informative (Playwright's WebKit is not Safari).
// Run: `npx playwright test -c playwright.online.config.ts --project=chromium` from web/.
import { defineConfig, devices } from '@playwright/test';
import { HARNESS_PORT, HARNESS_ORIGIN, SIGNAL_URL } from './e2e/online-ports.ts';

export default defineConfig({
  testDir: 'e2e',
  testMatch: /online-(transport|activation)\.spec\.ts/,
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
    env: { VITE_ML_SIGNAL_URL: SIGNAL_URL },
    url: `${HARNESS_ORIGIN}/e2e/harness/online.html`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] }, metadata: { informative: true } },
  ],
});
