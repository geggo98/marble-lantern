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
 */
import { ConsentRequiredError, isCurrentConsent } from './consent.ts';
import type { ContactsStore } from './contacts/store.ts';
import type { OnlineCore } from './transport/index.ts';

/** A valid signal URL parses, holds no user name and no password, and is `wss:`, or `ws:` on `localhost` or `127.0.0.1`. */
export function isValidSignalUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v === '') return false;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return false;
  }
  if (u.username !== '' || u.password !== '') return false;
  if (u.protocol === 'wss:') return true;
  return u.protocol === 'ws:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
}

export type OpenOnlineResult = { kind: 'not-configured' } | { kind: 'consent-required' } | { kind: 'ready'; online: OnlineCore; store: ContactsStore };

export async function openOnline(): Promise<OpenOnlineResult> {
  const url: unknown = import.meta.env.VITE_ML_SIGNAL_URL;
  if (!isValidSignalUrl(url)) return { kind: 'not-configured' };
  const storeModule = await import('./contacts/store.ts');
  const meta = await storeModule.probeConsent();
  if (meta === null || !isCurrentConsent(meta.record, meta.settings)) return { kind: 'consent-required' };
  let store: ContactsStore;
  try {
    store = await storeModule.openStore();
  } catch (e) {
    if (e instanceof ConsentRequiredError) return { kind: 'consent-required' };
    throw e;
  }
  const { createOnline } = await import('./transport/index.ts');
  try {
    const online = await createOnline({ store, signalUrl: url });
    return { kind: 'ready', online, store };
  } catch (e) {
    if (e instanceof ConsentRequiredError) return { kind: 'consent-required' }; // the consent ended between the probe and here
    throw e;
  }
}
