/**
 * The screens of a challenge that arrives: the dialog with "Accept" and "Decline" (states 7.9, 7.27, 7.28), the dialog that says it ran out (7.19) and the notice during another screen (7.10).
 *
 * Origin: UI spec, flow 7; the game spec, "Draft texts for P6" (the seat is named by its turn, never by a colour; the answer button says "Accept", owner decision R2; the seconds count from the arrival,
 * R3; a continued game shows its start position and says that it is not new, R5); ADR 0007, rows S7, S8 and S19, W-CHALLENGE; the gallery (`incoming()`, `incoming_expired()`, `incoming_on_play()`).
 * Rationale: the dialog has no Escape handler, because Escape would decline for the player; the seconds are plain text and the announcer gets one sentence with the starting value (design rule 3).
 * Limits: a game of three people (the co-guest, the AI seat, `blocked`) belongs to slice 7.
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { OnlineVariant } from '../game/types.ts';
import { useOnlineT } from '../i18n/index';
import { BoardPreview, GameFacts, IpBlock, KindMarker, useAnnounceOnce, useSecondsLeft } from './challenge-parts';
import type { IpMode } from './challenge-parts';
import { Ico } from './icons';
import { OnlineDialog } from './OnlineDialog';

export interface IncomingChallengeDialogProps {
  name: string;
  strip: React.ReactNode;
  kind: 'new' | 'continued';
  start: readonly number[];
  variant: OnlineVariant;
  /** The seat of the receiver. */
  seat: 0 | 1 | 2;
  answerBy: number;
  clock?: () => number;
  ipMode: IpMode;
  /** The note above the challenge of 7.28: both challenged each other at the same time. */
  crossed?: boolean;
  onAccept: (choice: { hide: boolean }) => void;
  onDecline: () => void;
  onChangeIp: () => void;
  onAnnounce?: (sentence: string) => void;
}

export function IncomingChallengeDialog(props: IncomingChallengeDialogProps): React.JSX.Element {
  const { t, tn } = useOnlineT();
  const seconds = useSecondsLeft(props.answerBy, props.clock);
  const [hide, setHide] = useState(false);
  const continued = props.kind === 'continued';
  const seat = props.seat === 2 ? 1 : props.seat;
  const sentence = (n: number): string =>
    continued
      ? tn('online.game.incoming_continued', n, {
          name: props.name,
          k: props.start.length,
          // seat 0 moves at an even ply (game spec): who moves next is named by turn, not by a colour
          whoMovesNext: seat === props.start.length % 2 ? t('online.challenge.side.you_next') : t('online.challenge.side.they_next', { name: props.name }),
        })
      : tn('online.game.incoming_new', n, { name: props.name, whoBegins: seat === 0 ? t('online.challenge.begins_me') : t('online.challenge.begins_contact', { name: props.name }) });
  useAnnounceOnce(sentence(seconds), props.onAnnounce);
  return (
    <OnlineDialog
      title={t('online.challenge.incoming_title', { name: props.name })}
      focus="none"
      foot={
        <div className="ml-ol-pair">
          <button type="button" className="ml-btn ml-btn--primary" onClick={() => props.onAccept({ hide })}>
            <span>{t('online.game.accept')}</span>
          </button>
          <button type="button" className="ml-btn" onClick={props.onDecline}>
            <span>{t('online.game.decline')}</span>
          </button>
        </div>
      }
    >
      {props.strip}
      {props.crossed && (
        <div className="ml-ol-msg">
          <Ico name="info" />
          <div className="ml-ol-msg__body">{t('online.game.over.crossed', { name: props.name })}</div>
        </div>
      )}
      <KindMarker kind={props.kind} ply={props.start.length} />
      {continued && <BoardPreview variant={props.variant} start={props.start} localSeat={seat} />}
      <p>{sentence(seconds)}</p>
      <GameFacts variant={props.variant} />
      <p className="ml-ol-muted">{t('online.help.incoming_line')}</p>
      <IpBlock mode={props.ipMode} name={props.name} hide={hide} onHide={setHide} onChange={props.onChangeIp} />
    </OnlineDialog>
  );
}

export interface RanOutDialogProps {
  name: string;
  strip: React.ReactNode;
  onChallenge: () => void;
  onClose: () => void;
}
/** State 7.19: the window ended while the dialog was open; the text gives the two ways on. */
export function RanOutDialog(props: RanOutDialogProps): React.JSX.Element {
  const { t } = useOnlineT();
  return (
    <OnlineDialog
      title={t('online.challenge.incoming_title', { name: props.name })}
      onEscape={props.onClose}
      focus="none"
      foot={
        <div className="ml-ol-pair">
          <button type="button" className="ml-btn ml-btn--primary" onClick={props.onChallenge}>
            <Ico name="play" />
            <span>{t('online.challenge.title', { name: props.name })}</span>
          </button>
          <button type="button" className="ml-btn" onClick={props.onClose}>
            <span>{t('online.challenge.close')}</span>
          </button>
        </div>
      }
    >
      {props.strip}
      <div className="ml-ol-msg">
        <Ico name="wait" />
        <div className="ml-ol-msg__body">{t('online.challenge.ran_out', { name: props.name })}</div>
      </div>
    </OnlineDialog>
  );
}

export interface IncomingChallengeNoticeProps {
  name: string;
  kind: 'new' | 'continued';
  ply: number;
  answerBy: number;
  clock?: () => number;
  onShow: () => void;
  onDecline: () => void;
  onAnnounce?: (sentence: string) => void;
}
/**
 * State 7.10: a non-modal notice over the top edge. It is a popover in the top layer, so it takes no room in the page and moves nothing; it takes no focus; it holds no live region (the page's one
 * announcer gets its sentence once). `popover="manual"` is Baseline Newly available (2025-01-27): without it the notice stands in place at the top of the page.
 */
export function IncomingChallengeNotice(props: IncomingChallengeNoticeProps): React.JSX.Element {
  const { t, tn } = useOnlineT();
  const labelId = useId();
  const seconds = useSecondsLeft(props.answerBy, props.clock);
  const ref = useRef<HTMLDivElement>(null);
  const first = props.kind === 'new' ? t('online.challenge.notice.new', { name: props.name }) : t('online.challenge.notice.continued', { name: props.name, k: props.ply });
  useAnnounceOnce(`${first} ${tn('online.challenge.notice.stays', seconds)}`, props.onAnnounce);
  useEffect(() => {
    const el = ref.current;
    if (el && typeof el.showPopover === 'function') {
      try {
        el.showPopover();
      } catch {
        // already shown, or not connected yet: the notice then stands in place
      }
    }
  }, []);
  return (
    <div className="ml-ol-toasts">
      <span className="ml-visually-hidden" id={labelId}>
        {t('online.challenge.notice.region')}
      </span>
      <div className="ml-ol-toasts__region" role="region" aria-labelledby={labelId}>
        <div className="ml-ol-toast" popover="manual" ref={ref}>
          <p className="ml-ol-toast__title">
            <Ico name={props.kind === 'new' ? 'new' : 'branch'} />
            <span>{first}</span>
          </p>
          <p className="ml-ol-muted">{tn('online.challenge.notice.stays', seconds)}</p>
          <div className="ml-ol-pair">
            <button type="button" className="ml-btn ml-btn--primary" onClick={props.onShow}>
              <span>{t('online.challenge.show')}</span>
            </button>
            <button type="button" className="ml-btn" onClick={props.onDecline}>
              <span>{t('online.game.decline')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
