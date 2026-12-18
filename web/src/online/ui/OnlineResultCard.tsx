/**
 * The result card of an online game: how it ended, the help summary per person, and the actions after it.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, flow 8 (states 8.10 to 8.12, 8.21 to 8.23), flow 12 (state 12.7), slot `result` and criterion 43; the gallery (`flows_b.py`: `result_card()`, `ended_card()`,
 * `end_actions()`); the game spec, "Draft texts for P6" (one text per reason; "a finished game that could not be stored"); the help spec, "What each side shows" (AI help in [m] of [n] moves, per person).
 * Rationale: the card says the result in words, then what the help was (so a result never hides how it was reached), then what the player can do: a new challenge, continue from this position, copy the link, go back.
 * "Copy link" shows what it did in words: copied, not possible here (the link stands as selectable text and the button goes for this page load), or failed (the button stays).
 * After a take-back (R15; help spec, Part G, "The over card after a take-back"; UI spec, criterion 87) the same card shows the warning: its own heading and line, and the two restart buttons "Continue from the position
 * after the take-back" (the default, with the focus) and "Continue from the original position".
 * Limits: the card is no live region (the page has one announcer, which the bridge feeds once per end). After a desync it also shows the cause, when it is known, and the two buttons that open "Continue this game?" at the common
 * position (the default, with the focus) or at the side's own position (UI slice 5, state 8.12, criterion 50; the help spec, "Restarting a desynced game"); "Continue from here" gives way to them, because "Continue from my position" does its job.
 */
import { useEffect, useRef } from 'react';
import { useT } from '../../ui/texts';
import { useOnlineT } from '../i18n/index';
import type { OnlineKey } from '../i18n/index';
import type { GameView } from '../game/types.ts';
import { helpSummary } from './help-summary';
import { overWords } from './over-text';
import type { BoardEnd } from './over-text';
import { Ico, Piece } from './icons';

export type { BoardEnd } from './over-text';

/** The text of each cause of a desync (the help spec, "Retries and restart"); an END `desync` carries none. */
const CAUSE_KEY: Record<NonNullable<Extract<GameView, { phase: 'over' }>['cause']>, OnlineKey> = {
  mismatch: 'online.restart.cause.mismatch',
  'illegal-move': 'online.restart.cause.rules',
  rules: 'online.restart.cause.rules',
  conflict: 'online.restart.cause.conflict',
  'wrong-ply': 'online.restart.cause.protocol',
  'not-your-turn': 'online.restart.cause.protocol',
  protocol: 'online.restart.cause.protocol',
};

export interface OnlineResultCardProps {
  game: Extract<GameView, { phase: 'over' }>;
  name: string;
  /** A game of three: the name of a seat (the headline names the seat that resigned or left). */
  seatName?: (seat: number) => string;
  /** A game of three: the name of the other co-player (`name` is the first), for the line of the card after this side's own take-back. */
  coName?: string;
  /** For `board`: the outcome on the controller. */
  board: BoardEnd | null;
  /** The result of the last "Copy link", or `null` before one. */
  copy: null | 'copied' | 'unsupported' | 'failed';
  /** The player ended the game by hand: the headline takes the focus when the card appears (the button that opened the question is disabled by then). */
  focusHeading?: boolean;
  /** The address of the game: shown as selectable text when the browser cannot copy. */
  link: string;
  /** After a desync or a take-back: the two restart buttons (state 8.12). `commonPly` is k, the common position or the position after the take-back; `ownPly` is m, the length of this side's history; with k = m only the first button shows. */
  restart?: { commonPly: number; ownPly: number; onCommon: () => void; onMine: () => void };
  onNewChallenge: () => void;
  onContinue: () => void;
  onCopy: () => void;
  onBack: () => void;
}

