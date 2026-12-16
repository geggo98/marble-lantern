/**
 * The page that stays behind layer 1 after "Not now", and before the online mode was ever turned on (state 1.3): one neutral button, no reminder, no badge.
 * Origin: ADR 0007 rows S1 and S5 and "What the app never does", items 2, 3 and 6; the gallery state 1.3 (the ellipsis tells that the button opens a screen and switches nothing yet).
 */
import { useOnlineT } from '../i18n/index';

export function OnlineOffPage({ onTurnOn, notice }: { onTurnOn: () => void; notice?: React.ReactNode }): React.JSX.Element {
  const { t } = useOnlineT();
  return (
    <main className="ml-ol-page">
      <h1 className="ml-ol-page__title">{t('online.lobby.title')}</h1>
      {notice}
      <div className="ml-ol-cols ml-ol-cols--narrow">
        <div className="ml-ol-col ml-ol-prose">
          <h2 className="ml-ol-section__title">{t('online.off.heading')}</h2>
          <p>{t('online.off.text')}</p>
          <div className="ml-ol-stack">
            <button type="button" className="ml-btn" onClick={onTurnOn}>
              <span>{t('online.off.turn_on')}</span>
            </button>
          </div>
          <p className="ml-ol-muted">{t('online.off.offline_works')}</p>
        </div>
      </div>
    </main>
  );
}
