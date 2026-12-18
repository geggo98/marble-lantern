/**
 * The screen of one pairing, chosen by the phase of its `PairingView`: the invite, "Opening the invite", the wait for the inviter, the code comparison, "Contact added" and the ends
 * (UI spec flows 5 and 6; the table "Results of `enterCode()`": `ended` shows the text that `PairingView.text` names).
 * Origin: contacts spec, "Pairing API for P6" (`PairingView.phase` and `.text`); ADR 0006, "What the SAS screen says" and "Errors". The join page and the app use this one component.
 * Limits: the container gives it the compact strip, the old contact's name for the replace question and the presence word of the new contact; it holds no state of the pairing.
 */
import { useEffect } from 'react';
import { useOnlineT } from '../i18n/index';
import type { EntryOutcome, PairingView } from '../contacts/pairing-runner.ts';
import { CodeCompare } from './CodeCompare';
import { InviteOpen } from './InviteOpen';
import { JoinPageView } from './JoinPageView';
import { PairingDone } from './PairingDone';
import { PairingEnded } from './PairingEnded';
import type { PresenceKind } from './PresenceTag';
import { ReplaceContactDialog } from './ReplaceContactDialog';
import { WaitingForInviter } from './WaitingForInviter';

export interface PairingScreenProps {
  view: PairingView;
  /** The compact `ConnectionStrip`. */
  strip: React.ReactNode;
  /** This tab is activated but not connected (state 5.12). */
  disconnected: boolean;
  host: string;
  standalone: boolean;
  /** The name of the contact that this pairing would replace (state 6.12). */
  oldName: string | null;
  /** The presence word of the new contact (state 6.11). */
  presenceKind: PresenceKind;
  now?: number;
  timeZone?: string;
  onBack: () => void;
  onCancel: () => void;
  onEnter: (typed: string) => Promise<EntryOutcome>;
  onDecideReplace: (replace: boolean) => void;
  onNewInvite: () => void;
  onAnnounce: (sentence: string) => void;
  /** "Open the game" of the ends "invalid" and "used": the join page goes to the app; inside the app it is the way back. */
  onOpenGame: () => void;
}

export function PairingScreen(props: PairingScreenProps): React.JSX.Element {
  const { view } = props;
  const { t } = useOnlineT();
  // The ends that are no alert (criterion 67: 5.10, 5.11 and 6.13) are plain text in the page; the announcer of the page speaks them once.
  const endText = view.phase !== 'ended' ? null : view.text === 'invalid-invite' ? t('online.join.invalid') : view.text === 'invite-used' ? t('online.join.used') : view.text === 'invite-expired' ? t('online.invite.expired.title') : view.text === 'C8' ? null : t('online.pair.c11');
  useEffect(() => {
    if (endText !== null) props.onAnnounce(endText);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per change of the text
  }, [endText]);
  switch (view.phase) {
    case 'preparing':
    case 'invite-open':
      return (
        <InviteOpen
          name={view.name}
          view={{ phase: view.phase, ...(view.link !== undefined ? { link: view.link } : {}), ...(view.qr ? { qr: view.qr } : {}), deadline: view.deadline, waitingForServer: view.waitingForServer }}
          strip={props.strip}
          disconnected={props.disconnected}
          host={props.host}
          {...(props.now !== undefined ? { now: props.now } : {})}
          {...(props.timeZone !== undefined ? { timeZone: props.timeZone } : {})}
          onBack={props.onBack}
          onCancel={props.onCancel}
          onAnnounce={props.onAnnounce}
        />
      );
    case 'reading-offer':
      return <JoinPageView stage="opening" name="" onName={() => undefined} onContinue={() => undefined} strip={props.strip} originCheck={false} onOpenGame={props.onOpenGame} />;
    case 'answered':
      return (
        <WaitingForInviter
          name={view.name}
          deadline={view.deadline}
          {...(props.now !== undefined ? { now: props.now } : {})}
          {...(props.timeZone !== undefined ? { timeZone: props.timeZone } : {})}
          strip={props.strip}
          onCancel={props.onCancel}
        />
      );
    case 'comparing':
    case 'waiting':
      return (
        <>
          <CodeCompare
            view={view}
            strip={props.strip}
            standalone={props.standalone}
            {...(props.now !== undefined ? { now: props.now } : {})}
            {...(props.timeZone !== undefined ? { timeZone: props.timeZone } : {})}
            onEnter={props.onEnter}
            onCancel={props.onCancel}
            onAnnounce={props.onAnnounce}
          />
          {view.needsReplaceDecision && <ReplaceContactDialog newName={view.name} oldName={props.oldName ?? view.name} onReplace={() => props.onDecideReplace(true)} onKeep={() => props.onDecideReplace(false)} />}
        </>
      );
    case 'added':
      return <PairingDone name={view.name} presenceKind={props.presenceKind} strip={props.strip} onBack={props.onBack} />;
    case 'ended':
      if (view.text === 'invalid-invite' || view.text === 'invite-used') {
        return <JoinPageView stage={view.text === 'invite-used' ? 'used' : 'invalid'} name="" onName={() => undefined} onContinue={() => undefined} strip={null} originCheck={false} onOpenGame={props.onOpenGame} />;
      }
      return <PairingEnded name={view.name} reason={view.text === 'C8' ? 'C8' : view.text === 'invite-expired' ? 'invite-expired' : 'C11'} strip={props.strip} onNewInvite={props.onNewInvite} onBack={props.onBack} />;
  }
}
