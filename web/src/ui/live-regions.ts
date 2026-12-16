// Who may be a live region on the play screen.
// Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, "Accessibility", rule 3 and criterion 67 (each page has exactly one element with `role="status"`); review of UI slice 4 (the online game page held five).
// Rationale: while an online game owns the board, the announcer of `PlayScreen` is the page's one polite region and says each change of state once. The status line, the guide status, the copy-link
// region and the other hints keep their text on the screen but stay out of the live tree; with them live, a phase change was spoken twice.
// Limits: offline the context is `false` and every component is a live region as it was before P6. A hint that is quiet in an online game (the net notice, "illegal target") reaches a screen reader only through the page text.
import { createContext, useContext } from 'react';

/** `true` below the play screen of an online game. */
export const QuietLive = createContext(false);

/** The attributes of a polite live region, or none while the play screen of an online game is the one announcer. `aria` adds `aria-live="polite"` for the regions that carry it. */
export function useLive(aria = false): { role?: 'status'; 'aria-live'?: 'polite' } {
  if (useContext(QuietLive)) return {};
  return aria ? { role: 'status', 'aria-live': 'polite' } : { role: 'status' };
}
