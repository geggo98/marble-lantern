// Throwaway: screenshots of the online-mode design pages.
// usage: node shots.mjs <outdir> [lang,lang] [theme,theme] [view,view] [stateFilter]
// Loads every page from file:// and records console errors and every request that is not file://.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
const require = createRequire(new URL('../../../package.json', import.meta.url));
const { chromium } = require('@playwright/test');

const DIR = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const manifest = JSON.parse(readFileSync(new URL('./gen/manifest.json', import.meta.url), 'utf8'));
const [out, langs = 'en,de', themes = 'light,dark', views = 'phone,desktop', filter = ''] = process.argv.slice(2);
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const problems = [];
let count = 0;
for (const view of views.split(',')) {
  const ctx = await browser.newContext({ viewport: view === 'phone' ? { width: 440, height: 900 } : { width: 1180, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`${page.url()}: console ${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`${page.url()}: pageerror ${e.message}`));
  page.on('request', (r) => { if (!r.url().startsWith('file://') && !r.url().startsWith('data:')) problems.push(`external request: ${r.url()}`); });
  page.on('requestfailed', (r) => problems.push(`failed request: ${r.url()}`));
  for (const lang of langs.split(',')) for (const theme of themes.split(',')) {
    for (const flow of manifest) {
      const states = flow.states.filter((s) => !filter || filter.split(',').includes(s.id));
      if (!states.length) continue;
      await page.goto(`file://${DIR}/${flow.flow}.html?lang=${lang}&theme=${theme}&view=${view}`);
      await page.waitForLoadState('load');
      await page.addStyleTag({ content: '.mock-bar { position: static !important; }' });
      await page.evaluate(() => document.fonts.ready);
      for (const s of states) {
        const el = page.locator(`#${s.anchor} .mock-device`);
        const file = `${out}/${s.id.split('.').map((x) => x.padStart(2, '0')).join('-')}_${view}_${lang}_${theme}.png`;
        await el.screenshot({ path: file, animations: 'disabled' });
        // horizontal overflow inside the frame is a layout bug
        const over = await el.evaluate((d) => {
          const bad = [];
          const box = d.getBoundingClientRect();
          for (const n of d.querySelectorAll('*')) {
            if (n.closest('.ml-visually-hidden')) continue;
            const r = n.getBoundingClientRect();
            if (r.width && (r.right > box.right + 1 || r.left < box.left - 1)) bad.push(n.className?.baseVal ?? n.className ?? n.tagName);
          }
          return bad.slice(0, 3);
        });
        if (over.length) problems.push(`${s.id} ${view} ${lang}: overflow ${over.join(' | ')}`);
        count++;
      }
    }
  }
  await ctx.close();
}
// the index page opens from the file system too
{
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`index: pageerror ${e.message}`));
  page.on('requestfailed', (r) => problems.push(`index: failed request ${r.url()}`));
  await page.goto(`file://${DIR}/index.html`);
  const links = await page.locator('a[href$=".html"], a[href*=".html?"], a[href*=".html#"]').count();
  await page.locator('[data-set="lang=de"]').click();
  const lang = await page.evaluate(() => document.documentElement.lang);
  problems.push(`index: ${links} links to flow pages, lang after DE click: ${lang}`);
  await ctx.close();
}
await browser.close();
console.log(`${count} screenshots`);
console.log(problems.join('\n') || 'no problems');
