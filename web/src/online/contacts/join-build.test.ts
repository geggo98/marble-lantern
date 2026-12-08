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
  it('a build without VITE_ML_SIGNAL_URL emits no join/index.html', () => {
    expect(existsSync(join(offline, 'join'))).toBe(false);
    expect(existsSync(join(offline, 'index.html'))).toBe(true);
    expect(walk(offline).some((f) => /join/.test(f.slice(offline.length)))).toBe(false);
  });
  it('the service worker of the online build does not precache join/index.html', () => {
    expect(readFileSync(join(online, 'sw.js'), 'utf8')).not.toContain('join/index.html');
    expect(readFileSync(join(online, 'sw.js'), 'utf8')).toContain('index.html'); // the shell is there
  });
  it('the entry module loads the online code only through a dynamic import', () => {
    const html = readFileSync(join(online, 'join', 'index.html'), 'utf8');
    const eager = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((m) => m[1]!);
    expect(eager.length).toBeGreaterThanOrEqual(1);
    const marker = 'marble-lantern/online/v1/'; // the PREFIX constant of the crypto module (ADR 0006, "Conventions")
    for (const f of eager) expect([f, readFileSync(join(online, f), 'utf8').includes(marker)]).toEqual([f, false]);
    const all = walk(join(online, 'assets')).filter((f) => f.endsWith('.js'));
    expect(all.some((f) => readFileSync(f, 'utf8').includes(marker))).toBe(true); // the online code is in a chunk of its own
  });
});

describe('criterion 38: dev dependencies stay out of the build', () => {
  it('no source map of the online build lists fake-indexeddb or uqr', () => {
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
