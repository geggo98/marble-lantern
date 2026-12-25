/**
 * The built join page and the dependency rules (P2 spec criteria 14 and 38).
 * Expected values: ADR 0006 and the P2 spec, "Join page": the first elements of the head are charset, then the Content Security Policy, then the inline
 * script whose SHA-256 the policy names; a build without a signal URL has no join page; the service worker's precache does not list it; the entry
 * module imports no online code statically. The SHA-256 is computed here with node:crypto from the built page's text, not by the build's plugin.
 * Method: a real `vite build` into a scratch directory, with and without VITE_ML_SIGNAL_URL, with source maps for criterion 38.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import vm from 'node:vm';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const WEB = fileURLToPath(new URL('../../../', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'ml-join-'));

async function buildInto(name: string, signalUrl: string | undefined): Promise<string> {
  const out = join(scratch, name);
  const before = process.env.VITE_ML_SIGNAL_URL;
  if (signalUrl === undefined) delete process.env.VITE_ML_SIGNAL_URL;
  else process.env.VITE_ML_SIGNAL_URL = signalUrl;
  try {
    await build({
      root: WEB,
      configFile: join(WEB, 'vite.config.ts'),
      logLevel: 'silent',
      build: { outDir: relative(WEB, out), emptyOutDir: true, sourcemap: true },
    });
  } finally {
    if (before === undefined) delete process.env.VITE_ML_SIGNAL_URL;
    else process.env.VITE_ML_SIGNAL_URL = before;
  }
  return out;
}
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));

let online = '';
let offline = '';
beforeAll(async () => {
  online = await buildInto('online', 'wss://signal.example.invalid/v2/ws');
  offline = await buildInto('offline', undefined);
}, 180_000);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('criterion 14: the built join page', () => {
  it('has the Content Security Policy before the inline script, and its sha256 equals the script\'s SHA-256', () => {
    const html = readFileSync(join(online, 'join', 'index.html'), 'utf8');
    const head = html.slice(html.indexOf('<head>'), html.indexOf('</head>'));
    const withoutComments = head.replace(/<!--[\s\S]*?-->/g, '');
    const elements = [...withoutComments.matchAll(/<(meta|script|link|style|title)\b[^>]*>/g)].map((m) => m[0]);
    expect(elements[0]).toMatch(/^<meta charset=/);
    expect(elements[1]).toMatch(/^<meta http-equiv="Content-Security-Policy"/);
    expect(elements[2]).toBe('<script>');
    // nothing that loads or runs comes before the inline script
    expect(withoutComments.indexOf('<script>')).toBeLessThan(withoutComments.search(/<(link|style)\b|<script\s/));
    const script = /<script>([\s\S]*?)<\/script>/.exec(head)![1]!;
    const expected = createHash('sha256').update(script).digest('base64');
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(head)![1]!;
    expect(csp).toBe(`script-src 'self' 'sha256-${expected}'; object-src 'none'; base-uri 'none'`);
    expect(html).not.toContain('__JOIN_INLINE_SHA256__');
  });
  it('the inline script copies location.hash and removes it from the address bar with history.replaceState before it hands the copy over', () => {
    const html = readFileSync(join(online, 'join', 'index.html'), 'utf8');
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
    expect(script.indexOf('location.hash')).toBeGreaterThan(-1);
    expect(script.indexOf('history.replaceState(null, \'\', location.pathname)')).toBeGreaterThan(script.indexOf('location.hash'));
    expect(script.indexOf('__mlJoinFragment')).toBeGreaterThan(script.indexOf('replaceState'));
  });
  // G-5; expected value: ADR 0006 "The invite page" and the P2 spec "Join page" (the fragment leaves the address bar and the session history); contribution: the hashchange branch of the inline script.
  it('a second invite reached by a same-document fragment navigation is removed from the address bar, handed over, and announced', () => {
    const html = readFileSync(join(online, 'join', 'index.html'), 'utf8');
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
    const listeners: Record<string, (() => void)[]> = {};
    const replaced: string[] = [];
    const announced: string[] = [];
    const location = { hash: '', pathname: '/marble-lantern/join/' };
    const sandbox: Record<string, unknown> = {
      location,
      history: { replaceState: (_s: unknown, _t: string, url: string) => { replaced.push(url); location.hash = ''; } },
      addEventListener: (type: string, fn: () => void) => { (listeners[type] ??= []).push(fn); },
      dispatchEvent: (e: { type: string }) => { announced.push(e.type); return true; },
      Event: class { constructor(readonly type: string) {} },
    };
    sandbox.globalThis = sandbox;
    vm.runInContext(script, vm.createContext(sandbox)); // the first load, without a fragment
    const second = '#i=v1.' + 'BAQE'.repeat(10); // the value only has to survive the hand-over unchanged
    location.hash = second; // a same-document navigation to a second invite
    for (const fn of listeners['hashchange'] ?? []) fn();
    expect(location.hash).toBe('');
    expect(replaced).toEqual(['/marble-lantern/join/', '/marble-lantern/join/']);
    expect(sandbox['__mlJoinFragment']).toBe(second);
    expect(announced).toEqual(['ml-join-fragment']);
  });
  it('a build without VITE_ML_SIGNAL_URL emits no join/index.html', () => {
    expect(existsSync(join(offline, 'join'))).toBe(false);
    expect(existsSync(join(offline, 'index.html'))).toBe(true);
    expect(walk(offline).some((f) => /join/.test(f.slice(offline.length)))).toBe(false);
  });
  it('the service worker of the network build does not precache join/index.html', () => {
    expect(readFileSync(join(online, 'sw.js'), 'utf8')).not.toContain('join/index.html');
    expect(readFileSync(join(online, 'sw.js'), 'utf8')).toContain('index.html'); // the shell is there
  });
  it('the entry module loads the online code only through a dynamic import', () => {
    const html = readFileSync(join(online, 'join', 'index.html'), 'utf8');
    // the URLs start with the base of the build: "/" here, "/<repository>/" when BASE_PATH is set, as web:ci does
    const eager = [...html.matchAll(/(?:src|href)="\/(?:[\w.-]+\/)*?(assets\/[^"]+\.js)"/g)].map((m) => m[1]!);
    expect(eager.length).toBeGreaterThanOrEqual(1);
    const marker = 'marble-lantern/online/v1/'; // the PREFIX constant of the crypto module (ADR 0006, "Conventions")
    for (const f of eager) expect([f, readFileSync(join(online, f), 'utf8').includes(marker)]).toEqual([f, false]);
    const all = walk(join(online, 'assets')).filter((f) => f.endsWith('.js'));
    expect(all.some((f) => readFileSync(f, 'utf8').includes(marker))).toBe(true); // the online code is in a chunk of its own
  });
});

// G-6; expected value: ADR 0005 "Switching the backend" (CSP in a <meta>, connect-src lists the signalling origin, fixed at build time); contribution: the app-page CSP of the network build.
describe('G-6: the app page of the build', () => {
  it('the network build carries a Content Security Policy meta whose connect-src names the signalling origin and self, before any script', () => {
    const html = readFileSync(join(online, 'index.html'), 'utf8');
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1];
    expect(csp).toBeDefined();
    const connect = csp!.split(';').map((d) => d.trim()).find((d) => d.startsWith('connect-src'));
    expect(connect).toBe("connect-src 'self' wss://signal.example.invalid");
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.search(/<script\b/));
  });
  // Requirement changed 2026-12-09 (owner task "a Content Security Policy for the whole app"): the offline build used to carry no policy; it now carries one without any service.
  it('the offline build carries a policy too, with connect-src self only and no scheme or host source anywhere, before any script', () => {
    const html = readFileSync(join(offline, 'index.html'), 'utf8');
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1];
    expect(csp).toBeDefined();
    expect(csp!.split(';').map((d) => d.trim()).find((d) => d.startsWith('connect-src'))).toBe("connect-src 'self'");
    expect(csp).not.toMatch(/(?:wss?|https?):/);
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.search(/<script\b/));
  });
  it('the policy of both builds has script hashes for exactly the inline scripts of the page (none today) and no unsafe-inline or unsafe-eval', () => {
    for (const dir of [online, offline]) {
      const html = readFileSync(join(dir, 'index.html'), 'utf8');
      const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)![1]!;
      const inline = [...html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '').matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]!).digest('base64')}'`);
      const script = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src'))!;
      expect(script.split(/\s+/).filter((s) => s.startsWith("'sha256-")).sort()).toEqual(inline.sort());
      expect(csp).not.toMatch(/'unsafe-(inline|eval)'/);
    }
  });
});

describe('criterion 38: dev dependencies stay out of the build', () => {
  it('no source map of the network build lists fake-indexeddb or uqr', () => {
    const maps = walk(online).filter((f) => f.endsWith('.map'));
    expect(maps.length).toBeGreaterThan(0);
    const sources = maps.flatMap((f) => (JSON.parse(readFileSync(f, 'utf8')) as { sources: string[] }).sources);
    expect(sources.some((s) => s.includes('/src/online/crypto/'))).toBe(true); // the maps do list the online sources, so the check can fail
    expect(sources.some((s) => s.includes('node_modules/react/'))).toBe(true); // and library sources
    expect(sources.filter((s) => /node_modules\/(fake-indexeddb|uqr)\//.test(s.split(sep).join('/')))).toEqual([]);
  });
  it('package.json lists both only under devDependencies, with exact versions', () => {
    const pkg = JSON.parse(readFileSync(join(WEB, 'package.json'), 'utf8')) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    for (const name of ['fake-indexeddb', 'uqr']) {
      expect(pkg.dependencies[name]).toBeUndefined();
      expect(pkg.devDependencies[name]).toMatch(/^\d+\.\d+\.\d+$/);
    }
    expect(pkg.devDependencies['fake-indexeddb']).toBe('6.2.8');
    expect(pkg.devDependencies['uqr']).toBe('0.1.3');
  });
  it('no production source under src/online imports them', () => {
    const files = walk(join(WEB, 'src', 'online')).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !/(testing|pairing-testkit|testkit)\.ts$/.test(f));
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) expect([f, /from\s+['"](fake-indexeddb|uqr)/.test(readFileSync(f, 'utf8'))]).toEqual([f, false]);
  });
});
