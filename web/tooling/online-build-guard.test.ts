// The guards of `scripts/web/build.zsh` for a build with a signal URL (ADR 0006, decision D12): the online mode ships only from an origin that serves nothing else.
// Oracle: ADR 0006, "Limits" of "Key storage": "D12 moves the whole app, offline play included, because the online mode is part of the same build; a build served from
// `<account>.github.io` MUST NOT contain the online mode." The Pages project path (`/marble-lantern/`) is the build that is served from that shared origin, so a signal-URL
// build needs `BASE_PATH=/` (an origin root). Row D12 of the decision table: "The online mode ships only from an origin that serves nothing else".
// A release build also refuses `ws:`: `isValidSignalUrl` allows `ws:` on loopback for the tests only, and a `ws://localhost` value must not ship to visitors (`gate.ts` header, Limits).
// Contribution: covers the three branches of `onlineBuildProblems` (no signal URL, base path, scheme) and the wiring of `build.zsh`.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { onlineBuildProblems } from './online-build-guard.ts';

const WSS = 'wss://signal.example.test/v2/ws';

describe('onlineBuildProblems', () => {
  it.each(['/', undefined])('a signal-URL build at the origin root (base path %j) with wss: has no problem', (basePath) => {
    expect(onlineBuildProblems({ signalUrl: WSS, basePath: basePath ?? '/' })).toEqual([]);
  });
  it.each(['', undefined])('a build without a signal URL (%j) is the offline build: any base path passes, also the Pages project path and ws:', (signalUrl) => {
    expect(onlineBuildProblems({ signalUrl, basePath: '/marble-lantern/' })).toEqual([]);
  });
  it.each(['/marble-lantern/', '/app/', '/x', ''])('a signal-URL build with base path %j is refused with the rule D12', (basePath) => {
    const p = onlineBuildProblems({ signalUrl: WSS, basePath });
    expect(p).toHaveLength(1);
    expect(p[0]).toContain('D12');
    expect(p[0]).toContain('origin root');
  });
  it.each(['ws://localhost:8787/v2/ws', 'ws://127.0.0.1:8787/v2/ws', 'ws://signal.example.test/v2/ws', 'http://signal.example.test/', 'not a url'])('a signal-URL build with %s is refused: a release build needs wss:', (signalUrl) => {
    const p = onlineBuildProblems({ signalUrl, basePath: '/' });
    expect(p).toHaveLength(1);
    expect(p[0]).toContain('wss:');
  });
  it('both problems are reported together, one line each', () => {
    expect(onlineBuildProblems({ signalUrl: 'ws://localhost:8787/', basePath: '/marble-lantern/' })).toHaveLength(2);
  });
});

// The wiring: build.zsh calls the check before the typecheck and the vite build. A copy of the script in a scratch tree whose `web/` has no package.json: a build that passed the check
// would stop at the typecheck with another message, and nothing of the real tree (web/dist) is touched.
describe('scripts/web/build.zsh', () => {
  const real = fileURLToPath(new URL('../../scripts/web/build.zsh', import.meta.url));
  const realWeb = fileURLToPath(new URL('..', import.meta.url));
  const scratch = mkdtempSync(join(tmpdir(), 'build-guard-'));
  mkdirSync(join(scratch, 'scripts/web'), { recursive: true });
  mkdirSync(join(scratch, 'web/node_modules/.bin'), { recursive: true });
  mkdirSync(join(scratch, 'web/tooling'), { recursive: true });
  copyFileSync(real, join(scratch, 'scripts/web/build.zsh'));
  chmodSync(join(scratch, 'scripts/web/build.zsh'), 0o755);
  for (const f of ['online-build-guard.ts', 'online-build-check.ts', 'online-app-url.ts', 'online-app-url-check.ts']) copyFileSync(join(realWeb, 'tooling', f), join(scratch, 'web/tooling', f));
  writeFileSync(join(scratch, 'web/package.json'), '{"name":"scratch","scripts":{"typecheck":"echo REACHED-TYPECHECK >&2; exit 9"}}');
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  const run = (env: Record<string, string>) => {
    const base: NodeJS.ProcessEnv = { ...process.env };
    delete base.VITE_ML_SIGNAL_URL; // the CI environment may set either; each case names what it needs
    delete base.BASE_PATH;
    delete base.ML_ONLINE_APP_URL; // the same: each case names it when it needs it
    return spawnSync('/bin/zsh', [join(scratch, 'scripts/web/build.zsh')], { env: { ...base, ...env }, encoding: 'utf8', timeout: 60_000 });
  };

  it('a signal-URL build at the Pages project path stops with D12 before the typecheck', () => {
    const r = run({ VITE_ML_SIGNAL_URL: WSS, BASE_PATH: '/marble-lantern/' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('D12');
    expect(r.stderr).not.toContain('REACHED-TYPECHECK');
  });
  it('a signal-URL build without BASE_PATH (the default is the Pages project path) stops with D12', () => {
    const r = run({ VITE_ML_SIGNAL_URL: WSS });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('D12');
  });
  it('a ws: signal URL stops before the typecheck, also at the origin root', () => {
    const r = run({ VITE_ML_SIGNAL_URL: 'ws://localhost:8787/v2/ws', BASE_PATH: '/' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('wss:');
    expect(r.stderr).not.toContain('REACHED-TYPECHECK');
  });
  it('control: a wss: signal URL at the origin root passes the check and reaches the typecheck (the tests above stop for the guard, not for the setup)', () => {
    const r = run({ VITE_ML_SIGNAL_URL: WSS, BASE_PATH: '/' });
    expect(r.stderr).toContain('REACHED-TYPECHECK');
    expect(r.stderr).not.toContain('D12');
  });
  // ML_ONLINE_APP_URL (the link of the offline build to the online version; tooling/online-app-url.ts): an invalid value fails before any work, a valid or an unset one does not.
  it.each(['http://play.example.test/', 'https://user:pw@play.example.test/', 'https://play.example.test/?a=1', 'https://Play.example.test/'])('ML_ONLINE_APP_URL=%s stops the build before the typecheck', (url) => {
    const r = run({ BASE_PATH: '/marble-lantern/', ML_ONLINE_APP_URL: url });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('ML_ONLINE_APP_URL');
    expect(r.stderr).not.toContain('REACHED-TYPECHECK');
  });
  it('control: a valid ML_ONLINE_APP_URL passes the check and reaches the typecheck', () => {
    const r = run({ BASE_PATH: '/marble-lantern/', ML_ONLINE_APP_URL: 'https://play.example.test/' });
    expect(r.stderr).toContain('REACHED-TYPECHECK');
    expect(r.stderr).not.toContain('ML_ONLINE_APP_URL');
  });
  it('control: an empty ML_ONLINE_APP_URL means "no online version yet" and reaches the typecheck', () => {
    const r = run({ BASE_PATH: '/marble-lantern/', ML_ONLINE_APP_URL: '' });
    expect(r.stderr).toContain('REACHED-TYPECHECK');
  });
  it('control: an offline build (no signal URL) at the Pages project path passes the check and reaches the typecheck', () => {
    const r = run({ BASE_PATH: '/marble-lantern/' });
    expect(r.stderr).toContain('REACHED-TYPECHECK');
  });
});
