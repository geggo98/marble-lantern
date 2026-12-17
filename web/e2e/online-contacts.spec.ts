// Browser checks of the contacts module (docs/plans/2026-12-08-online-contacts.spec.md, criteria 2 and 13), in Chromium and Firefox.
// The site must be built with a signal URL: playwright.online.config.ts builds it in its global setup (online-global-setup.ts, base path `/app/`) and serves it from the harness origin;
// the offline build of playwright.config.ts has none, so this spec belongs to the online config.
// Expected values: ADR 0007, R17 ("Before consent the app stores nothing for the online mode"); ADR 0006, "The invite page" (the fragment leaves the address
// bar before any other script runs and no storage receives the invite). The invite is built here with the crypto module, not read from the page.
import { build } from 'vite';
import { expect, test, type Page } from '@playwright/test';
import { encodeInvite } from '../src/online/crypto/index.ts';

let harness = '';
test.beforeAll(async () => {
  const out = await build({
    configFile: false,
    root: new URL('..', import.meta.url).pathname,
    logLevel: 'silent',
    build: { write: false, minify: false, target: 'es2022', lib: { entry: 'e2e/online-harness.ts', formats: ['iife'], name: 'Harness', fileName: () => 'harness.js' } },
  });
  const outputs = (Array.isArray(out) ? out : [out]).flatMap((o) => ('output' in o ? o.output : []));
  const chunk = outputs.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('no harness chunk');
  harness = chunk.code;
});

const databases = (page: Page) => page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
const storageKeys = (page: Page) => page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)]);

test.describe('criterion 2: nothing is stored before consent', () => {
  // The app page of the signal-URL build carries the policy that ships (no inline script, tooling/csp.ts), so the harness bundle cannot be injected under it; the probe runs against the page's own
  // origin and storage, and the policy is not what these tests check (criterion 14 is, in online-ui.spec.ts).
  test.use({ bypassCSP: true });
  test('the consent probe leaves no database and no key behind, with and without indexedDB.databases()', async ({ page }) => {
    await page.goto('app/'); // the app page: the join page's policy blocks injected scripts, on purpose
    expect(await databases(page)).not.toContain('marble-lantern-online');
    const keysBefore = await storageKeys(page);
    await page.addScriptTag({ content: harness });
    expect(await page.evaluate(() => (window as unknown as { Harness: { probeConsent(): Promise<unknown> } }).Harness.probeConsent())).toBeNull();
    expect(await databases(page)).not.toContain('marble-lantern-online');
    // the second way of the spec: open without a version and abort the first upgrade
    const result = await page.evaluate(async () => {
      const proto = IDBFactory.prototype as unknown as { databases?: unknown };
      const real = proto.databases;
      proto.databases = undefined;
      try {
        return await (window as unknown as { Harness: { probeConsent(): Promise<unknown> } }).Harness.probeConsent();
      } finally {
        proto.databases = real;
      }
    });
    expect(result).toBeNull();
    expect(await databases(page)).not.toContain('marble-lantern-online');
    expect(await storageKeys(page)).toEqual(keysBefore);
  });

  test('control: opt-in does create the database (so the check above can fail)', async ({ page }) => {
    await page.goto('app/');
    await page.addScriptTag({ content: harness });
    // Firefox may ask the user for permission at persist() (spec, "Persistence request and storage risk", Limits); nobody answers in a test
    await page.evaluate(() => { StorageManager.prototype.persist = async () => false; });
    await page.evaluate(() => (window as unknown as { Harness: { optIn(l: string): Promise<unknown> } }).Harness.optIn('en'));
    expect(await databases(page)).toContain('marble-lantern-online');
    const probe = await page.evaluate(() => (window as unknown as { Harness: { probeConsent(): Promise<{ settings: { onlineMode: boolean } }> } }).Harness.probeConsent());
    expect(probe.settings.onlineMode).toBe(true);
    await page.evaluate(() => (window as unknown as { Harness: { deleteAllOnlineData(): Promise<string> } }).Harness.deleteAllOnlineData());
    await expect.poll(() => databases(page)).not.toContain('marble-lantern-online');
  });
});

