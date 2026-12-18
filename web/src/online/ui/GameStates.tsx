/**
 * The screens that follow a challenge that this player sent, until the game plays: the wait for the answer (7.5, 7.26), the ends that did not start a game (7.6 to 7.8, 7.20 to 7.23, 7.28),
 * the steps of the start (7.11, 7.18), the relay that does not work (7.12 to 7.17, 10.10) and the question about a stopped game (7.24).
 *
 * Origin: UI spec, flow 7; the game spec, "Draft texts for P6" (one text per reason) and rules 5, 6 and 10; ADR 0007, rows S10 and S19 and W-RELAY-BUSY; the gallery (`challenge_wait()`, `starting()`,
 * `start_retrying()`, `relay_busy()`, `suspended_first()`); gap G6 (a first try that failed ends with `leave()`).
 * Rationale: the seconds of the wait are plain text outside every live region (criterion 29); the two answers of W-RELAY-BUSY weigh the same and neither is the default (design rule 7).
 * Limits: a game of three people names both guests (`coName`) on the wait and the end, and the end with one guest missing offers the AI instead of that guest (help spec, "Invitation with two guests", rule 6).
 * The start of a game of three people (one step per co-player) still shows the one line of the first link: the view of `starting` does not say which of the links passed.
 */
import type { OnlineVariant, RelayLine, SessionState } from '../game/types.ts';
import { useOnlineT } from '../i18n/index';
import { GameFacts, KindMarker, useAnnounceOnce, useSecondsLeft } from './challenge-parts';
import { Ico } from './icons';
import { OnlineDialog } from './OnlineDialog';
import { formatLocalTime, nextUtcMidnight } from './time';

export interface ChallengeWaitingProps {
  name: string;
  /** The second guest of a game of three: the screen then waits for both answers. */
  coName?: string;
  strip: React.ReactNode;
  kind: 'new' | 'continued';
  startPly: number;
  variant: OnlineVariant;
  answerBy: number;
  clock?: () => number;
  onWithdraw: () => void;
  onAnnounce?: (sentence: string) => void;
}
export function ChallengeWaiting(props: ChallengeWaitingProps): React.JSX.Element {
  const { t, tn } = useOnlineT();
  const seconds = useSecondsLeft(props.answerBy, props.clock);
  const co = props.coName;
  const sentence = (n: number): string =>
    co !== undefined
      ? props.kind === 'new'
        ? tn('online.three.challenging', n, { name: props.name, co })
        : tn('online.three.challenging_continued', n, { name: props.name, co, k: props.startPly })
      : props.kind === 'new'
        ? tn('online.game.challenging_new', n, { name: props.name })
        : tn('online.game.challenging_continued', n, { name: props.name, k: props.startPly });
  useAnnounceOnce(sentence(seconds), props.onAnnounce);
  return (
    <OnlineDialog
      title={co !== undefined ? t('online.three.title', { name: props.name, co }) : t('online.challenge.title', { name: props.name })}
      focus="none"
      foot={
        <div className="ml-ol-stack">
          <button type="button" className="ml-btn" onClick={props.onWithdraw}>
            <span>{t('online.challenge.withdraw')}</span>
          </button>
        </div>
      }
    >
      {props.strip}
      <KindMarker kind={props.kind} ply={props.startPly} />
      <GameFacts variant={props.variant} />
      <div className="ml-ol-msg">
        <Ico name="wait" />
        <div className="ml-ol-msg__body">
          <p className="ml-ol-who">
            <span className="ml-spinner" aria-hidden="true" />
            {sentence(seconds)}
          </p>
        </div>
      </div>
    </OnlineDialog>
  );
}

