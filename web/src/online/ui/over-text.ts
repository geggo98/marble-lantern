/**
 * The words of a finished game: the headline, the marble of the winner and the meta line, for the result card and for the sentence that the announcer says once.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, flow 8 (states 8.10, 8.11, 8.21, 8.22), criterion 43; the game spec, "Draft texts for P6" (one text per reason); the gallery (`flows_b.py`, `result_card()`).
 * Rationale: the card and the announcer must say the same thing, so one function decides it. A win on the board has no online text of its own: it uses the app's own result texts ("You win", "[player] wins").
 * Limits: a game of three people ends with other words (slice 7); `desync`, `local-error` and `not-started` have no headline here (they are an error card).
 */
import type { MessageKey } from '../../i18n/keys';
import type { GameView } from '../game/types.ts';
import type { OnlineKey } from '../i18n/index';

/** How a game that ended on the board ended: who won, or why nobody did. */
export type BoardEnd = { winner: 'local' | 'contact' } | { winner: null; why: 'limit' | 'no-moves' };

export interface OverWords {
  headline: string;
  /** The marble drawn before the headline: the local player's (`a`) or the co-player's (`b`); none for an end without a winner. */
  swatch: 'a' | 'b' | null;
  meta: string;
}
export interface Translators {
  t: (key: OnlineKey, values?: Record<string, string | number>) => string;
  tn: (base: 'online.game.over.meta_plies', n: number) => string;
  eager: (key: MessageKey, values?: Record<string, string | number>) => string;
}

/** The words of a game that ended as a result (not an error card); `null` for `desync`, `local-error` and `not-started`. */
export function overWords(game: Extract<GameView, { phase: 'over' }>, name: string, board: BoardEnd | null, tr: Translators): OverWords | null {
  const plies = game.levels.length;
  const none = tr.t('online.game.over.meta_none');
  switch (game.reason) {
    case 'resigned':
      return { headline: tr.t('online.game.over.resigned', { name }), swatch: 'b', meta: tr.tn('online.game.over.meta_plies', plies) };
    case 'opponent-resigned':
      return { headline: tr.t('online.game.over.opponent_resigned', { name }), swatch: 'a', meta: tr.tn('online.game.over.meta_plies', plies) };
    case 'left':
      return { headline: tr.t('online.game.over.left'), swatch: null, meta: none };
    case 'opponent-left':
      return { headline: tr.t('online.game.over.opponent_left', { name }), swatch: null, meta: none };
    case 'board': {
      const meta = tr.tn('online.game.over.meta_plies', plies);
      if (board?.winner === 'local') return { headline: tr.eager('result_win_you'), swatch: 'a', meta };
      if (board?.winner === 'contact') return { headline: tr.eager('result_win_seat', { player: name }), swatch: 'b', meta };
      return { headline: tr.eager(board?.winner === null && board.why === 'no-moves' ? 'result_nomoves' : 'result_limit'), swatch: null, meta };
    }
    default:
      return null;
  }
}