export function OnlineResultCard(props: OnlineResultCardProps): React.JSX.Element {
  const { t, tn } = useOnlineT();
  const eager = useT().t;
  const { game, name } = props;
  // a game of three: the seat that took back is named by its own contact, never by the game's first one (gap G12)
  const undoerName = game.players === 3 && game.by !== null && props.seatName ? props.seatName(game.by) : name;
  const heading = useRef<HTMLHeadingElement | null>(null);
  const common = useRef<HTMLButtonElement | null>(null);
  const takeBack = game.reason === 'undone' || game.reason === 'opponent-undid';
  const restart = game.reason === 'desync' || takeBack ? props.restart : undefined;
  useEffect(() => {
    // after a desync the first restart button has the focus (the default of owner decision R14); otherwise the headline takes it when the player ended the game by hand
    if (restart) common.current?.focus({ preventScroll: true });
    else if (props.focusHeading) heading.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the card appears
  }, []);
  const words = overWords(game, name, props.board, { t, tn: (base, n) => tn(base, n), eager }, props.seatName);
  const ended = words === null;
  const youName = t('online.game.seat.you');
  const summary = helpSummary(game.levels, game.players).flatMap((s) => {
    const seat = game.seats[s.seat];
    if (!seat || seat.who === 'ai') return [];
    return [{ seat: s.seat, line: tn('online.help.summary', s.moves, { name: seat.who === 'local' ? youName : name, m: s.ai, n: s.moves }) }];
  });
  const help = (
    <ul className="ml-ol-steps" data-help-summary="">
      {summary.map((s) => (
        <li key={s.seat} className="ml-ol-who">
          {s.line}
        </li>
      ))}
    </ul>
  );
  const notSaved = !game.saved && (
    <div className="ml-ol-msg" data-not-saved="">
      <Ico name="alert" />
      <div className="ml-ol-msg__body">
        <p>{t('online.game.not_saved')}</p>
      </div>
    </div>
  );
  const copyLine =
    props.copy === null ? null : (
      <p className="ml-ol-muted" data-copy-line="">
        {props.copy === 'copied' ? t('online.invite.copied') : props.copy === 'failed' ? t('online.common.copy_failed') : t('online.invite.no_copy')}
        {props.copy === 'unsupported' && (
          <>
            {' '}
            <span className="ml-ol-code__link" data-copy-link="">
              {props.link}
            </span>
          </>
        )}
      </p>
    );
  const actions = (
    <div className="ml-alert__actions ml-ol-endacts">
      <button type="button" className="ml-btn ml-btn--primary" onClick={props.onNewChallenge}>
        <Ico name="play" />
        <span>{t('online.game.new_challenge')}</span>
      </button>
      {!restart && (
        <button type="button" className="ml-btn" onClick={props.onContinue}>
          <Ico name="branch" />
          <span>{t('online.game.continue_here')}</span>
        </button>
      )}
      {props.copy !== 'unsupported' && (
        <button type="button" className="ml-btn" onClick={props.onCopy}>
          <Ico name="link" />
          <span>{t('online.game.copy_link')}</span>
        </button>
      )}
      <button type="button" className="ml-btn ml-btn--quiet" onClick={props.onBack}>
        <span>{t('online.game.back_to_lobby')}</span>
      </button>
    </div>
  );
  if (ended) {
    const cause = game.reason === 'desync' ? game.cause : null;
    const causeKey = cause === null ? null : CAUSE_KEY[cause];
    const title = game.reason === 'undone' ? t('online.game.over.undone') : game.reason === 'opponent-undid' ? t('online.game.over.opponent_undid', { name: undoerName }) : t('online.game.over.ended_title');
    const why = takeBack ? null : game.reason === 'desync' ? t(game.players === 3 ? 'online.three.over.desync' : 'online.game.over.desync', { name }) : game.reason === 'local-error' ? t('online.game.over.local_error') : t('online.game.over.cancelled');
    return (
      <section className="ml-alert">
        <Ico name="alert" />
        <div className="ml-alert__body">
          <h2 ref={heading} tabIndex={-1} className="ml-alert__title">{title}</h2>
          {why !== null && <p>{why}</p>}
          {causeKey && (
            <p data-cause="">{t(causeKey, { k: game.commonPly ?? restart?.commonPly ?? 0 })}</p>
          )}
          {restart && (
            <div className="ml-ol-restart" data-restart="">
              <p>{game.reason === 'undone' ? (game.players === 3 && props.coName !== undefined ? t('online.three.undone_line', { name, co: props.coName }) : t('online.restart.undone_line', { name })) : game.reason === 'opponent-undid' ? t('online.restart.opponent_undid_line', { name }) : t('online.restart.line')}</p>
              <div className="ml-ol-pair">
                <button type="button" ref={common} className="ml-btn ml-btn--primary" data-autofocus="" onClick={restart.onCommon}>
                  <Ico name="branch" />
                  <span>{takeBack ? t('online.restart.after_undo', { k: restart.commonPly }) : t('online.restart.common', { k: restart.commonPly })}</span>
                </button>
                {restart.commonPly !== restart.ownPly && (
                  <button type="button" className="ml-btn" onClick={restart.onMine}>
                    <span>{takeBack ? t('online.restart.original', { m: restart.ownPly }) : t('online.restart.mine', { m: restart.ownPly })}</span>
                  </button>
                )}
              </div>
            </div>
          )}
          {help}
          {notSaved}
          {copyLine}
          {actions}
        </div>
      </section>
    );
  }
  return (
    <section className="ml-card ml-result">
      <div className="ml-result__said">
        <h2 ref={heading} tabIndex={-1} className="ml-result__headline">
          {words.swatch && <Piece side={words.swatch} />}
          <span>{words.headline}</span>
        </h2>
        <p className="ml-result__meta">{words.meta}</p>
      </div>
      {help}
      {notSaved}
      {copyLine}
      {actions}
    </section>
  );
}
