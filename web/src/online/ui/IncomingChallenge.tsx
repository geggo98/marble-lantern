/**
 * The screens of a challenge that arrives: the dialog with "Accept" and "Decline" (states 7.9, 7.27, 7.28), the dialog that says it ran out (7.19) and the notice during another screen (7.10).
 *
 * Origin: UI spec, flow 7; the game spec, "Draft texts for P6" (the seat is named by its turn, never by a colour; the answer button says "Accept", owner decision R2; the seconds count from the arrival,
 * R3; a continued game shows its start position and says that it is not new, R5); ADR 0007, rows S7, S8 and S19, W-CHALLENGE; the gallery (`incoming()`, `incoming_expired()`, `incoming_on_play()`).
 * Rationale: the dialog has no Escape handler, because Escape would decline for the player; the seconds are plain text and the announcer gets one sentence with the starting value (design rule 3).
 * Limits: a game of three people shows the co-guest, one IP notice per co-player and, when `blocked`, "Accept" with `aria-disabled` and the line that says why (help spec, "Invitation with two guests", rules 3 and 4);
 * the guest sends DECLINE only when its player declines or the window ends, so a blocked prompt sends nothing by itself. The sentences of a continued game of three wait for a writer (`[[TEXT NEEDED]]`).
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { OnlineVariant } from '../game/types.ts';
import { useOnlineT } from '../i18n/index';
import { useT } from '../../ui/texts';
import { BoardPreview, GameFacts, IpBlock, KindMarker, useAnnounceOnce, useSecondsLeft } from './challenge-parts';
import type { IpMode } from './challenge-parts';
import { Ico } from './icons';
import { OnlineDialog } from './OnlineDialog';

export type ThirdPlayer =
  | { kind: 'none' }
  | { kind: 'ai'; strength: number }
  | { kind: 'person'; name: string | null; ipMode: IpMode; onChangeIp: () => void };

export interface IncomingChallengeDialogProps {
  name: string;
  strip: React.ReactNode;
  kind: 'new' | 'continued';
  start: readonly number[];
  variant: OnlineVariant;
  /** The seat of the receiver. */
  seat: 0 | 1 | 2;
  /** The seat of the challenger; needed for a game of three, where it tells who holds seat 0. */
  hostSeat?: 0 | 1 | 2;
  /** The third seat of a game of three: the AI with its strength, or the co-guest (`name` is `null` when the co-guest is no contact of this player). Absent or `none`: a game of two. */
  third?: ThirdPlayer;
  /** Why the player cannot accept now (the view's `blocked`); the prompt then shows with "Accept" disabled and the line that says why. */
  blocked?: 'not-a-contact' | 'hidden' | null;
  answerBy: number;
  clock?: () => number;
  ipMode: IpMode;
  /** The note above the challenge of 7.28: both challenged each other at the same time. */
  crossed?: boolean;
  /** `coHide`: the box of the co-guest's notice, only in a game of three with a person. */
  onAccept: (choice: { hide: boolean; coHide?: boolean }) => void;
  onDecline: () => void;
  onChangeIp: () => void;
  onAnnounce?: (sentence: string) => void;
}

