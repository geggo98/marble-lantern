/**
 * W-OFF: what the player sees after turning the online mode off: "Keep for later" or "Delete now". Closing it without a choice counts as "Keep for later" (ADR 0007, row S11).
 * The connections are closed before this sheet shows (criterion 7): the caller does that; this component only asks.
 */
import { useOnlineT } from '../i18n/index';
import { AnswerPair } from './AnswerPair';
import { OnlineDialog } from './OnlineDialog';

export function WithdrawSheet(props: { onKeep: () => void; onDelete: () => void }): React.JSX.Element {
  const { t } = useOnlineT();
  return (
    <OnlineDialog
      title={t('online.off_sheet.title')}
      onEscape={props.onKeep}
      foot={<AnswerPair first={{ label: t('online.off_sheet.keep'), onClick: props.onKeep }} second={{ label: t('online.off_sheet.delete_now'), onClick: props.onDelete }} />}
    >
      <p>{t('online.off_sheet.text')}</p>
    </OnlineDialog>
  );
}
