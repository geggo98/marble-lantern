/**
 * The consent gate: the only place that imports `transport/` (spec "Consent gate").
 *
 * Origin: ADR 0007, "What the app never does", item 1; review plan of 2026-12-07, "Key code changes" (`openOnlineMode` and the
 * dynamic import); ADR 0006, "Key storage", Limits (no online mode in a build at `<account>.github.io`).
 * Rationale: the app shell imports this file only inside `if (import.meta.env.VITE_ML_SIGNAL_URL)`, and this file imports the
 * store and the transport only through `import()`, after the checks. A build without a signal URL then has no online chunk, and a
 * page without consent never loads the transport code, let alone constructs a socket.
 * Limits: the gate cannot stop code of the same origin that calls `WebSocket` itself; ADR 0006 trusts the code that the app
 * origin serves. `ws:` is allowed on the loopback host for the tests; a production build passes `wss:`.
 *
 * Activation (owner decision D8, spec "Activation per page load and per tab"): the activation state lives in the memory of this module, so a page
 * load, a reload and a new tab each start in `offline-default`. Only a call of `openOnline()` from the handler of the user's click takes the tab
 * online; this file calls it from nowhere, and nothing here reads a stored consent, a setting or a store change as a reason to connect. Nothing is
 * written to any storage. `leaveOnline()` returns the tab to `offline-default`, also when the instance ended on its own (consent withdrawn or the data
 * deleted in another tab).
 */
import { ConsentRequiredError, isCurrentConsent } from './consent.ts';
import { isValidSignalUrl } from './signal-url.ts';
import type { ContactsStore } from './contacts/store.ts';
import type { OnlineCore } from './transport/index.ts';

export { isValidSignalUrl };
/** The types of the transport that the screens need: only the gate imports `transport/` (rule `transport-import-outside-gate` of `transport/static.test.ts`), so it hands them on. */
export type { ConnectionState, OnlineCore, OnlineState, PresenceState } from './transport/index.ts';

/** The activation state of this tab (spec "Activation per page load and per tab"); in memory only. */
export type Activation =
  | { kind: 'offline-default'; leaderGone: boolean } // after every page load; `leaderGone` is set by the follower logic of part B, step 2
  | { kind: 'activating' }
  | { kind: 'online' }
  | { kind: 'leaving' };

/**
 * Why an activation click failed (UI spec, "Loading the tiers", item 2, "Typed failure"; owner's answers of 2026-12-18 to open questions 22 and 23):
 * `network-tier`: an `import()` of the activation did not load, or `createOnline()` rejected; `consent-probe`: `probeConsent()` rejected; `store`: `openStore()` rejected;
 * `shared-origin`: the page runs on a host that other sites share (rule 3b).
 */
export type ActivationFailure = 'network-tier' | 'consent-probe' | 'store' | 'shared-origin';

/**
 * `cancelled`: `leaveOnline()` ran while this call was `activating`; nothing stays open. (The spec lists three results; the fourth says what the
 * pending call reports in that case and is a deviation from the spec's type.) A click that `leaveOnline()` withdrew reports `cancelled` also when its
 * work failed afterwards: the player asked to go offline, so no failure is shown.
 * `failed`: the gate returns it instead of rejecting; the tab is `offline-default` again.
 */
export type OpenOnlineResult =
  | { kind: 'not-configured' }
  | { kind: 'consent-required' }
  | { kind: 'ready'; online: OnlineCore; store: ContactsStore }
  | { kind: 'failed'; reason: ActivationFailure }
  | { kind: 'cancelled' };

const OFFLINE: Activation = { kind: 'offline-default', leaderGone: false };
let current: Activation = OFFLINE;
const listeners = new Set<(a: Activation) => void>();
/** Counts the clicks that `leaveOnline()` withdrew: a running `openOnline()` whose generation is not the current one ends as `cancelled`. */
let generation = 0;
let pending: Promise<OpenOnlineResult> | null = null;
let active: { online: OnlineCore; store: ContactsStore; result: OpenOnlineResult; stopWatching: () => void } | null = null;

function set(a: Activation): void {
  current = a;
  for (const l of [...listeners]) {
    try {
      l(a);
    } catch {
      // a listener that throws must not stop the state change or the other listeners
    }
  }
}

export function activation(): Activation {
  return current;
}

