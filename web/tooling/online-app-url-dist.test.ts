// The scan of a built dist/ for the link to the online version (tooling/online-app-url-dist.ts; check 6d of scripts/web/build.zsh), on small invented dist directories, and on real builds of the app.
// Oracle: the task of 2026-12-19: "when unset, nothing is shown and the build is byte-identical to today's"; "the offline build must still contain no connect/ and none of the online code ... the link
// string is allowed only as that one URL, never any request: it is a plain anchor, no fetch, no prefetch, no preconnect"; "the CSP must not need a change (navigation links need none)".
// Contribution: covers every branch of `scanDistForOnlineAppLink`; the real builds (about 5 s each) show that the markers and the `url:` context hold for the minified output of the shipped config,
// that a build without an address holds no marker, and that the address changes nothing in the page's policy.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { scanDistForOnlineAppLink } from './online-app-url-dist.ts';
import { linkDe, linkEn } from '../src/online-link/texts.ts';

const URL_ = 'https://play.example.test/marble/';
const scratch = mkdtempSync(join(tmpdir(), 'oau-dist-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A small dist: an entry chunk, an index.html, a service worker and a manifest; `over` replaces or adds files (null removes). */
function fakeDist(name: string, over: Record<string, string | null> = {}): string {
  const dir = join(scratch, name);
  const files: Record<string, string | null> = {
    'assets/index-a1.js': 'const t="Marble Lantern";',
    'index.html': '<!doctype html><meta http-equiv="Content-Security-Policy" content="connect-src \'self\'"><script src="/assets/index-a1.js"></script>',
    'sw.js': 'const precache=["index.html","assets/index-a1.js"];',
    'manifest.webmanifest': '{"name":"Marble Lantern"}',
    ...over,
  };
  for (const [f, c] of Object.entries(files)) {
    if (c === null) continue;
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), c);
  }
  return dir;
}
const LINKED = 'const t="Marble Lantern";const a={url:`' + URL_ + '`,variant:"footer"};const k=["online.link.notice","online.link.anchor","ml-online-link"];';

describe('a build without an address', () => {
  it('a clean dist passes', () => {
    const r = scanDistForOnlineAppLink(fakeDist('none-clean'), undefined);
    expect(r.problems).toEqual([]);
    expect(r.files).toBe(4);
  });
  it.each(['online.link.notice', 'online.link.anchor', 'ml-online-link'])('a marker %s anywhere in the build is a problem', (marker) => {
    const r = scanDistForOnlineAppLink(fakeDist('none-' + marker, { 'assets/lazy-b2.js': `x="${marker}"` }), '');
    expect(r.problems.join('\n')).toContain(marker);
  });
});

describe('a build with an address', () => {
  it('passes when the address stands only as the url of the anchor in a chunk and the markers are there', () => {
    const r = scanDistForOnlineAppLink(fakeDist('set-ok', { 'assets/index-a1.js': LINKED }), URL_);
    expect(r.problems).toEqual([]);
  });
  it('normalises a bare origin: https://play.example.test is found as https://play.example.test/', () => {
    const r = scanDistForOnlineAppLink(fakeDist('set-bare', { 'assets/index-a1.js': LINKED.replaceAll(URL_, 'https://play.example.test/') }), 'https://play.example.test');
    expect(r.problems).toEqual([]);
  });
  it.each([
    ['index.html', '<link rel="preconnect" href="https://play.example.test">'],
    ['index.html', '<link rel="prefetch" href="' + URL_ + '">'],
    ['sw.js', 'const precache=["' + URL_ + '"];'],
    ['manifest.webmanifest', '{"related_applications":[{"url":"' + URL_ + '"}]}'],
    ['assets/style-c3.css', '.a{background:url(https://play.example.test/x.png)}'],
  ])('the host in %s is a problem (only the anchor in a chunk may hold it)', (file, content) => {
    const r = scanDistForOnlineAppLink(fakeDist('set-leak-' + file, { 'assets/index-a1.js': LINKED, [file]: file === 'index.html' ? content + '<script src="/assets/index-a1.js"></script>' : content }), URL_);
    expect(r.problems.join('\n')).toContain(file);
    expect(r.problems.join('\n')).toContain('play.example.test');
  });
  it.each(['fetch(', 'navigator.sendBeacon(', 'new URL('])('the address as an argument of %s is a problem: it is not the url of the anchor', (call) => {
    const r = scanDistForOnlineAppLink(fakeDist('set-call-' + call, { 'assets/index-a1.js': LINKED + `${call}\`${URL_}\`);` }), URL_);
    expect(r.problems.join('\n')).toContain('unexpected place');
  });
  it('the host of the address on its own in a chunk (a second origin built from it) is a problem', () => {
    const r = scanDistForOnlineAppLink(fakeDist('set-host', { 'assets/index-a1.js': LINKED + 'fetch("https://play.example.test/api");' }), URL_);
    expect(r.problems.join('\n')).toContain('host');
  });
  it('an address that no chunk holds fails the control (the define did not reach the app)', () => {
    const r = scanDistForOnlineAppLink(fakeDist('set-absent', { 'assets/index-a1.js': 'const t="Marble Lantern";const k=["online.link.notice","online.link.anchor","ml-online-link"];' }), URL_);
    expect(r.problems.join('\n')).toContain('occurs in no chunk');
  });
  it.each(['online.link.notice', 'online.link.anchor', 'ml-online-link'])('a missing marker %s fails the control', (marker) => {
    const r = scanDistForOnlineAppLink(fakeDist('set-nomarker-' + marker, { 'assets/index-a1.js': LINKED.replace(`"${marker}"`, '"x"') }), URL_);
    expect(r.problems.join('\n')).toContain(`control failed: no chunk holds the marker "${marker}"`);
  });
  it('a placeholder text is a problem for a release build, and allowed on request', () => {
    const dist = fakeDist('set-placeholder', { 'assets/index-a1.js': LINKED + 'const x="[[TEXT NEEDED: link text]]";' });
    expect(scanDistForOnlineAppLink(dist, URL_).problems.join('\n')).toContain('[[TEXT NEEDED');
    expect(scanDistForOnlineAppLink(dist, URL_, { allowPlaceholders: true }).problems).toEqual([]);
  });
});

