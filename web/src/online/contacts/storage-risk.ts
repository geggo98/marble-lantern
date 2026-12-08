/**
 * Persistent-storage signal (P2 spec, "Persistence request and storage risk").
 *
 * Origin: ADR 0006, D8 and "Key storage": Safari deletes script-writable storage after seven days without interaction (WebKit blog of
 * 2020-03-24); ADR 0007, rows S2 and S2b and text W-IOS.
 * Rationale: the identity and the contacts exist only on this device; their loss means pairing again with everyone.
 * Limits: reads only; it requests nothing and stores nothing, so P6 may call it before consent.
 */
import { isIosSafari, isStandalone, type PwaEnv } from '../../pwa/pwa.ts';

export type StorageRisk = 'ios-safari-tab' | 'not-persisted' | 'persisted' | 'unknown';

export async function storageRisk(env: { navigator: PwaEnv['navigator'] & { storage?: { persisted?: () => Promise<boolean> } }; matchMedia?: PwaEnv['matchMedia'] } = {
  navigator: globalThis.navigator as never,
  matchMedia: globalThis.matchMedia?.bind(globalThis),
}): Promise<StorageRisk> {
  const matchMedia = env.matchMedia ?? (() => ({ matches: false }));
  try {
    if (isIosSafari(env.navigator) && !isStandalone({ navigator: env.navigator, matchMedia })) return 'ios-safari-tab';
    const persisted = env.navigator.storage?.persisted;
    if (typeof persisted !== 'function') return 'unknown';
    return (await persisted.call(env.navigator.storage)) ? 'persisted' : 'not-persisted';
  } catch {
    return 'unknown';
  }
}