export type NotStartedDetail = 'declined' | 'no-answer' | 'offline' | 'offline-three' | 'busy' | 'unsupported' | 'cancelled' | 'opponent-cancelled' | 'start-failed' | 'crossed';
const OVER_KEY = {
  declined: 'online.game.over.declined',
  'no-answer': 'online.game.over.no_answer',
  offline: 'online.challenge.offline',
  'offline-three': 'online.three.offline', // a game of three: the result does not say which guest is gone, so the card names both
  busy: 'online.game.over.busy',
  unsupported: 'online.game.over.unsupported',
  cancelled: 'online.game.over.cancelled',
  'opponent-cancelled': 'online.game.over.cancelled', // one text for both: the app does not say which side cancelled (gallery 7.22)
  'start-failed': 'online.game.over.start_failed',
  crossed: 'online.game.over.crossed',
} as const;
export interface NotStartedCardProps {
  name: string;
  /** "Play with the AI instead of {name}" after a guest of a game of three declined, did not answer or was busy: the guest that is missing, and what the button does. */
  aiInstead?: { name: string; onPlay: () => void; error: string | null };
  /** The second guest of a game of three (`{co}` of its texts). */
  coName?: string;
  /** The names of both guests of a game of three, for the title. */
  both?: readonly [string, string];
  strip: React.ReactNode;
  kind: 'new' | 'continued';
  startPly: number;
  variant: OnlineVariant;
  detail: NotStartedDetail;
  onClose: () => void;
  onAnnounce?: (sentence: string) => void;
}
export function NotStartedCard(props: NotStartedCardProps): React.JSX.Element {
  const { t } = useOnlineT();
  const line = t(OVER_KEY[props.detail], { name: props.name, co: props.coName ?? '' });
  useAnnounceOnce(line, props.onAnnounce);
  return (
    <OnlineDialog
      title={props.both ? t('online.three.title', { name: props.both[0], co: props.both[1] }) : t('online.challenge.title', { name: props.name })}
      onEscape={props.onClose}
      foot={
        <div className="ml-ol-stack">
          {props.aiInstead && (
            <button type="button" className="ml-btn ml-btn--primary" onClick={props.aiInstead.onPlay}>
              <span>{t('online.three.ai_instead', { name: props.aiInstead.name })}</span>
            </button>
          )}
          <button type="button" className={`ml-btn${props.aiInstead ? '' : ' ml-btn--primary'}`} data-autofocus="" onClick={props.onClose}>
            <span>{t('online.pair.back')}</span>
          </button>
          {props.aiInstead?.error && (
            <p className="ml-ol-msg ml-ol-msg--bad" role="alert">
              <Ico name="alert" />
              <span className="ml-ol-msg__body">{props.aiInstead.error}</span>
            </p>
          )}
        </div>
      }
    >
      {props.strip}
      <KindMarker kind={props.kind} ply={props.startPly} />
      <GameFacts variant={props.variant} />
      <div className="ml-ol-msg">
        <Ico name="info" />
        <div className="ml-ol-msg__body">{line}</div>
      </div>
    </OnlineDialog>
  );
}