export function onActivation(listener: (a: Activation) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Whether the page runs on a host that other sites share (UI spec, "Code splitting, network and build", rule 3b; ADR 0006, "Key storage", Limits):
 * `github.io` itself and every `<name>.github.io`. `github.io.example` and `xgithub.io` are other hosts. No `location` (a test in node): not shared.
 */
function onSharedOrigin(): boolean {
  if (typeof location === 'undefined') return false;
  const host = location.hostname.replace(/\.+$/, ''); // a fully qualified host name keeps its trailing dot (`name.github.io.`) and reaches the same site
  return host === 'github.io' || host.endsWith('.github.io');
}

/**
 * The activation: only the handler of the user's click calls it. A second call while `activating` returns the result of the first; a call
 * while `online` returns the running instance. On a shared origin it refuses first, before any state change, `import()`, store access or request.
 */
export function openOnline(): Promise<OpenOnlineResult> {
  if (onSharedOrigin()) return Promise.resolve({ kind: 'failed', reason: 'shared-origin' });
  if (current.kind === 'activating' && pending) return pending;
  if (current.kind === 'online' && active) return Promise.resolve(active.result);
  const mine = ++generation;
  set({ kind: 'activating' });
  const click: Promise<OpenOnlineResult> = start(mine).finally(() => {
    if (pending === click) pending = null; // a rejected click must not stay the answer of the next one
  });
  pending = click;
  return click;
}

/** "Go offline": synchronous. In `online` it shuts the instance down; in `activating` it withdraws the running click; in `offline-default` it does nothing. */
export function leaveOnline(): void {
  if (current.kind === 'activating') {
    generation++; // the running openOnline() ends as `cancelled` and shuts down what it created
    pending = null;
    set(OFFLINE);
    return;
  }
  if (current.kind !== 'online' || !active) return;
  const mine = active;
  active = null;
  set({ kind: 'leaving' });
  mine.stopWatching();
  mine.online.shutdown(); // closes every socket with 1000 and every peer connection, in this task
  set(OFFLINE);
}

/**
 * Runs one click. Whatever rejects before the instance exists (an `import()` that fails to load, `probeConsent()`, `openStore()`, `createOnline()`), `run()` maps to a typed
 * `failed` result and the tab leaves `activating`: a click that is still current sets it offline, a click that `leaveOnline()` withdrew leaves the state to whoever changed it
 * and reports `cancelled`. A `ConsentRequiredError` keeps its meaning (`consent-required`). An error that no step maps (a bug) still leaves `activating` and then reaches the caller.
 */
async function start(mine: number): Promise<OpenOnlineResult> {
  try {
    return await run(mine);
  } catch (e) {
    if (generation === mine && current.kind === 'activating') set(OFFLINE);
    throw e;
  }
}

async function run(mine: number): Promise<OpenOnlineResult> {
  const cancelled = (): boolean => generation !== mine;
  const back = (r: OpenOnlineResult): OpenOnlineResult => {
    if (!cancelled()) set(OFFLINE);
    return r;
  };
  const fail = (reason: ActivationFailure): OpenOnlineResult => (cancelled() ? { kind: 'cancelled' } : back({ kind: 'failed', reason }));
  const url: unknown = import.meta.env.VITE_ML_SIGNAL_URL;
  if (!isValidSignalUrl(url)) return back({ kind: 'not-configured' });
  let storeModule: typeof import('./contacts/store.ts');
  try {
    storeModule = await import('./contacts/store.ts');
  } catch {
    return fail('network-tier');
  }
  if (cancelled()) return { kind: 'cancelled' };
  let meta: Awaited<ReturnType<typeof storeModule.probeConsent>>;
  try {
    meta = await storeModule.probeConsent();
  } catch (e) {
    if (e instanceof ConsentRequiredError) return back({ kind: 'consent-required' });
    return fail('consent-probe');
  }
  if (cancelled()) return { kind: 'cancelled' };
  if (meta === null || !isCurrentConsent(meta.record, meta.settings)) return back({ kind: 'consent-required' });
  let store: ContactsStore;
  try {
    store = await storeModule.openStore();
  } catch (e) {
    if (e instanceof ConsentRequiredError) return back({ kind: 'consent-required' });
    return fail('store');
  }
  if (cancelled()) return { kind: 'cancelled' };
  let createOnline: typeof import('./transport/index.ts').createOnline;
  try {
    ({ createOnline } = await import('./transport/index.ts'));
  } catch {
    return fail('network-tier');
  }
  if (cancelled()) return { kind: 'cancelled' };
  let online: OnlineCore;
  try {
    online = await createOnline({ store, signalUrl: url });
  } catch (e) {
    if (e instanceof ConsentRequiredError) return back({ kind: 'consent-required' }); // the consent ended between the probe and here
    return fail('network-tier');
  }
  if (cancelled()) {
    online.shutdown(); // `leaveOnline()` ran while the instance was created: nothing stays open
    return { kind: 'cancelled' };
  }
  if (online.state().connection.kind === 'off') return back({ kind: 'consent-required' }); // the consent ended while the instance was created
  const result: OpenOnlineResult = { kind: 'ready', online, store };
  // an instance that shuts itself down (consent withdrawn, data deleted in another tab) returns the tab to offline
  const stopWatching = online.subscribe((s) => {
    if (s.connection.kind !== 'off' || active?.online !== online) return;
    active = null;
    stopWatching();
    const gone = online.leaderGone(); // a follower whose leader ended: P6 asks the user whether to go online in this tab (ADR 0007, row S15)
    set({ kind: 'leaving' });
    set(gone ? { kind: 'offline-default', leaderGone: true } : OFFLINE);
  });
  active = { online, store, result, stopWatching };
  set({ kind: 'online' });
  return result;
}
