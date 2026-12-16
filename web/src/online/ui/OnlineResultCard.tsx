/**
 * The result card of an online game: how it ended, the help summary per person, and the actions after it.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, flow 8 (states 8.10 to 8.12, 8.21 to 8.23), flow 12 (state 12.7), slot `result` and criterion 43; the gallery (`flows_b.py`: `result_card()`, `ended_card()`,
 * `end_actions()`); the game spec, "Draft texts for P6" (one text per reason; "a finished game that could not be stored"); the help spec, "What each side shows" (AI help in [m] of [n] moves, per person).
 * Rationale: the card says the result in words, then what the help was (so a result never hides how it was reached), then what the player can do: a new challenge, continue from this position, copy the link, go back.
 * "Copy link" shows what it did in words: copied, not possible here (the link stands as selectable text and the button goes for this page load), or failed (the button stays).
 * Limits: the card is no live region (the page has one announcer, which the bridge feeds once per end). A desync shows the text only; the two buttons that restart from the common position belong to slice 5.
 */
import { useT } from '../../ui/texts';
import { useOnlineT } from '../i18n/index';
import type { GameView } from '../game/types.ts';
import { helpSummary } from './help-summary';
import { Ico, Piece } from './icons';

/** How a game that ended on the board ended: who won, or why nobody did. */
export type BoardEnd = { winner: 'local' | 'contact' } | { winner: null; why: 'limit' | 'no-moves' };

export interface OnlineResultCardProps {
  game: Extract<GameView, { phase: 'over' }>;
  name: string;
  /** For `board`: the outcome on the controller. */
  board: BoardEnd | null;
  /** The result of the last "Copy link", or `null` before one. */
  copy: null | 'copied' | 'unsupported' | 'failed';
  /** The address of the game: shown as selectable text when the browser cannot copy. */
  link: string;
  onNewChallenge: () => void;
  onContinue: () => void;
  onCopy: () => void;
  onBack: () => void;
}

export function OnlineResultCard(props: OnlineResultCardProps): React.JSX.Element {
  const { t, tn } = useOnlineT();
  const eager = useT().t;
  const { game, name } = props;
  const plies = game.levels.length;
  let headline: string;
  let swatch: 'a' | 'b' | null = null;
  let meta: string = t('online.game.over.meta_none');
  switch (game.reason) {
    case 'resigned':
      headline = t('online.game.over.resigned', { name });
      swatch = 'b';
      meta = tn('online.game.over.meta_plies', plies);
      break;
    case 'opponent-resigned':
      headline = t('online.game.over.opponent_resigned', { name });
      swatch = 'a';
      meta = tn('online.game.over.meta_plies', plies);
      break;
    case 'left':
      headline = t('online.game.over.left');
      break;
    case 'opponent-left':
      headline = t('online.game.over.opponent_left', { name });
      break;
    case 'board': {
      const b = props.board;
      meta = tn('online.game.over.meta_plies', plies);
      if (b?.winner === 'local') (headline = eager('result_win_you')), (swatch = 'a');
      else if (b?.winner === 'contact') (headline = eager('result_win_seat', { player: name })), (swatch = 'b');
      else headline = eager(b?.winner === null && b.why === 'no-moves' ? 'result_nomoves' : 'result_limit');
      break;
    }
    default:
      headline = '';
  }
  const ended = game.reason === 'desync' || game.reason === 'local-error' || game.reason === 'not-started';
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
      <button type="button" className="ml-btn" onClick={props.onContinue}>
        <Ico name="branch" />
        <span>{t('online.game.continue_here')}</span>
      </button>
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
    const why = game.reason === 'desync' ? t('online.game.over.desync', { name }) : game.reason === 'local-error' ? t('online.game.over.local_error') : t('online.game.over.cancelled');
    return (
      <section className="ml-alert">
        <Ico name="alert" />
        <div className="ml-alert__body">
          <h2 className="ml-alert__title">{t('online.game.over.ended_title')}</h2>
          <p>{why}</p>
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
        <h2 className="ml-result__headline">
          {swatch && <Piece side={swatch} />}
          <span>{headline}</span>
        </h2>
        <p className="ml-result__meta">{meta}</p>
      </div>
      {help}
      {notSaved}
      {copyLine}
      {actions}
    </section>
  );
}
