/**
 * The invitee waits until the inviter has confirmed the answer (UI spec state 6.3; contacts spec, state Answered).
 * Origin: the gallery (`flow6()`, `b_wait`); ADR 0006, "Deadline and lifetimes" (the pairing survives a closed page; the deadline is at least 24 hours away).
 * Limits: there is no code yet, so there is no field; the screen carries no navigation (the join page has none), and the caller decides the frame.
 */
import { useOnlineT } from '../i18n/index';
import { Ico } from './icons';
import { possessive } from './names';
import { formatWhen } from './time';

export function WaitingForInviter(props: { name: string; deadline: number; now?: number; timeZone?: string; strip: React.ReactNode; onCancel: () => void }): React.JSX.Element {
  const { t, language } = useOnlineT();
  const name = props.name;
  return (
    <main className="ml-ol-page">
      <h1 className="ml-ol-page__title">{t('online.pair.title', { name })}</h1>
      {props.strip}
      <div className="ml-ol-cols ml-ol-cols--narrow">
        <div className="ml-ol-col">
          <div className="ml-ol-msg">
            <Ico name="wait" />
            <div className="ml-ol-msg__body">
              <span className="ml-ol-who">
                <span className="ml-spinner" aria-hidden="true" />
                {t('online.pair.waiting_inviter.title', { namePoss: possessive(name, language) })}
              </span>
              <p>{t('online.pair.waiting_inviter.text', { name, when: formatWhen(props.deadline, props.now ?? Date.now(), language, props.timeZone) })}</p>
            </div>
          </div>
          <button type="button" className="ml-btn" onClick={props.onCancel}>
            <span>{t('online.pair.cancel')}</span>
          </button>
        </div>
      </div>
    </main>
  );
}
