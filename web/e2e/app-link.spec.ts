// The link from the offline site to the online version in a real browser (build: playwright.link.config.ts, with an invented address; unit and build checks: src/online-link/, tooling/online-app-url-dist.ts).
// Oracle: the task of 2026-12-19: the link is "a plain anchor, no fetch, no prefetch, no preconnect" (so no request goes to the address while the page is open and used, and the click is the one
// navigation), "rel='noopener noreferrer' and no referrer" (the navigation carries no Referer header and the new page has no opener), "the CSP must not need a change" (no violation), and "an a11y scan
// (axe) with the notice" (no serious or critical violation, in both themes).
// Contribution: closes no branch (the browser layer); it shows that the built page keeps the rules above for the shipped output, which a DOM test cannot (it does not see the browser's own requests).
import { expect, test } from '@playwright/test';
import type { Page, Request } from '@playwright/test';
import { LINK_TARGET } from '../playwright.link.config';
import { scan, line } from './a11y-scan';
import { openApp, watchPageErrors } from './helpers';

const HOST = new URL(LINK_TARGET).host;
/** The link goes straight to the online lobby of the network version (owner's decision of 2026-12-27). */
const LOBBY = `${LINK_TARGET}#/online`;

/** Routes every request to the target's host to a recorder (nothing leaves the machine) and returns the list of them. */
async function recordTarget(page: Page): Promise<Request[]> {
  const seen: Request[] = [];
  await page.route((u) => u.host === HOST, async (route) => {
    seen.push(route.request());
    await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>online version</title><p>stand-in</p>' });
  });
  return seen;
}

test('the footer holds the link: the address, noopener noreferrer, no referrer; the text is a placeholder until a writer fills it', async ({ page }) => {
  const errors = watchPageErrors(page);
  await openApp(page);
  const a = page.locator('.ml-footer .ml-online-link a');
  await expect(a).toHaveCount(1);
  await expect(a).toHaveAttribute('href', LOBBY);
  await expect(a).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(a).toHaveAttribute('referrerpolicy', 'no-referrer');
  errors.expectNone();
});

test('no request goes to the address while the page loads, plays and is switched between pages (no fetch, no prefetch, no preconnect)', async ({ page }) => {
  const errors = watchPageErrors(page);
  const requests = await recordTarget(page);
  const all: string[] = [];
  page.on('request', (r) => all.push(r.url()));
  await openApp(page);
  for (const hash of ['#/about', '#/bench', '#/play']) {
    await page.goto(hash);
    await expect(page.locator('.ml-footer .ml-online-link a')).toHaveCount(1);
  }
  await page.locator('.ml-footer').scrollIntoViewIfNeeded();
  await page.locator('.ml-footer .ml-online-link a').hover(); // a hover prefetches nothing either
  await page.waitForTimeout(1500); // a request that a late script or an idle prefetch would send
  expect(all.length, 'the listener saw the page load (control)').toBeGreaterThan(5);
  expect(all.filter((u) => new URL(u).host === HOST), 'requests to the address').toEqual([]);
  expect(requests, 'requests the route recorder saw').toHaveLength(0);
  const hints = await page.evaluate(() => [...document.querySelectorAll('link[rel~="prefetch"], link[rel~="preconnect"], link[rel~="dns-prefetch"], link[rel~="preload"], link[rel~="prerender"]')].map((l) => l.getAttribute('href')));
  expect(hints.filter((h) => (h ?? '').includes(HOST)), 'resource hints that name the address').toEqual([]);
  errors.expectNone();
});

test('the click is the one navigation to the address: no Referer header, and the policy of the page is not violated', async ({ page }) => {
  const errors = watchPageErrors(page);
  const requests = await recordTarget(page);
  await openApp(page);
  await page.locator('.ml-footer .ml-online-link a').click();
  await expect.poll(() => requests.length, 'the navigation reached the address').toBe(1);
  expect(requests[0]!.url(), 'a request carries no fragment').toBe(LINK_TARGET);
  await expect(page).toHaveURL(LOBBY);
  expect(requests[0]!.isNavigationRequest()).toBe(true);
  expect(await requests[0]!.headerValue('referer'), 'Referer of the navigation').toBeNull();
  errors.expectNone();
});

test('the page keeps its policy: connect-src names the site only, as without the link', async ({ page }) => {
  await openApp(page);
  const csp = await page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '');
  expect(csp).toContain("connect-src 'self'");
  expect(csp).not.toContain(HOST);
});

test('the start dialog holds the link with its notice at the end, and the click reaches the lobby of the network version; no request before it', async ({ page }) => {
  const errors = watchPageErrors(page);
  const requests = await recordTarget(page);
  await openApp(page, 'en', '', 'ask');
  await expect(page.locator('.ml-start a')).toHaveText(['About', 'Open the network version', 'Benchmark']);
  const a = page.locator('.ml-start .ml-online-link a');
  await expect(a).toHaveAccessibleDescription(/^The network version lets you play/);
  await a.scrollIntoViewIfNeeded();
  await a.hover();
  await page.waitForTimeout(1000);
  expect(requests, 'requests before the click').toHaveLength(0);
  await a.click();
  await expect(page).toHaveURL(LOBBY);
  expect(requests).toHaveLength(1);
  errors.expectNone();
});

for (const scheme of ['light', 'dark'] as const) {
  test(`axe finds no serious or critical violation in the footer and the side column with the link (${scheme} theme)`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page);
    for (const [screen, scope] of [['footer', '.ml-footer'], ['side column', '.ml-play__side']] as const) {
      const r = await scan(page, `${screen} (${scheme})`, scope);
      expect(r.failing.map(line), `${screen}`).toEqual([]);
      expect(r.rulesRun, `${screen}: axe ran no rule`).toBeGreaterThan(10);
    }
  });
}
