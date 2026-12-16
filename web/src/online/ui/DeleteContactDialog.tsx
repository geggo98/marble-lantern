/**
 * W-DELETE-CONTACT: the question when a contact is deleted (UI spec states 4.8, 4.10, 4.11; owner decision R6: the question comes every time).
 *
 * Origin: ADR 0007, W-DELETE-CONTACT ("Keep the games" has the focus when the dialog opens, so that Enter keeps them; the two choices have the same size and style; without saved games with this
 * contact the dialog shows only the first two sentences and [Delete] [Cancel]) and "Controls", row "Delete contact" (a game that runs with this contact ends first); the gallery (`delete_contact()`)
 * for the line of state 4.11. UI spec, "Accessibility", rule 1: a destructive confirmation starts on "Cancel", W-DELETE-CONTACT on "Keep the games".
 * Limits: the dialog only asks; the container counts the games, ends a running game first and writes the answer.
 */
import { useOnlineT } from '../i18n/index';
import { Ico } from './icons';
import { OnlineDialog } from './OnlineDialog';

export interface DeleteContactDialogProps {
  name: string;
  /** The number of saved games with this contact, games of three people included. */
  games: number;
  /** A game that is not over runs with this contact: the container ends it first. */
  runningGame: boolean;
  onKeep: () => void;
  onDeleteGames: () => void;
  /** The answer when there are no saved games. */
  onDelete: () => void;
  onCancel: () => void;
}

export function DeleteContactDialog(props: DeleteContactDialogProps): React.JSX.Element {
  const { t, tn } = useOnlineT();
  const { name } = props;
  const body = (
    <>
      <p>{t('online.contact.delete.text', { name })}</p>
      {props.runningGame && (
        <div className="ml-ol-msg" role="note">
          <Ico name="door" />
          <div className="ml-ol-msg__body">{t('online.contact.delete.running_game', { name })}</div>
        </div>
      )}
      {props.games > 0 && <p>{tn('online.contact.delete.games', props.games, { name })}</p>}
    </>
  );
  const foot =
    props.games > 0 ? (
      <>
        <div className="ml-ol-pair">
          <button type="button" className="ml-btn" data-autofocus="" onClick={props.onKeep}>
            <span>{t('online.contact.delete.keep')}</span>
          </button>
          <button type="button" className="ml-btn" onClick={props.onDeleteGames}>
            <span>{t('online.contact.delete.delete_games')}</span>
          </button>
        </div>
        <div className="ml-ol-stack">
          <button type="button" className="ml-btn ml-btn--quiet" onClick={props.onCancel}>
            <span>{t('online.common.cancel')}</span>
          </button>
        </div>
      </>
    ) : (
      <div className="ml-ol-pair">
        <button type="button" className="ml-btn" onClick={props.onDelete}>
          <Ico name="trash" />
          <span>{t('online.contact.delete.confirm')}</span>
        </button>
        <button type="button" className="ml-btn" data-autofocus="" onClick={props.onCancel}>
          <span>{t('online.common.cancel')}</span>
        </button>
      </div>
    );
  return (
    <OnlineDialog title={t('online.contact.delete.title', { name })} onEscape={props.onCancel} foot={foot}>
      {body}
    </OnlineDialog>
  );
}