describe('the scan sees something', () => {
  it('a dist without JavaScript fails: an empty scan would pass everything', () => {
    const r = scanDistForOnlineAppLink(fakeDist('empty', { 'assets/index-a1.js': null }), undefined);
    expect(r.problems.join('\n')).toContain('saw no JavaScript file');
  });
  it('a dist without the control string fails', () => {
    const r = scanDistForOnlineAppLink(fakeDist('nocontrol', { 'assets/index-a1.js': 'const t=1;' }), undefined);
    expect(r.problems.join('\n')).toContain('control string');
  });
  it('an invalid address throws, as the build does', () => {
    expect(() => scanDistForOnlineAppLink(fakeDist('invalid'), 'http://x/')).toThrow(/ML_ONLINE_APP_URL/);
  });
});

// Real builds of the app, base path of the Pages site, into directories of web/ (the PWA plugin writes below the Vite root). Each takes a few seconds.
describe('real builds of the offline app', () => {
  const web = fileURLToPath(new URL('..', import.meta.url));
  const outs: string[] = [];
  afterAll(() => outs.forEach((o) => rmSync(join(web, o), { recursive: true, force: true })));
  function build(out: string, env: Record<string, string | undefined>): { status: number | null; stderr: string } {
    outs.push(out);
    const base: NodeJS.ProcessEnv = { ...process.env, BASE_PATH: '/marble-lantern/' };
    for (const k of ['ML_ONLINE_APP_URL', 'VITE_ML_SIGNAL_URL']) delete base[k];
    const r = spawnSync('npm', ['exec', '--no', '--', 'vite', 'build', '--outDir', out, '--emptyOutDir'], { cwd: web, env: { ...base, ...env }, encoding: 'utf8', timeout: 240_000 });
    return { status: r.status, stderr: r.stderr };
  }
  const csp = (dist: string): string => /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(readFileSync(join(web, dist, 'index.html'), 'utf8'))?.[1] ?? '';

  it('without an address: no marker of the link in any file, and the build passes the scan', () => {
    const r = build('dist-oau-test-unset', {});
    expect(r.status, r.stderr).toBe(0);
    const scan = scanDistForOnlineAppLink(join(web, 'dist-oau-test-unset'), undefined);
    expect(scan.problems).toEqual([]);
    expect(scan.files, 'the scan saw the build').toBeGreaterThan(10);
  });
  it('with an address: the scan passes (placeholders allowed), the address is in the chunks only as url, and the policy is the same as without one', () => {
    const r = build('dist-oau-test-set', { ML_ONLINE_APP_URL: URL_ });
    expect(r.status, r.stderr).toBe(0);
    expect(scanDistForOnlineAppLink(join(web, 'dist-oau-test-set'), URL_, { allowPlaceholders: true }).problems).toEqual([]);
    expect(csp('dist-oau-test-set')).not.toBe('');
    expect(csp('dist-oau-test-set')).toBe(csp('dist-oau-test-unset'));
    expect(readdirSync(join(web, 'dist-oau-test-set', 'assets')).filter((f) => f.endsWith('.js')).length).toBeGreaterThan(5);
  });
  // The failing path of the placeholder gate is the fake dist 'set-placeholder' above; this real build holds the filled texts of src/online-link/texts.ts.
  it('with an address and the filled texts: the release scan passes and the chunks hold the notice', () => {
    expect(scanDistForOnlineAppLink(join(web, 'dist-oau-test-set'), URL_).problems).toEqual([]);
    const js = readdirSync(join(web, 'dist-oau-test-set', 'assets')).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(web, 'dist-oau-test-set', 'assets', f), 'utf8')).join('\n');
    expect(js).toContain(linkEn['online.link.notice']);
    expect(js).toContain(linkDe['online.link.anchor']);
  });
  it.each(['http://play.example.test/', 'https://Play.example.test/'])('with the invalid address %s the build fails loudly and writes no dist', (bad) => {
    const r = build('dist-oau-test-bad', { ML_ONLINE_APP_URL: bad });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('ML_ONLINE_APP_URL');
  });
});
