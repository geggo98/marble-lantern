/**
 * When W-IOS shows: in a Safari tab on iOS or iPadOS that is not the Home Screen app, and at most once per app start.
 *
 * Origin: ADR 0007, row S2 ("tested with `isIosSafari` and `isStandalone` in `web/src/pwa/pwa.ts`"; "The app remembers in memory only that it showed W-IOS") and design rule 5
 * (before consent the app stores nothing for the online mode, so it forgets at each app start that it showed W-IOS); UI spec criterion 5.
 * Limits: memory only; a page load starts again. The "once" is counted by whoever shows the warning calling `markIosWarningShown()`.
 */
import { isIosSafari, isStandalone } from '../../pwa/pwa';
import type { PwaEnv } from '../../pwa/pwa';

let shown = false;

export function iosWarningDue(env: Pick<PwaEnv, 'navigator' | 'matchMedia'> = { navigator: globalThis.navigator as PwaEnv['navigator'], matchMedia: (q) => globalThis.matchMedia(q) }): boolean {
  if (shown) return false;
  try {
    return isIosSafari(env.navigator) && !isStandalone(env);
  } catch {
    return false; // no matchMedia, no navigator: not an iOS Safari tab we can tell
  }
}
export function markIosWarningShown(): void {
  shown = true;
}
export function resetIosWarningForTests(): void {
  shown = false;
}
