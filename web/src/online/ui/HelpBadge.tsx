/**
 * The help badge next to a name in the card "Players": the level in force of that seat's player, as text; the AI seat shows its strength instead.
 *
 * Origin: help spec docs/plans/2026-12-14-online-help-and-three-players.spec.md, "What each side shows" and "Draft texts for P6" (badge texts, "last known", "AI player ([strength])"); UI spec criteria 33
 * and 66 ("help level reads the same in a render without colour"); owner decisions R10 to R12.
 * Rationale: the own badge shows the player what the co-players read about them; the level is text and the style follows `data-help`, so colour is never the only cue.
 * Limits: a co-player's badge is empty before the first HELLO (`help` is `null`).
 */
import { Tag } from '../../ui/primitives';
import { useOnlineT } from '../i18n/index';
import type { SeatView } from '../game/types.ts';

export function HelpBadge({ seat, strengthName }: { seat: SeatView; strengthName: string }): React.JSX.Element | null {
  const { t } = useOnlineT();
  if (seat.who === 'ai') return <Tag>{t('online.help.badge.ai_player', { strength: strengthName })}</Tag>;
  if (seat.help === null) return null;
  const level = t(`online.help.badge.${seat.help}` as const);
  return (
    <span className="ml-tag ml-ol-helpbadge" data-help={seat.help}>
      {seat.lastKnown ? t('online.help.badge.last_known', { level }) : level}
    </span>
  );
}