test.describe('criterion 13: the join page removes the fragment and stores nothing', () => {
  const fp = new Uint8Array(32).fill(3);
  const secret = new Uint8Array(32).fill(77);
  const invite = encodeInvite(fp, secret);

  test('after the inline script ran, no URL, history state or reload holds the fragment, and no storage write holds the invite', async ({ page }) => {
    await page.addInitScript(() => {
      const writes: string[] = [];
      (window as unknown as { __writes: string[] }).__writes = writes;
      const text = (v: unknown): string => {
        try {
          return JSON.stringify(v, (_k, x) => (x instanceof Uint8Array ? Array.from(x) : x instanceof ArrayBuffer ? Array.from(new Uint8Array(x)) : x));
        } catch {
          return String(v);
        }
      };
      for (const [proto, names] of [[Storage.prototype, ['setItem']], [IDBObjectStore.prototype, ['put', 'add']], [IDBCursor.prototype, ['update']]] as const) {
        for (const name of names) {
          const real = (proto as unknown as Record<string, (...a: unknown[]) => unknown>)[name]!;
          (proto as unknown as Record<string, unknown>)[name] = function (this: unknown, ...args: unknown[]) {
            writes.push(`${name}:${text(args)}`);
            return real.apply(this, args);
          };
        }
      }
    });
    const violations: string[] = [];
    page.on('console', (m) => m.type() === 'error' && violations.push(m.text()));
    await page.goto(`app/join/#i=${invite}`);
    await expect(page.locator('#join-root')).toHaveAttribute('data-join', 'invite'); // the entry module found the invite in memory
    const state = await page.evaluate(() => ({ href: location.href, hash: location.hash, historyState: history.state, writes: (window as unknown as { __writes: string[] }).__writes }));
    expect(state.hash).toBe('');
    expect(state.href).not.toContain('#');
    expect(state.href).not.toContain(invite);
    expect(state.historyState).toBeNull();
    const secretBytes = JSON.stringify(Array.from(secret));
    for (const w of state.writes) {
      expect(w).not.toContain(invite);
      expect(w).not.toContain(secretBytes);
    }
    expect(violations.filter((v) => /Content Security Policy/i.test(v))).toEqual([]);
    // the entry after a reload: the fragment is gone, and so is the invite
    await page.reload();
    await expect(page.locator('#join-root')).toHaveAttribute('data-join', 'none');
    expect(await page.evaluate(() => location.href)).not.toContain('#');
  });

  test('a fragment that is no invite is reported as invalid and is gone from the address bar too', async ({ page }) => {
    await page.goto('app/join/#i=v1.not-an-invite');
    await expect(page.locator('#join-root')).toHaveAttribute('data-join', 'invalid');
    expect(await page.evaluate(() => location.href)).not.toContain('#');
  });

  // G-5; expected value: ADR 0006 "The invite page" and the P2 spec "Join page" (no invite stays in the address bar or the history); contribution: the hashchange branch in a real browser.
  test('a second invite reached on an open join page is removed from the address bar and read by the page', async ({ page }) => {
    await page.goto('app/join/');
    await expect(page.locator('#join-root')).toHaveAttribute('data-join', 'none');
    await page.evaluate((hash) => { location.hash = hash; }, `#i=${invite}`);
    await expect(page.locator('#join-root')).toHaveAttribute('data-join', 'invite');
    const state = await page.evaluate(() => ({ href: location.href, hash: location.hash }));
    expect(state.hash).toBe('');
    expect(state.href).not.toContain('#');
  });

  test('an empty fragment gives none', async ({ page }) => {
    await page.goto('app/join/');
    await expect(page.locator('#join-root')).toHaveAttribute('data-join', 'none');
  });
});
