/**
 * The shell's place for the notice of an incoming challenge: one node in memory that the network tier sets and the page shows (state 7.10), and the two signals between the lobby and the notice.
 *
 * Origin: UI spec, state 7.10 and criterion 30 (an incoming challenge during another screen shows as a non-modal notice); "Online parts inside eager components" (the eager shell holds no online text
 * and no online code: it places a node that a tier rendered).
 * Rationale: the notice must stand over the play screen too, which the Online tab does not own, so the page needs a place for it that exists before any tier has loaded. The node is built by the
 * network tier; this file only holds it. While the lobby shows, the dialog of the challenge stands there and the notice is hidden.
 * Limits: eager shell file: no import from `web/src/online/`, no text. Memory only; a new page load starts empty (D8).
 */
import { useSyncExternalStore } from 'react';

let notice: React.ReactNode | null = null;
let announcement = '';
let lobby = false;
const listeners = new Set<() => void>();
const lobbyRequests = new Set<() => void>();
const emit = (): void => {
  for (const l of [...listeners]) l();
};

/** The network tier sets the notice, or `null` when no challenge waits. */
export function setIncomingNotice(node: React.ReactNode | null): void {
  if (notice === node) return;
  notice = node;
  if (node === null) announcement = ''; // the sentence goes with its notice, so that the next challenge with the same words is a change for the screen reader
  emit();
}
/** The sentence of the notice for the polite region of the shell (`IncomingNoticeHost`): the notice itself holds no live region (design rule 3; UI spec, state 7.10). */
export function announceNotice(sentence: string): void {
  if (announcement === sentence) return;
  announcement = sentence;
  emit();
}
/** The sentence that the polite region of the shell holds now (empty: nothing to announce). */
export function useNoticeAnnouncement(): string {
  return useSyncExternalStore(subscribe, () => announcement);
}
/** The lobby page says whether it shows (then it shows the dialog and the notice stays hidden). */
export function setLobbyShowing(showing: boolean): void {
  if (lobby === showing) return;
  lobby = showing;
  emit();
}
/** "Show" of the notice: the lobby listens and leaves the screen it is on (a contact page, an invite) for the lobby itself. */
export function requestLobby(): void {
  for (const l of [...lobbyRequests]) l();
}
export function onLobbyRequest(listener: () => void): () => void {
  lobbyRequests.add(listener);
  return () => void lobbyRequests.delete(listener);
}
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
/** The notice to show now: none while the lobby shows. */
export function useIncomingNotice(): React.ReactNode {
  return useSyncExternalStore(subscribe, () => (lobby ? null : notice));
}
