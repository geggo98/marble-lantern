/**
 * The guards of `scripts/web/build.zsh` for a build with a signal URL, as a function that the unit test and `online-build-check.ts` share.
 *
 * Origin: ADR 0006, decision D12 (the online mode ships only from an origin that serves nothing else) and its Limits ("a build served from `<account>.github.io` MUST NOT contain
 * the online mode"); review finding "transport and gate / security" of 2026-12-16 ("nothing enforces D12").
 * Rationale: the Pages project path (`/marble-lantern/`, the default of `build.zsh`) is served from the shared `<account>.github.io` origin, where every other site of the account
 * shares IndexedDB and Web Locks with the app and could read the identity keys. A build at the root of an origin of its own is the one that may hold the online mode. `isValidSignalUrl`
 * allows `ws:` on the loopback host for the tests; a build that ships to visitors must not carry such a value.
 * Limits: the check sees the build's inputs, not the host that serves it: `BASE_PATH=/` on the shared origin's root (the account's user site) would pass. The gate does not check the
 * host either; the deployment must put the build on an origin of its own.
 */
export function onlineBuildProblems(i: { signalUrl: string | undefined; basePath: string | undefined }): string[] {
  if (i.signalUrl === undefined || i.signalUrl === '') return []; // an offline build holds no online mode: any base path is fine
  const problems: string[] = [];
  if (i.basePath !== '/') {
    problems.push(`D12: a build with the online mode must be served from an origin root of its own, but BASE_PATH is ${JSON.stringify(i.basePath ?? '')} (set BASE_PATH=/; the Pages project path is the shared origin)`);
  }
  let protocol = '';
  try {
    protocol = new URL(i.signalUrl).protocol;
  } catch {
    // not a URL: handled below as "not wss:"
  }
  if (protocol !== 'wss:') {
    problems.push('a release build needs a wss: signal URL (ws: is for local tests: run vite directly for those)');
  }
  return problems;
}
