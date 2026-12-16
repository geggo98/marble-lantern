/**
 * The note below the action bar: the explanation of the strip's state, in the sentences that `game-note-state.ts` chose.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, flow 8 ("`GameNote`") and "Accessibility", rule 4 (the strip has one row of a fixed height; notes stand below the action bar); the gallery
 * (`core.py`, `game_note()`): a message with an icon, role "note".
 * Rationale: a note is no live region: the page's announcer reads the title and the note once per change of state (the bridge sends the sentence), so a screen reader never hears a note twice.
 * Limits: it fills `{name}` and the local time of the relay limit; the choice of sentences is `game-note-state.ts`.
 */
import { useOnlineT } from '../i18n/index';
import { Ico } from './icons';
import type { NoteView } from './game-note-state';
import { formatLocalTime, nextUtcMidnight } from './time';

export function GameNote({ note, nameOf, clock = Date.now, timeZone }: { note: NoteView; nameOf: (contactId: string) => string; clock?: () => number; timeZone?: string }): React.JSX.Element {
  const { t, language } = useOnlineT();
  const values = { name: nameOf(note.contactId), time: formatLocalTime(nextUtcMidnight(clock()), language, timeZone) };
  return (
    <div className="ml-ol-msg ml-ol-gamenote" role="note">
      <Ico name={note.icon} />
      <div className="ml-ol-msg__body">
        <p>{note.parts.map((key) => t(key, values)).join(' ')}</p>
      </div>
    </div>
  );
}
