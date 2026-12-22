// Topic 8 (network) in a real browser: the page opens with its h1, the mesh simulator (figure 8.1) and the pitfall figure (figure 8.2) load from their lazy
// chunks, and axe-core finds no serious or critical violation on the topic page, at a phone and a desktop width, in both themes and both languages.
// The pitfall figure is also driven: its stepper changes the narration, the switch to the current code removes the contradiction, a failed delete then
// keeps the view frozen to the end (finding PF1 fixed), the first fix is on offer, and its nested boxes have a title and a desc.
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
  test(`network topic ${cell.width}x${cell.height} ${cell.theme} ${cell.language}: h1, simulator, pitfall figure, no page overflow, no serious axe violation`, async ({ page }) => {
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
    const pit = page.locator('figure#fig-pitfall');
    await pit.scrollIntoViewIfNeeded();
    await expect(pit).toBeVisible();
    await expect(page.locator('#about-network-pitfall')).toBeAttached();
    await expect(pit.locator('svg.ml-pitfall__svg > title')).not.toBeEmpty();
    await expect(pit.locator('svg.ml-pitfall__svg > desc')).not.toBeEmpty();
    // opens on the old code with the reader after the second step: the view says "ended" while the record is stored
    await expect(pit.locator('.ml-pitfall')).toHaveAttribute('data-verdict', 'bad');
    await expect(pit.getByRole('radio', { name: cell.language === 'en' ? 'First fix 77ae02a' : 'Erste Korrektur 77ae02a' })).toBeAttached();
    await pit.getByRole('radio', { name: cell.language === 'en' ? 'Current code' : 'Aktueller Code' }).check({ force: true });
    await expect(pit.locator('.ml-pitfall')).toHaveAttribute('data-verdict', 'ok');
    const narration = pit.locator('.ml-fig__status-line[role="status"]');
    const before = await narration.innerText();
    await pit.getByRole('button', { name: cell.language === 'en' ? 'One step forward' : 'Einen Schritt vor' }).click();
    await expect(pit.locator('.ml-pitfall')).toHaveAttribute('data-position', '3');
    expect(await narration.innerText()).not.toBe(before);
    await pit.getByRole('checkbox', { name: cell.language === 'en' ? 'The delete fails (finding PF1)' : 'Das Löschen scheitert (Befund PF1)' }).check({ force: true });
    await pit.getByRole('button', { name: cell.language === 'en' ? 'One step forward' : 'Einen Schritt vor' }).click();
    await expect(pit.locator('.ml-pitfall')).toHaveAttribute('data-position', '4');
    await expect(pit.locator('.ml-pitfall')).toHaveAttribute('data-verdict', 'kept');
    const pitOver = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(pitOver, 'horizontal page overflow in px after the pitfall figure was driven').toBeLessThanOrEqual(0);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(over, 'horizontal page overflow in px').toBeLessThanOrEqual(0);
    const r = await scan(page, `network ${cell.width} ${cell.theme} ${cell.language}`, 'main[data-topic="network"]');
    test.info().annotations.push({ type: 'axe', description: `${r.rulesRun} rules; minor or moderate: ${r.others.map(line).join('; ') || 'none'}` });
    expect(r.failing.map(line)).toEqual([]);
    errors.expectNone();
  });
}
