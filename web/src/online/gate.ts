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
 * `cancelled`: `leaveOnline()` ran while this call was `activating`; nothing stays open. (The spec lists three results; the fourth says what the
 * pending call reports in that case and is the one deviation from the spec's type.)
 */
export type OpenOnlineResult =
  | { kind: 'not-configured' }
  | { kind: 'consent-required' }
  | { kind: 'ready'; online: OnlineCore; store: ContactsStore }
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
 * The activation: only the handler of the user's click calls it. A second call while `activating` returns the result of the first; a call
 * while `online` returns the running instance.
 */
export function openOnline(): Promise<OpenOnlineResult> {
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
 * Runs one click. Whatever rejects before the instance exists (an `import()` that fails to load, `probeConsent()`), the tab leaves `activating`:
 * a click that is still current sets it offline, a click that `leaveOnline()` withdrew leaves the state to whoever changed it. A `ConsentRequiredError` keeps
 * its meaning (`consent-required`); any other error reaches the caller.
 */
async function start(mine: number): Promise<OpenOnlineResult> {
  try {
    return await run(mine);
  } catch (e) {
    if (generation === mine && current.kind === 'activating') set(OFFLINE);
    if (e instanceof ConsentRequiredError) return { kind: 'consent-required' };
    throw e;
  }
}

async function run(mine: number): Promise<OpenOnlineResult> {
  const cancelled = (): boolean => generation !== mine;
  const back = (r: OpenOnlineResult): OpenOnlineResult => {
    if (!cancelled()) set(OFFLINE);
    return r;
  };
  const url: unknown = import.meta.env.VITE_ML_SIGNAL_URL;
  if (!isValidSignalUrl(url)) return back({ kind: 'not-configured' });
  const storeModule = await import('./contacts/store.ts');
  if (cancelled()) return { kind: 'cancelled' };
  const meta = await storeModule.probeConsent();
  if (cancelled()) return { kind: 'cancelled' };
  if (meta === null || !isCurrentConsent(meta.record, meta.settings)) return back({ kind: 'consent-required' });
  let store: ContactsStore;
  try {
    store = await storeModule.openStore();
  } catch (e) {
    if (e instanceof ConsentRequiredError) return back({ kind: 'consent-required' });
    back({ kind: 'consent-required' }); // an unexpected error: the tab is offline again, the caller sees the error
    throw e;
  }
  if (cancelled()) return { kind: 'cancelled' };
  const { createOnline } = await import('./transport/index.ts');
  if (cancelled()) return { kind: 'cancelled' };
  let online: OnlineCore;
  try {
    online = await createOnline({ store, signalUrl: url });
  } catch (e) {
    if (e instanceof ConsentRequiredError) return back({ kind: 'consent-required' }); // the consent ended between the probe and here
    back({ kind: 'consent-required' });
    throw e;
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
