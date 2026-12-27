// Browser tests of the sheets of the join page and of the link to the privacy notice in every consent sheet (go-live findings of 2026-12-27).
// The page is the built app under the policy of the network build (see online-ui.spec.ts).
// Expected values: a dialog of the join page is a modal as on `#/online` (a fixed overlay with the scrim, `design/tokens.css`), and every screen there has the styles of the app; the link to the
// privacy notice stands in view while a consent sheet is open, without scrolling to its end, as a target of 44 by 44 px (UI spec, "Accessibility", rule 6), also at 320 px and 200 % text.
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { appStylesheets, missingAppStyles } from './online-app-styles.ts';
import { guard, expectNoRegisteredViolations } from './csp-guard.ts';
import { freshService } from './online-service.ts';

freshService('test');

const APP = '/app/';
const INVITE = `${APP}join/#i=v1.${'A'.repeat(86)}`;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const dialog = (p: Page) => p.getByRole('dialog');

type Sheet = 'layer1' | 'change' | 'ios';
const LINK: Record<Sheet, string> = { layer1: 'Privacy notice', change: 'Full privacy notice', ios: 'Privacy notice' };
type Where = 'join' | 'app';

async function newContext(browser: Browser, sheet: Sheet | 'none', size: { width: number; height: number }): Promise<{ ctx: BrowserContext; p: Page }> {
  const ctx = await browser.newContext({ locale: 'en-US', viewport: size, reducedMotion: 'reduce', ...(sheet === 'ios' ? { userAgent: IPHONE } : {}) });
  guard(ctx);
  return { ctx, p: await ctx.newPage() };
}
/** A consent of an earlier text version, so that the next opening shows W-CHANGE: given on the page, then set back in the store. */
async function staleConsent(p: Page): Promise<void> {
  await p.goto(`${APP}#/online`);
  await dialog(p).getByRole('button', { name: 'Turn on online mode', exact: true }).click();
  await expect(p.locator('.ml-ol-conn__title')).toHaveText(/You are online|Connecting/, { timeout: 60_000 });
  await p.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('marble-lantern-online');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('meta', 'readwrite');
          const store = tx.objectStore('meta');
          const get = store.get('consent');
          get.onsuccess = () => store.put({ ...get.result, consentVersion: 0 }, 'consent');
          tx.oncomplete = () => (open.result.close(), resolve());
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
}
async function openSheet(p: Page, where: Where, sheet: Sheet): Promise<void> {
  if (sheet === 'change') await staleConsent(p);
  if (where === 'join') {
    await p.goto(INVITE);
    await p.getByRole('textbox', { name: 'Name for the person who invited you' }).fill('Bea');
    await p.getByRole('button', { name: 'Continue', exact: true }).click();
  } else {
    await p.goto('about:blank');
    await p.goto(`${APP}#/online`);
  }
  await expect(dialog(p)).toBeVisible();
  await expect(dialog(p).getByRole('link', { name: LINK[sheet], exact: true }).first()).toBeAttached();
}

test.afterEach(() => expectNoRegisteredViolations());

for (const sheet of ['layer1', 'change', 'ios'] as const) {
  test(`join page, ${sheet}: the sheet is a modal with a scrim, and it looks as the app's stylesheets say (phone and wide screen)`, async ({ browser }) => {
    for (const size of [{ width: 390, height: 700 }, { width: 1280, height: 800 }]) {
      const { ctx, p } = await newContext(browser, sheet, size);
      await openSheet(p, 'join', sheet);
      const overlay = p.locator('.ml-overlay');
      await expect(overlay).toHaveCSS('position', 'fixed');
      await expect(overlay).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      expect(await overlay.boundingBox()).toEqual({ x: 0, y: 0, ...size });
      // layer 2 too: its sections are compared open (closed ones have no layout to compare)
      await p.locator('[role="dialog"] details').evaluateAll((els) => els.forEach((e) => ((e as HTMLDetailsElement).open = true)));
      const hrefs = await appStylesheets(ctx, APP);
      const missing = await missingAppStyles(p, hrefs);
      expect(missing.slice(0, 30), `${size.width} px`).toEqual([]);
      await ctx.close();
    }
  });

  for (const where of ['join', 'app'] as const) {
    test(`${where}, ${sheet}: the link to the privacy notice is in view without scrolling, 44 px, also at 320 px and 200 % text`, async ({ browser }) => {
      for (const [size, zoom] of [[{ width: 390, height: 700 }, false], [{ width: 320, height: 640 }, true]] as const) {
        const { ctx, p } = await newContext(browser, sheet, size);
        await openSheet(p, where, sheet);
        if (zoom) await p.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
        const sheetBox = p.locator('[role="dialog"]');
        const link = sheetBox.locator('.ml-ol-sticky').getByRole('link', { name: LINK[sheet], exact: true });
        await expect(link).toBeInViewport({ ratio: 1 });
        expect(await sheetBox.evaluate((e) => e.scrollTop), 'the sheet was not scrolled').toBe(0);
        const box = (await link.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(43.5);
        expect(box.width).toBeGreaterThanOrEqual(43.5);
        await link.click({ trial: true }); // nothing lies over it
        expect(await sheetBox.evaluate((e) => e.scrollWidth - e.clientWidth), 'no sideways scrolling').toBeLessThanOrEqual(1);
        await ctx.close();
      }
    });
  }
}

test('join page, the screens without a sheet look as the app\'s stylesheets say: first visit, consented, invalid (phone and wide screen)', async ({ browser }) => {
  for (const size of [{ width: 390, height: 700 }, { width: 1280, height: 800 }]) {
    const { ctx, p } = await newContext(browser, 'none', size);
    const bad: string[] = [];
    await p.goto(INVITE);
    await expect(p.getByRole('button', { name: 'Continue', exact: true })).toBeVisible();
    const hrefs = await appStylesheets(ctx, APP);
    bad.push(...(await missingAppStyles(p, hrefs)).map((d) => `first visit: ${d}`));
    await p.goto(`${APP}join/#i=v1.tooshort`);
    await expect(p.getByRole('heading', { level: 1 })).toHaveText('Invite not valid');
    bad.push(...(await missingAppStyles(p, hrefs)).map((d) => `invalid: ${d}`));
    await p.goto(`${APP}#/online`);
    await dialog(p).getByRole('button', { name: 'Turn on online mode', exact: true }).click();
    await expect(p.locator('.ml-ol-conn__title')).toHaveText(/You are online|Connecting/, { timeout: 60_000 });
    await p.goto(INVITE);
    await expect(p.getByRole('button', { name: 'Go online' })).toBeVisible();
    bad.push(...(await missingAppStyles(p, hrefs)).map((d) => `consented: ${d}`));
    expect(bad.slice(0, 30), `${size.width} px`).toEqual([]);
    await ctx.close();
  }
});
