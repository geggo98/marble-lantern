// Topic 8 (network) in a real browser: the page opens with its h1, the mesh simulator (figure 8.1) loads from its lazy chunk, and axe-core
// finds no serious or critical violation on the topic page, at a phone and a desktop width, in both themes and both languages.
// Scope: the topic page (`main[data-topic="network"]`), the figure included. The helper and its limits: e2e/a11y-scan.ts.
import { expect, test } from '@playwright/test';
import { scan, line } from './a11y-scan';
import { openApp, watchPageErrors } from './helpers';

const CELLS = [
  { width: 320, height: 568, theme: 'light', language: 'en', h1: 'Network game: how three peers stay in sync' },
  { width: 320, height: 568, theme: 'dark', language: 'de', h1: 'Netzwerkspiel: wie drei Peers synchron bleiben' },
  { width: 1280, height: 800, theme: 'dark', language: 'en', h1: 'Network game: how three peers stay in sync' },
  { width: 1280, height: 800, theme: 'light', language: 'de', h1: 'Netzwerkspiel: wie drei Peers synchron bleiben' },
] as const;

for (const cell of CELLS) {
  test(`network topic ${cell.width}x${cell.height} ${cell.theme} ${cell.language}: h1, simulator, no page overflow, no serious axe violation`, async ({ page }) => {
    const errors = watchPageErrors(page);
    await page.setViewportSize({ width: cell.width, height: cell.height });
    await page.emulateMedia({ colorScheme: cell.theme, reducedMotion: 'reduce' });
    await page.addInitScript((theme) => {
      try {
        localStorage.setItem('ml.theme', theme);
      } catch {
        // the emulated colour scheme still applies
      }
    }, cell.theme);
    await openApp(page, cell.language, '#/about/network');
    await expect(page.locator('h1')).toHaveText(cell.h1);
    await expect(page.locator('main[data-topic="network"]')).toBeVisible();
    const fig = page.locator('figure#fig-meshsim');
    await fig.scrollIntoViewIfNeeded();
    await expect(fig).toBeVisible();
    await expect(page.locator('#about-network-simulator')).toBeAttached();
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(over, 'horizontal page overflow in px').toBeLessThanOrEqual(0);
    const r = await scan(page, `network ${cell.width} ${cell.theme} ${cell.language}`, 'main[data-topic="network"]');
    test.info().annotations.push({ type: 'axe', description: `${r.rulesRun} rules; minor or moderate: ${r.others.map(line).join('; ') || 'none'}` });
    expect(r.failing.map(line)).toEqual([]);
    errors.expectNone();
  });
}
