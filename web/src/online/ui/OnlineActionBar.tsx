/**
 * The action bar of an online game: "Resign" and "End game" in place of Undo and New game, and the question before "End game" or "New game".
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, flow 8 (state 8.20), slot `actionBar`, criterion 41 ("no Undo; End game and New game ask first, starting on Cancel"); the gallery (`flows_b.py`, `game_screen()`:
 * Resign and End game, disabled after the game); the game spec, "Draft texts for P6" (the two confirmation sentences) and "Interplay with the offline default", rule 1 ("New game first asks the player and then calls leave()").
 * Rationale: an online game has no takeback (the co-player never agreed to one), so Undo is not offered; leaving a game is irreversible for the other side, so it asks first and starts on the safe answer.
 * Limits: it holds no call of the game: the container passes the handlers. "Resign" asks nothing, as the gallery draws it.
 */
import { useOnlineT } from '../i18n/index';
import { ConfirmDialog } from './ConfirmDialog';
import { Ico } from './icons';

export interface OnlineActionBarProps {
  name: string;
  /** The game has not ended: both buttons work (after the end they stand disabled, as the gallery draws them). */
  live: boolean;
  /** `resign()` accepts the phase (`syncing`, `playing`, `waiting-for-opponent`). */
  canResign: boolean;
  /** The question that stands: before "End game" or before "New game". */
  confirm: null | 'end' | 'new';
  /** The game has not started (`challenging`, `starting`): the question says that it cancels the game. */
  cancelsStart: boolean;
  onResign: () => void;
  onEnd: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export function OnlineActionBar(props: OnlineActionBarProps): React.JSX.Element {
  const { t } = useOnlineT();
  return (
    <>
      <button type="button" className="ml-btn" disabled={!props.live || !props.canResign} onClick={props.onResign}>
        <Ico name="flag" />
        <span>{t('online.game.resign')}</span>
      </button>
      <button type="button" className="ml-btn" disabled={!props.live} onClick={props.onEnd}>
        <Ico name="door" />
        <span>{t('online.game.end')}</span>
      </button>
      {props.confirm !== null && (
        <ConfirmDialog
          title={t('online.game.confirm_end.title', { name: props.name })}
          text={props.cancelsStart ? t('online.game.confirm_cancel.text', { name: props.name }) : t('online.game.confirm_end.text', { name: props.name })}
          confirm={t('online.game.end')}
          cancel={t('online.common.cancel')}
          onConfirm={props.onConfirm}
          onCancel={props.onCancel}
        />
      )}
    </>
  );
}
