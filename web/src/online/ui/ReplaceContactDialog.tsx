/**
 * "Replace the contact?": a contact of this person's device exists already (UI spec state 6.12; ADR 0006 step 5; contacts spec, "Activation and replacement").
 * Origin: the gallery (`flow6()`, `replace`): the two answers weigh the same; "Keep old contact" ends the pairing, and the old contact stays unchanged in both cases until the new one activates.
 * Limits: the spec names no focus for this dialog. The focus stands on "Keep old contact", the answer that changes no stored contact; Escape answers nothing (the pairing waits for the answer).
 */
import { useOnlineT } from '../i18n/index';
import { OnlineDialog } from './OnlineDialog';

export function ReplaceContactDialog(props: { newName: string; oldName: string; onReplace: () => void; onKeep: () => void }): React.JSX.Element {
  const { t } = useOnlineT();
  return (
    <OnlineDialog
      title={t('online.pair.replace.title', { old: props.oldName })}
      foot={
        <div className="ml-ol-pair">
          <button type="button" className="ml-btn" onClick={props.onReplace}>
            <span>{t('online.pair.replace.confirm')}</span>
          </button>
          <button type="button" className="ml-btn" data-autofocus="" onClick={props.onKeep}>
            <span>{t('online.pair.replace.keep')}</span>
          </button>
        </div>
      }
    >
      <p>{t('online.pair.replace.text', { old: props.oldName, name: props.newName })}</p>
      <p className="ml-ol-muted">{t('online.pair.replace.note')}</p>
    </OnlineDialog>
  );
}
