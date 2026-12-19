// The Content Security Policy of the app page in a real browser (task of 2026-12-09; policy text: tooling/csp.ts).
// Expected values: the owner's requirements of that task and CSP3 (https://www.w3.org/TR/CSP3/): a script without a matching hash or nonce is not run,
// eval and `new Function` are refused without 'unsafe-eval', and a connection that no connect-src source names is refused.
// This file holds the negative controls: they show that the guard of e2e/csp-guard.ts, which the other specs use through `watchPageErrors`, can fail.
// The offline build is served here, so its connect-src is 'self' only. The network build's policy is checked in src/online/contacts/join-build.test.ts and
// in the online browser suite (playwright.online.config.ts).
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { CspGuard } from './csp-guard';
import { addCspSafeStyle, openApp, playHumanMove, useWideFont, waitForHumanTurn } from './helpers';

declare global {
  interface Window {
    __injected?: number;
  }
}

test('the page carries a policy before every script, and its connect-src names the site only', async ({ page }) => {
  await openApp(page);
  const csp = await page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? null);
  expect(csp).not.toBeNull();
  const directive = (name: string): string | undefined => csp!.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `));
  expect(directive('connect-src')).toBe("connect-src 'self'");
  expect(directive('object-src')).toBe("object-src 'none'");
  const order = await page.evaluate(() => {
    const all = [...document.head.children].map((e) => e.tagName + (e.getAttribute('http-equiv') ?? ''));
    return { meta: all.indexOf('METAContent-Security-Policy'), script: all.findIndex((t) => t === 'SCRIPT') };
  });
  expect(order.meta).toBeGreaterThan(-1);
  expect(order.meta).toBeLessThan(order.script);
});

// Oracle for the next two tests: CSP3 (https://www.w3.org/TR/CSP3/), `style-src 'self'` without 'unsafe-inline' refuses inline `<style>` elements and `style` attributes,
// and does not govern a style sheet made through the CSSOM (`CSSStyleSheet`, `adoptedStyleSheets`). The product policy stays as it is: the specs that need an extra style use these helpers.
test('a test style made through the CSSOM applies under style-src without a violation; a <style> element is refused (control: the reason for addCspSafeStyle)', async ({ page }) => {
  const csp = new CspGuard(page);
  await openApp(page);
  await addCspSafeStyle(page, 'body { letter-spacing: 3px; }');
  expect(await page.evaluate(() => getComputedStyle(document.body).letterSpacing), 'the CSSOM sheet applies').toBe('3px');
  expect(csp.violations, 'the CSSOM sheet is no violation').toEqual([]);
  await page.evaluate(() => {
    const el = document.createElement('style');
    el.textContent = 'body { word-spacing: 9px; }';
    document.head.append(el);
  });
  await expect.poll(() => csp.violations.length, 'the <style> element is blocked and the guard records it').toBeGreaterThan(0);
  expect(await page.evaluate(() => getComputedStyle(document.body).wordSpacing), 'the <style> element does not apply').not.toBe('9px');
});

test('the wide-font helper applies Verdana to the page under the policy, from the first script on', async ({ page }) => {
  const csp = new CspGuard(page);
  await useWideFont(page);
  await openApp(page);
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain('Verdana');
  csp.expectNone();
});

test('negative control: an injected inline script is blocked, the guard records it and its expectNone fails', async ({ page }) => {
  const guard = new CspGuard(page);
  await openApp(page);
  await page.evaluate(() => {
    const s = document.createElement('script');
    s.textContent = 'window.__injected = 1';
    document.head.appendChild(s);
  });
  await expect.poll(() => guard.violations.filter((v) => v.source === 'event').length).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.__injected)).toBeUndefined(); // the script did not run
  const event = guard.violations.find((v) => v.source === 'event')!;
  expect(event.directive).toBe('script-src-elem');
  expect(event.blocked).toBe('inline');
  expect(() => guard.expectNone()).toThrow(/Content Security Policy violations/);
});

test('negative control: a script of the site itself cannot use eval or new Function', async ({ page, baseURL }) => {
  // Code that Playwright runs through evaluate() is not subject to the page's policy, so the probe is a script file of the site, loaded as the page loads any script.
  const probe = new URL('csp-probe.js', baseURL).href;
  await page.route(probe, (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: "try { new Function('return 1')(); window.__evalResult = 'allowed'; } catch (e) { window.__evalResult = e.name; }",
    }),
  );
  const guard = new CspGuard(page);
  await openApp(page);
  await page.evaluate(
    (src) =>
      new Promise<void>((resolve) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => resolve();
        document.head.appendChild(s);
      }),
    probe,
  );
  expect(await page.evaluate(() => (window as unknown as { __evalResult?: string }).__evalResult)).toBe('EvalError');
  await expect.poll(() => guard.violations.filter((v) => v.blocked === 'eval').length).toBeGreaterThan(0);
});

/** Serves `body` as a script of the site under `name` and runs it in the page as any script of the site is loaded; resolves when it has run. */
async function runSiteScript(page: Page, baseURL: string | undefined, name: string, body: string): Promise<void> {
  const src = new URL(name, baseURL).href;
  await page.route(src, (route) => route.fulfill({ contentType: 'text/javascript', body }));
  await page.evaluate(
    (url) =>
      new Promise<void>((resolve) => {
        const s = document.createElement('script');
        s.src = url;
        s.onload = () => resolve();
        document.head.appendChild(s);
      }),
    src,
  );
}

test('WebAssembly compiles on the page itself under the policy (wasm-unsafe-eval), and the guard stays quiet', async ({ page, baseURL }) => {
  const guard = new CspGuard(page);
  await openApp(page);
  // the 8 bytes of an empty module: magic number and version 1 (WebAssembly core spec, "Binary Format", Modules)
  await runSiteScript(
    page,
    baseURL,
    'csp-wasm-probe.js',
    "WebAssembly.compile(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])).then(() => { window.__wasmResult = 'compiled'; }, (e) => { window.__wasmResult = e.name; });",
  );
  await expect.poll(() => page.evaluate(() => (window as unknown as { __wasmResult?: string }).__wasmResult)).toBe('compiled');
  guard.expectNone();
});

// Measured limit, Chromium 2026-12-09: a policy from a <meta> element reaches the document, not a dedicated worker that is loaded from a URL (that worker
// takes the policy of its own response, and GitHub Pages sends none; CSP3 "Initialize a global object's CSP list": only local-scheme URLs inherit).
// So `worker-src` decides whether a worker may start, but inside a worker eval and connections are not restricted. The test pins this so that nobody relies on
// the policy to confine the engine workers; if a browser starts to enforce it, the test fails and this comment and tooling/csp.ts are to be changed.
test('limit: inside a dedicated worker the page policy does not apply (eval works)', async ({ page, baseURL, browserName }) => {
  test.skip(browserName !== 'chromium', 'measured in Chromium only');
  const workerUrl = new URL('csp-worker-probe.js', baseURL).href;
  await page.route(workerUrl, (route) =>
    route.fulfill({ contentType: 'text/javascript', body: "let r; try { new Function('return 1')(); r = 'allowed'; } catch (e) { r = e.name; } postMessage(r);" }),
  );
  await openApp(page);
  const outcome = await page.evaluate(
    (url) =>
      new Promise<string>((resolve) => {
        const w = new Worker(url);
        w.onmessage = (e) => resolve(String(e.data));
        w.onerror = () => resolve('worker error');
      }),
    workerUrl,
  );
  expect(outcome).toBe('allowed');
});

test('negative control: the offline page cannot open a connection to a service, by WebSocket or by fetch', async ({ page }) => {
  const guard = new CspGuard(page);
  await openApp(page);
  await page.evaluate(() => {
    try {
      new WebSocket('wss://signal.example.invalid/v2/ws');
    } catch {
      // a blocked socket may throw or fire an error event; the violation is what counts
    }
    void fetch('https://service.example.invalid/').catch(() => undefined);
  });
  await expect.poll(() => guard.violations.filter((v) => v.directive === 'connect-src').map((v) => v.blocked).sort()).toEqual([
    'https://service.example.invalid/',
    'wss://signal.example.invalid/v2/ws',
  ]);
});

test('the guard stays quiet while the app plays a move with an engine (positive control)', async ({ page }) => {
  const guard = new CspGuard(page);
  await openApp(page);
  await waitForHumanTurn(page);
  await playHumanMove(page);
  await expect(page.locator('.ml-status__ply')).toBeVisible();
  guard.expectNone();
});
