/**
 * W-CHANGE: the consent text after a material change, which takes the place of layer 1 (ADR 0007, row S4). Two answers of the same component and variant as layer 1.
 * It starts on no answer button; Enter does nothing until one has focus.
 */
import { useOnlineT } from '../i18n/index';
import { AnswerPair } from './AnswerPair';
import { NoticeLink } from './ConsentSheet';
import { OnlineDialog } from './OnlineDialog';

export function ConsentChangeSheet(props: { onKeep: () => void; onTurnOff: () => void; noticeHref?: string | undefined }): React.JSX.Element {
  const { t } = useOnlineT();
  return (
    <OnlineDialog
      title={t('online.consent.change.title')}
      focus="none"
      className="ml-ol-sheet--consent"
      foot={
        <div className="ml-ol-sticky">
          <AnswerPair first={{ label: t('online.consent.change.keep'), onClick: props.onKeep }} second={{ label: t('online.consent.change.turn_off'), onClick: props.onTurnOff }} />
        </div>
      }
    >
      <p>{t('online.consent.change.intro')}</p>
      <ul className="ml-ol-bullets">
        <li>{t('online.consent.change.lines')}</li>
      </ul>
      <p>{t('online.consent.change.paused')}</p>
      <div className="ml-ol-links">
        <NoticeLink label={t('online.consent.change.full_notice')} noticeHref={props.noticeHref} />
      </div>
    </OnlineDialog>
  );
}