export function IncomingChallengeDialog(props: IncomingChallengeDialogProps): React.JSX.Element {
  const { t, tn } = useOnlineT();
  const { t: tx } = useT();
  const seconds = useSecondsLeft(props.answerBy, props.clock);
  const [hide, setHide] = useState(false);
  const [coHide, setCoHide] = useState(false);
  const whyId = useId();
  const third = props.third ?? { kind: 'none' as const };
  const three = third.kind !== 'none';
  const continued = props.kind === 'continued';
  const seat = props.seat === 2 && !three ? 1 : props.seat;
  const blocked = three ? (props.blocked ?? null) : null;
  const coName = third.kind === 'person' ? (third.name ?? t('online.three.unknown_player')) : '';
  /** Who sits on a seat of a game of three: this player, the challenger or the third player. */
  const holder = (s: number): 'you' | 'host' | 'third' => (s === props.seat ? 'you' : s === (props.hostSeat ?? 0) ? 'host' : 'third');
  const begins = (s: number): string => {
    const h = holder(s);
    return h === 'you' ? t('online.challenge.begins_me') : h === 'host' ? t('online.challenge.begins_contact', { name: props.name }) : third.kind === 'ai' ? t('online.three.begins_ai') : t('online.challenge.begins_contact', { name: coName });
  };
  const movesNext = (s: number): string => {
    const h = holder(s);
    return h === 'you' ? t('online.challenge.side.you_next') : h === 'host' ? t('online.challenge.side.they_next', { name: props.name }) : third.kind === 'ai' ? t('online.three.ai_moves_next') : t('online.challenge.side.they_next', { name: coName });
  };
  const sentence = (n: number): string => {
    if (three) {
      // seat 0 moves at an even ply; in a game of three the seat on move is the ply modulo 3 (game spec)
      const ply = props.start.length;
      const strength = third.kind === 'ai' ? tx(`level_${third.strength + 1}` as 'level_1') : '';
      if (continued) return tn(third.kind === 'ai' ? 'online.three.incoming_continued_ai' : 'online.three.incoming_continued', n, { name: props.name, co: coName, strength, k: ply, whoMovesNext: movesNext(ply % 3) });
      return tn(third.kind === 'ai' ? 'online.three.incoming_ai' : 'online.three.incoming_new', n, { name: props.name, co: coName, strength, whoBegins: begins(0) });
    }
    return continued
      ? tn('online.game.incoming_continued', n, {
          name: props.name,
          k: props.start.length,
          // seat 0 moves at an even ply (game spec): who moves next is named by turn, not by a colour
          whoMovesNext: seat === props.start.length % 2 ? t('online.challenge.side.you_next') : t('online.challenge.side.they_next', { name: props.name }),
        })
      : tn('online.game.incoming_new', n, { name: props.name, whoBegins: seat === 0 ? t('online.challenge.begins_me') : t('online.challenge.begins_contact', { name: props.name }) });
  };
  useAnnounceOnce(sentence(seconds), props.onAnnounce);
  const accept = (): void => {
    if (blocked) return; // the prompt stands, but the game cannot connect: only "Decline" (or the end of the window) answers
    props.onAccept(third.kind === 'person' ? { hide, coHide } : { hide });
  };
  const globalHide = props.ipMode === 'global';
  return (
    <OnlineDialog
      title={t('online.challenge.incoming_title', { name: props.name })}
      focus="none"
      foot={
        <div className="ml-ol-pair">
          <button type="button" className="ml-btn ml-btn--primary" onClick={accept} {...(blocked ? { 'aria-disabled': 'true', 'aria-describedby': whyId } : {})}>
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
      {continued && <BoardPreview variant={props.variant} start={props.start} localSeat={three ? props.seat : (seat as 0 | 1)} {...(three ? { players: 3 as const } : {})} />}
      <p>{sentence(seconds)}</p>
      {blocked && (
        <div className="ml-ol-msg">
          <Ico name="alert" />
          <p className="ml-ol-msg__body" id={whyId}>
            {blocked === 'hidden' ? t('online.three.blocked_hidden', { name: coName }) : t('online.three.blocked_not_contact')}
          </p>
        </div>
      )}
      <GameFacts variant={props.variant} />
      <p className="ml-ol-muted">{t('online.help.incoming_line')}</p>
      {third.kind === 'person' && blocked !== 'not-a-contact' && <p className="ml-ol-small">{t(globalHide ? 'online.three.ip_line_global' : 'online.three.ip_line', { name: props.name, co: coName })}</p>}
      {!(three && third.kind === 'person' && globalHide) && <IpBlock mode={props.ipMode} name={props.name} hide={hide} onHide={setHide} onChange={props.onChangeIp} />}
      {third.kind === 'person' && blocked !== 'not-a-contact' && !globalHide && <IpBlock mode={third.ipMode} name={coName} hide={coHide} onHide={setCoHide} onChange={third.onChangeIp} />}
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