export interface StartingStepsProps {
  name: string;
  strip: React.ReactNode;
  session: SessionState | null;
  /** "Cancel" (a game that is starting) or "Try later" (after a first try that failed): both call `leave()` (gap G6). */
  onCancel: () => void;
}
export function StartingSteps(props: StartingStepsProps): React.JSX.Element {
  const { t } = useOnlineT();
  const failed = props.session?.kind === 'failed';
  const active = props.session?.kind === 'handshake' ? 2 : props.session?.kind === 'open' ? 3 : 1;
  const steps = [
    t('online.starting.step.accepted'),
    t('online.starting.step.connected', { name: props.name }),
    t('online.starting.step.keys'),
    t('online.starting.step.board'),
  ];
  const connecting = t('online.game.starting', { name: props.name });
  return (
    <OnlineDialog
      title={t('online.starting.title', { name: props.name })}
      focus="none"
      foot={
        <div className="ml-ol-stack">
          <button type="button" className="ml-btn" onClick={props.onCancel}>
            <span>{failed ? t('online.starting.try_later') : t('online.common.cancel')}</span>
          </button>
        </div>
      }
    >
      {props.strip}
      {failed ? (
        <div className="ml-ol-msg">
          <Ico name="wait" />
          <div className="ml-ol-msg__body">
            <p className="ml-ol-who">
              <span className="ml-spinner" aria-hidden="true" />
              {connecting}
            </p>
            <p>{t('online.starting.retrying')}</p>
          </div>
        </div>
      ) : (
        <>
          <p>{connecting}</p>
          <ol className="ml-ol-steps">
            {steps.map((label, i) => {
              const state = i < active ? 'done' : i === active ? 'active' : 'pending';
              return (
                <li key={label} className="ml-ol-step" data-state={state} {...(state === 'active' ? { 'aria-current': 'step' as const } : {})}>
                  {state === 'done' ? <Ico name="check" /> : state === 'active' ? <span className="ml-spinner" aria-hidden="true" /> : <span className="ml-ol-step__dot" aria-hidden="true" />}
                  <span>{label}</span>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </OnlineDialog>
  );
}

export interface RelayBusyDialogProps {
  line: RelayLine;
  name: string;
  /** Line F: when the limits restart; without it the next 00:00 UTC. */
  restartAt: number | null;
  clock?: () => number;
  timeZone?: string;
  onTryLater: () => void;
  onDirectOnce: () => void;
}
const RELAY_KEY = {
  A: 'online.relay.busy.a',
  B: 'online.relay.busy.b',
  C: 'online.relay.busy.c',
  D: 'online.relay.busy.d',
  E: 'online.relay.busy.e',
  F: 'online.relay.busy.f',
} as const;
export function RelayBusyDialog(props: RelayBusyDialogProps): React.JSX.Element {
  const { t, language } = useOnlineT();
  const now = (props.clock ?? Date.now)();
  // lines A and E: the daily budgets restart at 00:00 UTC; line F: the room or the pair limit decides, else the latest time at which every counter has restarted (ADR 0007, W-RELAY-BUSY)
  const restart = props.line === 'F' && props.restartAt !== null ? props.restartAt : nextUtcMidnight(now);
  return (
    <OnlineDialog
      title={t('online.relay.busy.title')}
      foot={
        <div className="ml-ol-pair">
          <button type="button" className="ml-btn" onClick={props.onTryLater}>
            <span>{t('online.relay.try_later')}</span>
          </button>
          <button type="button" className="ml-btn" onClick={props.onDirectOnce}>
            <span>{t('online.relay.direct_once')}</span>
          </button>
        </div>
      }
    >
      <p>{t(RELAY_KEY[props.line], { name: props.name, time: formatLocalTime(restart, language, props.timeZone) })}</p>
      <p>{t('online.relay.busy.or_direct', { name: props.name })}</p>
    </OnlineDialog>
  );
}

export interface SuspendedConfirmProps {
  suspendedName: string;
  targetName: string;
  action: 'challenge' | 'accept';
  onConfirm: () => void;
  onCancel: () => void;
}
/** State 7.24: a stopped game ends before a new one starts (game spec, rule 6); the question starts on "Cancel" (UI spec, "Accessibility", rule 1). */
export function SuspendedConfirm(props: SuspendedConfirmProps): React.JSX.Element {
  const { t } = useOnlineT();
  const confirm =
    props.action === 'challenge'
      ? t('online.game.confirm_cancel_suspended.confirm_challenge', { name: props.targetName })
      : t('online.game.confirm_cancel_suspended.confirm_accept', { name: props.suspendedName, other: props.targetName });
  return (
    <OnlineDialog
      title={t('online.game.confirm_cancel_suspended.title', { name: props.suspendedName })}
      onEscape={props.onCancel}
      foot={
        <div className="ml-ol-pair">
          <button type="button" className="ml-btn" onClick={props.onConfirm}>
            <span>{confirm}</span>
          </button>
          <button type="button" className="ml-btn" data-autofocus="" onClick={props.onCancel}>
            <span>{t('online.common.cancel')}</span>
          </button>
        </div>
      }
    >
      <p>{t('online.game.confirm_cancel_suspended.text', { name: props.suspendedName })}</p>
      <p>{t('online.game.confirm_cancel_suspended.ends', { name: props.suspendedName })}</p>
    </OnlineDialog>
  );
}
