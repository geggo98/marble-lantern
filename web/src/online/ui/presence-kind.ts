/**
 * The presence word of a contact in the lobby and on its page: one rule for both.
 * Origin: UI spec, "Shared components" (`PresenceTag`) and criterion 18; design rule 2 of the gallery: presence is shown only while the tab is connected, otherwise "Not known while ...";
 * ADR 0007, "Controls", row "Hide my presence from this contact" (neither side sees the other online).
 */
import type { PresenceState } from '../gate.ts';
import type { PresenceKind } from './PresenceTag';

/** `offline`: this tab is not activated; `not-connected`: activated but not connected; `live`: the presence of `presence` counts. */
export type PresenceMode = 'offline' | 'not-connected' | 'live';

export function presenceKindOf(contact: { id: string; hidePresence: boolean }, mode: PresenceMode, presence: Record<string, PresenceState>): PresenceKind {
  if (contact.hidePresence) return 'hidden';
  if (mode === 'offline') return 'unknown';
  if (mode === 'not-connected') return 'unknown_not_connected';
  return presence[contact.id] ?? 'offline';
}
