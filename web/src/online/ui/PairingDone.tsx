/**
 * "Contact added." (UI spec state 6.11; ADR 0006 text C10): the new contact in a row, no "verified" badge (owner decision 4: every contact passed the code comparison).
 * Origin: the gallery (`flow6()`, `added`). The new contact is online at once when both devices are connected (the presence word comes from the caller).
 */
import { useOnlineT } from '../i18n/index';
import { Ico } from './icons';
import { PresenceTag } from './PresenceTag';
import type { PresenceKind } from './PresenceTag';

export function PairingDone(props: { name: string; presenceKind: PresenceKind; strip: React.ReactNode; onBack: () => void }): React.JSX.Element {
  const { t } = useOnlineT();
  return (
    <main className="ml-ol-page">
      <h1 className="ml-ol-page__title">{t('online.pair.title', { name: props.name })}</h1>
      {props.strip}
      <div className="ml-ol-cols ml-ol-cols--narrow">
        <div className="ml-ol-col">
          <div className="ml-ol-msg ml-ol-msg--good">
            <Ico name="check" />
            <div className="ml-ol-msg__body">{t('online.pair.c10')}</div>
          </div>
          <ul className="ml-ol-list">
            <li className="ml-ol-item">
              <div className="ml-ol-item__main">
                <span className="ml-ol-item__name">{props.name}</span>
                <PresenceTag kind={props.presenceKind} />
              </div>
              <div className="ml-ol-item__acts" />
            </li>
          </ul>
          <div className="ml-ol-stack">
            <button type="button" className="ml-btn" onClick={props.onBack}>
              <span>{t('online.pair.back')}</span>
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
