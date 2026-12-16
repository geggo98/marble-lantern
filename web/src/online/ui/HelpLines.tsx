/**
 * The small texts of the help disclosure on the play screen: the mark in the move list, the line under the move list, the line in the card "Move guides" and the line where the advantage strip stands.
 *
 * Origin: help spec docs/plans/2026-12-14-online-help-and-three-players.spec.md, "What each side shows" and "Draft texts for P6"; UI spec, "States the gallery does not draw" (slice 4) and criteria 35 and 36.
 * Rationale: the marks are text ("AI", German "KI") with an accessible name, so colour is not their only cue; the line in the strip's place has a dashed edge, the app's sign for "not available".
 * Limits: the components hold no logic; the bridge decides which move gets a mark and when the line stands.
 */
import type { HelpLevel } from '../../game/hints-policy';
import { useOnlineT } from '../i18n/index';
import { Ico } from './icons';

/** The mark after a move made with AI help: the text "AI" whose name is "made with AI help". */
export function HelpMark(): React.JSX.Element {
  const { t } = useOnlineT();
  return (
    <span className="ml-tag ml-ol-aimark" data-move-mark="" role="img" aria-label={t('online.help.mark_name')}>
      {t('online.help.mark')}
    </span>
  );
}

/** The line in the card "Move guides": what the other players see, and that moves with AI help are marked. */
export function GuidesLine({ level }: { level: HelpLevel }): React.JSX.Element {
  const { t } = useOnlineT();
  return (
    <p className="ml-guides-card__note" data-guides-line="">
      {t('online.help.guides_line', { level: t(`online.help.badge.${level}` as const) })}
    </p>
  );
}

/** The line that stands where the advantage strip stands while the help level is below `ai`. */
export function StripLine(): React.JSX.Element {
  const { t } = useOnlineT();
  return (
    <>
      <Ico name="info" />
      <p>{t('online.help.strip_line')}</p>
    </>
  );
}

/** The line under the move list: what the mark means, and where the start position ends. */
export function ListNote({ startPly, marks }: { startPly: number; marks: boolean }): React.JSX.Element {
  const { t } = useOnlineT();
  // the key of the mark only while a mark shows, the start position only for a continued game: a new game never reads "up to ply 0"
  const parts = [...(marks ? [t('online.help.list_note')] : []), ...(startPly > 0 ? [t('online.help.list_note_start', { k: startPly })] : [])];
  return (
    <p className="ml-moves__note" data-moves-note="">
      {parts.join(' ')}
    </p>
  );
}
