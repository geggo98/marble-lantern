/**
 * A request from the game screen to the online screens: open the page of a contact (state 8.17, "Contact page") or challenge a contact again (the end actions of the result card).
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, state 8.17 and "Routes and state" (no address holds a contact ID, so which contact is open is memory only; criterion 78).
 * Rationale: the game screen and the online screens are separate pages that do not render at the same time; the request waits in memory until the online screens mount and take it.
 * Limits: eager shell file: no import from `web/src/online/`; one request at a time, the newest wins.
 */
export type ContactRequest = { contactId: string; then: 'page' | 'challenge' };

let pending: ContactRequest | null = null;
const listeners = new Set<() => void>();

export function requestContact(request: ContactRequest): void {
  pending = request;
  for (const l of [...listeners]) l();
}

/** The request that waits, or `null`; it is gone after this call. */
export function takeContactRequest(): ContactRequest | null {
  const r = pending;
  pending = null;
  return r;
}

export function onContactRequest(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
