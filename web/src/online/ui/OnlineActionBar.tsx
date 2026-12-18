/**
 * The action bar of an online game: "Undo" (R15), "Resign" and "End game" in place of the app's Undo, and the question before "Undo", "End game" or "New game".
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, flow 8 (state 8.20), slot `actionBar`, criteria 41 and 86 (Undo in an online game; "End game", "New game" and Undo ask first, starting on Cancel); the gallery
 * (`flows_b.py`, `game_screen()`: Resign and End game, disabled after the game); the game spec, "Draft texts for P6" (the two confirmation sentences) and "Interplay with the offline default", rule 1 ("New game first asks the
 * player and then calls leave()"); the help spec, Part G (the take-back, owner decision R15 of 2026-12-18).
 * Rationale: until 2026-12-18 an online game had no takeback, because the co-player never agreed to one. R15 allows it on the assumption that the players agreed, and the co-players get a warning; since the take-back ends the
 * online game for everyone, it asks first, as leaving does, and starts on the safe answer.
 * Limits: it holds no call of the game: the container passes the handlers. "Resign" asks nothing, as the gallery draws it. `canUndo` is the game's own rule (help spec, criterion 52), computed by the container.
 */
import { useOnlineT } from '../i18n/index';
import { ConfirmDialog } from './ConfirmDialog';
import { Ico } from './icons';

export interface OnlineActionBarProps {
  name: string;
  /** The second co-player of a game of three: "End game" then says that the game ends for all three. */
  coName?: string;
  /** The game has not ended: both buttons work (after the end they stand disabled, as the gallery draws them). */
  live: boolean;
  /** `resign()` accepts the phase (`syncing`, `playing`, `waiting-for-opponent`). */
  canResign: boolean;
  /** `undo()` is allowed: `playing` or `waiting-for-opponent`, with an own move at or after the start ply. */
  canUndo: boolean;
  /** The question that stands: before "Undo", before "End game" or before "New game". */
  confirm: null | 'undo' | 'end' | 'new';
  /** The game has not started (`challenging`, `starting`): the question says that it cancels the game. */
  cancelsStart: boolean;
  onUndo: () => void;
  onResign: () => void;
  onEnd: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export function OnlineActionBar(props: OnlineActionBarProps): React.JSX.Element {
  const { t } = useOnlineT();
  return (
    <>
      <button type="button" className="ml-btn" data-undo="" disabled={!props.live || !props.canUndo} onClick={props.onUndo}>
        <Ico name="undo" />
        <span>{t('online.game.undo')}</span>
      </button>
      <button type="button" className="ml-btn" disabled={!props.live || !props.canResign} onClick={props.onResign}>
        <Ico name="flag" />
        <span>{t('online.game.resign')}</span>
      </button>
      <button type="button" className="ml-btn" disabled={!props.live} onClick={props.onEnd}>
        <Ico name="door" />
        <span>{t('online.game.end')}</span>
      </button>
      {props.confirm === 'undo' && (
        <ConfirmDialog
          title={t('online.game.confirm_undo.title', { name: props.name })}
          text={props.coName !== undefined ? t('online.three.confirm_undo.text', { name: props.name, co: props.coName }) : t('online.game.confirm_undo.text', { name: props.name })}
          confirm={t('online.game.confirm_undo.confirm')}
          cancel={t('online.common.cancel')}
          onConfirm={props.onConfirm}
          onCancel={props.onCancel}
        />
      )}
      {(props.confirm === 'end' || props.confirm === 'new') && (
        <ConfirmDialog
          title={props.coName !== undefined && !props.cancelsStart ? t('online.three.confirm_end.title', { name: props.name, co: props.coName }) : t('online.game.confirm_end.title', { name: props.name })}
          text={
            props.cancelsStart
              ? t('online.game.confirm_cancel.text', { name: props.name })
              : props.coName !== undefined
                ? t('online.three.confirm_end.text', { name: props.name, co: props.coName })
                : t('online.game.confirm_end.text', { name: props.name })
          }
          confirm={t('online.game.end')}
          cancel={t('online.common.cancel')}
          onConfirm={props.onConfirm}
          onCancel={props.onCancel}
        />
      )}
    </>
  );
}
