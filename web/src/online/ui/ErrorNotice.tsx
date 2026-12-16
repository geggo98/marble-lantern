/**
 * The notices of the errors of the device data: a delete that another tab blocks (10.6), a damaged online identity (10.7) and data of a newer version of the app (10.8).
 * No `role="alert"`: it belongs to forms only (UI spec, criterion 67); the page's one announcer says what changed.
 */
import { useOnlineT } from '../i18n/index';
import type { OnlineKey } from '../i18n/index';
import { Ico } from './icons';

const TEXT: Record<'delete-blocked' | 'identity-damaged' | 'too-new' | 'contact-limit', OnlineKey> = {
  'delete-blocked': 'online.error.delete_blocked',
  'identity-damaged': 'online.error.identity_damaged',
  'too-new': 'online.error.too_new',
  'contact-limit': 'online.error.contact_limit',
};

/** `count`: the number that the notices of the contacts name (the limit of 96; the damaged contacts). */
export function ErrorNotice(props: { kind: keyof typeof TEXT | 'skipped-contacts'; count?: number; onReset?: () => void; onReload?: () => void }): React.JSX.Element {
  const { t, tn } = useOnlineT();
  const body = props.kind === 'skipped-contacts' ? tn('online.error.skipped_contacts', props.count ?? 0) : t(TEXT[props.kind], { n: props.count ?? 0 });
  return (
    <div className={props.kind === 'identity-damaged' || props.kind === 'contact-limit' ? 'ml-ol-msg ml-ol-msg--bad' : 'ml-ol-msg'}>
      <Ico name={props.kind === 'delete-blocked' ? 'wait' : props.kind === 'identity-damaged' || props.kind === 'skipped-contacts' || props.kind === 'contact-limit' ? 'alert' : 'info'} />
      <div className="ml-ol-msg__body">
        <p>{body}</p>
        {props.kind === 'identity-damaged' && props.onReset && (
          <div className="ml-ol-stack">
            <button type="button" className="ml-btn ml-btn--primary" onClick={props.onReset}>
              <Ico name="key" />
              <span>{t('online.consent.details.choices.reset')}</span>
            </button>
          </div>
        )}
        {props.kind === 'too-new' && props.onReload && (
          <div className="ml-ol-stack">
            <button type="button" className="ml-btn ml-btn--primary" onClick={props.onReload}>
              <Ico name="reconnect" />
              <span>{t('online.error.reload')}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
