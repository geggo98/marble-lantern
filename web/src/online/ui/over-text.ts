/**
 * The words of a finished game: the headline, the marble of the winner and the meta line, for the result card and for the sentence that the announcer says once.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, flow 8 (states 8.10, 8.11, 8.21, 8.22), criterion 43; the game spec, "Draft texts for P6" (one text per reason); the gallery (`flows_b.py`, `result_card()`).
 * Rationale: the card and the announcer must say the same thing, so one function decides it. A win on the board has no online text of its own: it uses the app's own result texts ("You win", "[player] wins").
 * A game of three people (slice 7; help spec, draft table "Three players") names the seat that resigned or left (`seatName` of its `by`), and ends a resignation without a winner. `desync`, `local-error` and `not-started` have
 * no headline here (they are an error card).
 */
import type { MessageKey } from '../../i18n/keys';
import type { GameView } from '../game/types.ts';
import type { OnlineKey } from '../i18n/index';

/** How a game that ended on the board ended: who won, or why nobody did. */
/** `name`: the winner's name when it is not the game's first contact (a game of three). */
export type BoardEnd = { winner: 'local' } | { winner: 'contact'; name?: string } | { winner: null; why: 'limit' | 'no-moves' };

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
export function overWords(game: Extract<GameView, { phase: 'over' }>, name: string, board: BoardEnd | null, tr: Translators, seatName?: (seat: number) => string): OverWords | null {
  const plies = game.levels.length;
  const none = tr.t('online.game.over.meta_none');
  const by = game.players === 3 && game.by !== null && seatName ? seatName(game.by) : name;
  switch (game.reason) {
    case 'resigned':
      if (game.players === 3) return { headline: tr.t('online.three.over.resigned'), swatch: null, meta: tr.tn('online.game.over.meta_plies', plies) };
      return { headline: tr.t('online.game.over.resigned', { name }), swatch: 'b', meta: tr.tn('online.game.over.meta_plies', plies) };
    case 'opponent-resigned':
      if (game.players === 3) return { headline: tr.t('online.three.over.opponent_resigned', { name: by }), swatch: null, meta: tr.tn('online.game.over.meta_plies', plies) };
      return { headline: tr.t('online.game.over.opponent_resigned', { name }), swatch: 'a', meta: tr.tn('online.game.over.meta_plies', plies) };
    case 'left':
      return { headline: tr.t('online.game.over.left'), swatch: null, meta: none };
    case 'opponent-left':
      return { headline: tr.t(game.players === 3 ? 'online.three.over.opponent_left' : 'online.game.over.opponent_left', { name: by }), swatch: null, meta: none };
    case 'board': {
      const meta = tr.tn('online.game.over.meta_plies', plies);
      if (board?.winner === 'local') return { headline: tr.eager('result_win_you'), swatch: 'a', meta };
      if (board?.winner === 'contact') return { headline: tr.eager('result_win_seat', { player: board.name ?? name }), swatch: 'b', meta };
      return { headline: tr.eager(board?.winner === null && board.why === 'no-moves' ? 'result_nomoves' : 'result_limit'), swatch: null, meta };
    }
    default:
      return null;
  }
}
