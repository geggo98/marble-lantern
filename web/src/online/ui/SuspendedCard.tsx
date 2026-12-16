/**
 * The card of a game that stopped when the page closed or reloaded, in the lobby: "Resume" and "End game".
 *
 * Origin: UI spec, flow 8, state 8.19 and criterion 52; the game spec, "Reload, other tabs and suspended games" (only the player's click loads a suspended game; "Resume" calls `resume(gameId)` from its click
 * handler) and "Draft texts for P6" (row "suspended game"); the gallery (`08-game.html`, 8.19: a heading "Game with [name]", the sentence, the two buttons).
 * Rationale: the card holds no logic: the two buttons call back, and the container asks before it ends the game (state 8.20). It is a network-tier screen: a suspended game is listed only by the games instance of an
 * activated tab.
 * Limits: one card per stopped game; the runner holds at most one record that is running.
 */
import { useId } from 'react';
import { useOnlineT } from '../i18n/index';
import { Ico } from './icons';

export function SuspendedCard({ name, onResume, onEnd }: { name: string; onResume: () => void; onEnd: () => void }): React.JSX.Element {
  const { t } = useOnlineT();
  const titleId = useId();
  return (
    <section className="ml-ol-msg ml-ol-suspended" aria-labelledby={titleId}>
      <Ico name="pause" />
      <div className="ml-ol-msg__body">
        <h2 className="ml-ol-ip__title" id={titleId}>
          {t('online.game.suspended.title', { name })}
        </h2>
        <p>{t('online.game.suspended.text', { name })}</p>
        <div className="ml-ol-pair">
          <button type="button" className="ml-btn ml-btn--primary" onClick={onResume}>
            <Ico name="play" />
            <span>{t('online.game.resume')}</span>
          </button>
          <button type="button" className="ml-btn" onClick={onEnd}>
            <Ico name="door" />
            <span>{t('online.game.end')}</span>
          </button>
        </div>
      </div>
    </section>
  );
}
