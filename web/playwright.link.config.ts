// Browser test of the link from the offline site to the online version (e2e/app-link.spec.ts): the offline build with an address of the online version, which the default config's build has not.
// The webServer builds it into dist-link (git-ignored) with an invented address and serves it with `vite preview` under the Pages base path, like playwright.config.ts does for web/dist.
// Chromium and Firefox are gates; WebKit is informative. Run: `npx playwright test -c playwright.link.config.ts --project=chromium` from web/.
import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_LINK_PORT ?? 4174);
const BASE_PATH = '/marble-lantern/';
/** The invented address of the online version: a host that exists nowhere; the spec routes every request to it and counts them. */
export const LINK_TARGET = 'https://online-version.example.test/play/';

export default defineConfig({
  testDir: 'e2e',
  testMatch: /app-link\.spec\.ts/,
  outputDir: 'test-results/e2e-link',
  timeout: 120_000,
  expect: { timeout: 60_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${PORT}${BASE_PATH}`, trace: 'retain-on-failure', reducedMotion: 'reduce', locale: 'en-US', serviceWorkers: 'block' },
  webServer: {
    command: `npm exec --no -- vite build --outDir dist-link --emptyOutDir && npm exec --no -- vite preview --outDir dist-link --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}${BASE_PATH}`,
    env: { BASE_PATH, ML_ONLINE_APP_URL: LINK_TARGET },
    reuseExistingServer: false,
    timeout: 180_000,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] }, metadata: { informative: true } },
  ],
});
