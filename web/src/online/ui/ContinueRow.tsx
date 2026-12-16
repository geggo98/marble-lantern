/**
 * "Continue from here" in a live game: the card with the button and, after a tap, the question that says what the co-players will see.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, state 11.4 (slot `menuRows`) and criterion 37; the help spec, "Draft texts for P6" (the confirmation: the position opens in a new tab with all analysis,
 * the other players see AI help for the next move); the gallery (`flows_b.py`, `game_screen()`: the card "This position", the button and `NEW_TAB`).
 * Rationale: the new tab holds all analysis, which counts as AI help from the click until the player's next move (R12): the player is told before the co-players learn it.
 * Limits: the container calls `continueFromHere()` and opens the tab after the confirmation; this component only asks.
 */
import { useOnlineT } from '../i18n/index';
import { ConfirmDialog } from './ConfirmDialog';
import { Ico } from './icons';

export interface ContinueRowProps {
  name: string;
  confirming: boolean;
  onAsk: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ContinueRow(props: ContinueRowProps): React.JSX.Element {
  const { t } = useOnlineT();
  return (
    <section className="ml-card ml-ol-section">
      <h2 className="ml-card__title">{t('online.continue.here_row.title')}</h2>
      <div className="ml-ol-stack">
        <button type="button" className="ml-btn" onClick={props.onAsk}>
          <Ico name="ext" />
          <span>{t('online.continue.here_row.button')}</span>
        </button>
      </div>
      <p className="ml-ol-muted">{t('online.continue.here_row.note', { name: props.name })}</p>
      {props.confirming && (
        <ConfirmDialog
          title={t('online.continue.here_row.button')}
          text={t('online.help.continue_confirm.text')}
          confirm={t('online.help.continue_confirm.confirm')}
          cancel={t('online.common.cancel')}
          onConfirm={props.onConfirm}
          onCancel={props.onCancel}
        />
      )}
    </section>
  );
}
