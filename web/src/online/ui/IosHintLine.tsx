/**
 * The one-line hint of the lobby in a Safari tab on iPhone (UI spec state 4.9; ADR 0007 W-IOS, "one-line hint").
 * Origin: after consent the full W-IOS never blocks again; this line takes its place at the top of the lobby side. "Show me how" shows the install instruction (the key `pwa.install.ios`) and keeps the line.
 */
import { useState } from 'react';
import { i18n } from '../../i18n/i18n';
import { useOnlineT } from '../i18n/index';
import { Ico } from './icons';

export function IosHintLine(): React.JSX.Element {
  const { t } = useOnlineT();
  const [how, setHow] = useState(false);
  return (
    <div className="ml-ol-stack">
      <p className="ml-hint" role="note">
        <Ico name="phone" />
        <span>
          {t('online.ios.hint')}{' '}
          <button type="button" className="ml-ol-linkbutton" aria-expanded={how} onClick={() => setHow(true)}>
            {t('online.ios.show_how')}
          </button>
        </span>
      </p>
      {how && <p className="ml-ol-small">{i18n.t('pwa.install.ios')}</p>}
    </div>
  );
}
