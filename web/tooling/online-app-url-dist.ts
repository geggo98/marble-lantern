/**
 * The scan of a built `dist/` for the link to the online version (check 6d of `scripts/web/build.zsh`; CLI: `online-app-url-dist-check.ts`).
 *
 * What it enforces, for an offline build with the address `url` (the value of `ML_ONLINE_APP_URL`, validated and normalised by online-app-url.ts):
 *  - no address: no file holds a marker of the module of the link (`web/src/online-link/`), so a build without an address holds none of it;
 *  - an address: the markers are in the JavaScript (control: the scan reads the right files); the address stands only in JavaScript chunks, only as the value of a property `url:`
 *    (so as the prop of the anchor, never as an argument of `fetch(`, `new URL(` or `sendBeacon(`), and no other file (index.html with its `<link rel="preconnect|prefetch|preload">`, the service
 *    worker's precache, the manifest, a stylesheet, the policy meta) names the host of the address;
 *  - an address and a build for visitors: no `[[TEXT NEEDED` placeholder in any file, unless the caller allows it (the unit tests, while a writer has not filled the texts).
 * Origin: the owner's wish of 2026-12-19 and the task's rules ("the link string is allowed only as that one URL, never any request: it is a plain anchor, no fetch, no prefetch, no preconnect").
 * Limits: it reads minified output, so the `url:` context depends on the minifier keeping the property name; a change of minifier that breaks it fails the build loudly (the control above) instead of passing.
 * It cannot see a request that a later version builds from pieces of the address; the unit test of OnlineAppLink and the browser test (no request to the address) cover that side.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { resolveOnlineAppUrl } from './online-app-url.ts';

export const LINK_MARKERS = ['online.link.notice', 'online.link.anchor', 'ml-online-link'] as const;
const TEXT_FILE = /\.(?:js|mjs|css|html|json|webmanifest|svg|txt)$/;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}
const count = (haystack: string, needle: string): number => (needle === '' ? 0 : haystack.split(needle).length - 1);

export interface DistScan {
  problems: string[];
  files: number;
  bytes: number;
}

export function scanDistForOnlineAppLink(dist: string, rawUrl: string | undefined, opts: { allowPlaceholders?: boolean } = {}): DistScan {
  const url = resolveOnlineAppUrl(rawUrl);
  const problems: string[] = [];
  const files = new Map<string, string>();
  for (const f of walk(dist)) if (TEXT_FILE.test(f)) files.set(relative(dist, f), readFileSync(f, 'utf8'));
  const bytes = [...files.values()].reduce((n, s) => n + s.length, 0);
  const js = [...files].filter(([f]) => /^assets\/[^/]+\.js$/.test(f));
  if (files.size === 0 || bytes === 0 || js.length === 0) return { problems: ['the scan saw no JavaScript file of the build (it reads the wrong directory?)'], files: files.size, bytes };
  if (!js.some(([, s]) => s.includes('Marble Lantern'))) problems.push('control failed: no chunk holds the control string "Marble Lantern" (the scan reads the wrong files?)');

  if (url === '') {
    for (const [f, s] of files) for (const m of LINK_MARKERS) if (s.includes(m)) problems.push(`${f}: a build without an address holds "${m}" of the link module`);
    return { problems, files: files.size, bytes };
  }

  const u = new URL(url);
  for (const m of LINK_MARKERS) if (!js.some(([, s]) => s.includes(m))) problems.push(`control failed: no chunk holds the marker "${m}" (the link is not in the build, or the scan reads the wrong files)`);
  let seen = 0;
  for (const [f, s] of files) {
    const here = count(s, url);
    const hostHere = count(s, u.host);
    if (!js.some(([name]) => name === f)) {
      if (hostHere > 0) problems.push(`${f}: names the host ${u.host} (only the anchor in a JavaScript chunk may hold the address: no preconnect, prefetch, precache or policy source)`);
      continue;
    }
    seen += here;
    if (hostHere !== here) problems.push(`${f}: the host ${u.host} stands ${hostHere} x, the whole address ${here} x (the host must occur only inside the address)`);
    let at = -1;
    while ((at = s.indexOf(url, at + 1)) >= 0) {
      const before = s.slice(Math.max(0, at - 5), at);
      if (!/url:\s*["'`]$/.test(before)) problems.push(`${f}: the address stands in an unexpected place (…${JSON.stringify(s.slice(Math.max(0, at - 24), at))}), not as the value of the property url`);
    }
  }
  if (seen === 0) problems.push('control failed: the address occurs in no chunk (the define did not reach the app)');
  if (!opts.allowPlaceholders) for (const [f, s] of files) if (s.includes('[[TEXT NEEDED')) problems.push(`${f}: still holds a [[TEXT NEEDED placeholder; a build with an address ships to visitors`);
  return { problems, files: files.size, bytes };
}
