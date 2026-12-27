/**
 * W-IOS: the storage warning of a Safari tab on iPhone and iPad, before layer 1.
 * Origin: ADR 0007, W-IOS and row S2: "Show me how" shows the install instruction below the text and keeps W-IOS open; "Continue in Safari" closes it and shows layer 1; closing it in any
 * other way counts as "Not now". The instruction is the existing key `pwa.install.ios`. UI spec state 2.1, 2.2.
 * The two answers and the link to the privacy notice stand in the sticky foot, as in layer 1 (owner's decision of 2026-12-27).
 */
import { useState } from 'react';
import { i18n } from '../../i18n/i18n';
import { useOnlineT } from '../i18n/index';
import { FootNotice } from './ConsentSheet';
import { Ico } from './icons';
import { OnlineDialog } from './OnlineDialog';

export function IosStorageWarning(props: { onContinue: () => void; onClose: () => void; noticeHref?: string | undefined }): React.JSX.Element {
  const { t } = useOnlineT();
  const [how, setHow] = useState(false);
  return (
    <OnlineDialog
      title={t('online.ios.warning.title')}
      onEscape={props.onClose}
      className="ml-ol-sheet--consent"
      foot={
        <div className="ml-ol-sticky">
          <div className="ml-ol-pair">
            <button type="button" className="ml-btn" aria-expanded={how} onClick={() => setHow(true)}>
              <span>{t('online.ios.show_how')}</span>
            </button>
            <button type="button" className="ml-btn" onClick={props.onContinue}>
              <span>{t('online.ios.continue_safari')}</span>
            </button>
          </div>
          <FootNotice label={t('online.consent.layer1.privacy_notice')} noticeHref={props.noticeHref} />
        </div>
      }
    >
      <p>{t('online.ios.warning.text')}</p>
      {how && (
        <div className="ml-ol-msg" role="note">
          <Ico name="phone" />
          <div className="ml-ol-msg__body">
            <p>{i18n.t('pwa.install.ios')}</p>
          </div>
        </div>
      )}
    </OnlineDialog>
  );
}
