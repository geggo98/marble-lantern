// Whether a screen of the join page lacks a style of the app. The join page is its own HTML document and imports its stylesheets itself (join-entry.tsx), so a rule that the app loads elsewhere can be
// missing there without any error: the consent sheet then stands in the page flow below the footer (go-live finding of 2026-12-27). The check adds the stylesheets that the built app holds on
// `#/online` to the join page, in the app's order, and compares the computed style and the box of every element before and after. A difference is a rule that the join page lacks.
// Expected value: "every screen and dialog of the join page looks and behaves as on `#/online`"; nothing is read from the join page's own imports.
import { expect } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';

/** The stylesheets of the app's online tab, with its lazy tier loaded (layer 1 is open there for a visitor without consent, the lobby for one with consent). */
export async function appStylesheets(ctx: BrowserContext, base: string): Promise<string[]> {
  const p = await ctx.newPage();
  await p.goto(`${base}#/online`);
  await expect(p.locator('.ml-ol-page, [role="dialog"]').first()).toBeVisible();
  const hrefs = await p.evaluate(() => [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map((l) => l.href));
  await p.close();
  expect(hrefs.length, 'control: the app links its stylesheets').toBeGreaterThan(1);
  return hrefs;
}

/** One line per difference, `element: property before -> after`; empty when the app's stylesheets change nothing. */
export async function missingAppStyles(p: Page, hrefs: string[]): Promise<string[]> {
  return p.evaluate(async (sheets) => {
    const settle = async (): Promise<void> => {
      await new Promise((r) => setTimeout(r, 300));
      for (const a of document.getAnimations()) if (a.effect?.getTiming().iterations !== Infinity) a.finish();
    };
    const snapshot = (): { name: string; values: Record<string, string> }[] =>
      [...document.body.querySelectorAll<Element>('*')]
        .filter((e) => !e.closest('script, svg *'))
        .map((e) => {
          const s = getComputedStyle(e);
          const values: Record<string, string> = {};
          for (const prop of s) if (!prop.startsWith('--')) values[prop] = s.getPropertyValue(prop);
          const r = e.getBoundingClientRect();
          values['box'] = [r.x, r.y, r.width, r.height].map(Math.round).join(' ');
          return { name: `${e.tagName.toLowerCase()}.${e.getAttribute('class') ?? ''} "${(e.textContent ?? '').trim().slice(0, 25)}"`, values };
        });
    // closed sections are compared open: their content has no layout, and Firefox resolves some of its values only once a sheet is added
    const closed = [...document.querySelectorAll('details:not([open])')] as HTMLDetailsElement[];
    for (const d of closed) d.open = true;
    await settle();
    const before = snapshot();
    const added: HTMLLinkElement[] = [];
    for (const href of sheets) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      const loaded = new Promise((resolve, reject) => ((link.onload = resolve), (link.onerror = reject)));
      document.head.append(link);
      added.push(link);
      await loaded;
    }
    await settle();
    const after = snapshot();
    for (const l of added) l.remove();
    for (const d of closed) d.open = false;
    const out: string[] = [];
    before.forEach((b, i) => {
      for (const [prop, value] of Object.entries(b.values)) if (after[i]!.values[prop] !== value) out.push(`${b.name}: ${prop} ${value} -> ${after[i]!.values[prop]}`);
    });
    return out;
  }, hrefs);
}
