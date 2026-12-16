/**
 * The write of a setting of "Online privacy" (UI spec, "Code splitting", rule 6): `setSettings()` exists only on the full store, so the click handler of a switch calls this function, which
 * opens the store, writes, and closes it again; in an activated tab it uses the store of the session. `openStore()` throws `ConsentRequiredError` unless the consent is current, so these switches
 * act only while it is. Only a click handler may call it: the local tier never opens the store to read.
 */
import { openStore } from '../contacts/store.ts';
import type { ContactsStore } from '../contacts/store.ts';
import type { NetworkSession } from './load-network';

/**
 * A write of the contacts (rename, per-contact settings, delete) from a click handler: in an activated tab the store of the session; otherwise a store opened for this one write and closed again.
 * The one place of the local tier that opens the store (UI spec, "Code splitting", rule 6; criterion 12).
 */
export async function withStore<T>(sess: NetworkSession | null, fn: (store: ContactsStore) => Promise<T>): Promise<T> {
  if (sess) return fn(sess.store);
  const store = await openStore();
  try {
    return await fn(store);
  } finally {
    store.close();
  }
}

export async function writeSettings(patch: { hideIp?: boolean; lobbyOnly?: boolean }, sess: NetworkSession | null): Promise<void> {
  await withStore(sess, (store) => store.setSettings(patch));
}
