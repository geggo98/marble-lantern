/**
 * A pairing that ended: after the third wrong code (C8) and for every other end, the deadline included (C11) (UI spec states 6.9 and 6.13).
 * Origin: ADR 0006, "What the SAS screen says" (C8 "instead of "pairing failed"" because the player made the entries; C11 for every other abort) and "Errors"; the gallery (`flow6()`).
 * Criterion 67: only C8 (6.9) is an alert; C11 (6.13) is plain text, and the container's announcer speaks it.
 * Limits: the text names no cause that the device cannot know. "Make a new invite" starts at the name step of a new invite.
 */
import { useOnlineT } from '../i18n/index';
import { Ico } from './icons';

export function PairingEnded(props: { name: string; reason: 'C8' | 'C11' | 'invite-expired'; strip: React.ReactNode; onNewInvite: () => void; onBack: () => void }): React.JSX.Element {
  const { t } = useOnlineT();
  return (
    <main className="ml-ol-page">
      <h1 className="ml-ol-page__title">{t('online.pair.title', { name: props.name })}</h1>
      {props.strip}
      <div className="ml-ol-cols ml-ol-cols--narrow">
        <div className="ml-ol-col">
          <div className="ml-ol-msg ml-ol-msg--bad" {...(props.reason === 'C8' ? { role: 'alert' } : {})}>
            <Ico name="alert" />
            <div className="ml-ol-msg__body">
              {props.reason === 'invite-expired' ? (
                <>
                  <strong>{t('online.invite.expired.title')}</strong> {t('online.invite.expired.text', { name: props.name })}
                </>
              ) : (
                t(props.reason === 'C8' ? 'online.pair.c8' : 'online.pair.c11')
              )}
            </div>
          </div>
          <div className="ml-ol-stack">
            <button type="button" className="ml-btn ml-btn--primary" onClick={props.onNewInvite}>
              <Ico name="qr" />
              <span>{t(props.reason === 'invite-expired' ? 'online.invite.expired.new' : 'online.pair.new_invite')}</span>
            </button>
            <button type="button" className="ml-btn" onClick={props.onBack}>
              <span>{t('online.pair.back')}</span>
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
