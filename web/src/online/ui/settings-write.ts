/**
 * The write of a setting of "Online privacy" (UI spec, "Code splitting", rule 6): `setSettings()` exists only on the full store, so the click handler of a switch calls this function, which
 * opens the store, writes, and closes it again; in an activated tab it uses the store of the session. `openStore()` throws `ConsentRequiredError` unless the consent is current, so these switches
 * act only while it is. Only a click handler may call it: the local tier never opens the store to read.
 */
import { openStore } from '../contacts/store.ts';
import type { NetworkSession } from './load-network';

export async function writeSettings(patch: { hideIp?: boolean; lobbyOnly?: boolean }, sess: NetworkSession | null): Promise<void> {
  if (sess) {
    await sess.store.setSettings(patch);
    return;
  }
  const store = await openStore();
  try {
    await store.setSettings(patch);
  } finally {
    store.close();
  }
}
