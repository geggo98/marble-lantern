// Between the game URL and the game setup: pure functions, no DOM, no engine.
import type { GameState } from '../game/game';
import type { GameSetup, Seat } from '../game/setup';
import { controllerSeats, humanVsEngine, humanVsTwoEngines, remoteSeatsOf, variantOf, withBoardRows, withForeignCamps } from '../game/setup';
import type { Side } from '../game/board-state';
import { DEFAULT_VARIANT, campsOf, isDefault, rowsOf } from '../game/variant';
import type { UrlSnapshot } from './game-nav';
import type { GameLink } from './game-url';
import { variantOfLink } from './game-url';
import type { LinkStyle } from './game-url';
import { isRungLevel } from '../skill/level';
import type { Level } from '../skill/level';
import { levelForNodes } from '../skill/level';
import { gameTypeOf } from '../adaptive/game-type';
import { findRung } from '../adaptive/rungs';
import type { Rung } from '../adaptive/rungs';

/** The rung a link names (`l=r<id>`), or null for a link with a number level or none. The parser has checked that it exists. */
export function rungOfLink(link: GameLink): Rung | null {
  if (link.level === undefined || !isRungLevel(link.level)) return null;
  const id = link.level.rung;
  return findRung(gameTypeOf(variantOfLink(link)), id) ?? null;
}

/** The number level a link stands for inside the app: its number, the node budget of its rung, or the fallback. */
export function numberLevelOfLink(link: GameLink, fallback: number): number {
  if (link.level === undefined) return fallback;
  if (!isRungLevel(link.level)) return link.level;
  const rung = rungOfLink(link);
  return rung ? levelForNodes(rung.nodes) : fallback;
}

/** The game a link describes: its variant and seats; `humanSide` and `level` fill what a two-player link leaves out. */
export function setupFromLink(link: GameLink, fallback: { humanSide: Side; level: number }): GameSetup {
  const level = numberLevelOfLink(link, fallback.level);
  const variant = variantOfLink(link);
  if (variant.players === 3) {
    // A link without `s` is the address of an online game of three (spec "Part E"): it names no seats and opens "Continue this game?". The
    // setup behind that dialog is a placeholder with the three seats the controller needs: one human and two engines.
    const seats = link.seats ? link.seats.map((kind): Seat => (kind === 'human' ? { kind } : { kind, level })) : humanVsTwoEngines(0, level).seats;
    return { variant, seats };
  }
  return withBoardRows(withForeignCamps(humanVsEngine(link.humanSide ?? fallback.humanSide, level, variant.jump), campsOf(variant)), rowsOf(variant));
}

/** What the URL has to say about a setup and a game: variant and seats appear for the variants only. */
export function snapshotOf(moves: readonly number[], setup: GameSetup, humanSide: Side, level: Level, style?: LinkStyle): UrlSnapshot {
  if (remoteSeatsOf(setup).length > 0) throw new RangeError('an online game has no link');
  const variant = variantOf(setup);
  const tail = style ? { style } : {};
  if (isDefault(variant)) return { moves, humanSide, level, ...tail };
  return { moves, humanSide, level, ...tail, variant, ...(variant.players === 3 ? { seats: controllerSeats(setup) } : {}) };
}

/**
 * What the address shows for the game on the controller. A game whose address says no seats (an online game with a `remote` seat, a hot-seat
 * game of two players) shows its moves and its variant and no `humanSide`, `level` or `seats` (docs/plans/2026-12-10-online-game.spec.md,
 * "The address of an online game", criterion 39, owner decision R4). The controller decides, not the setup: the moves of an online game
 * reach its listeners while the app's setup still names an offline game.
 */
export function urlSnapshotOf(state: Pick<GameState, 'history' | 'seats' | 'variant'>, setup: GameSetup, humanSide: Side, level: Level, style?: LinkStyle): UrlSnapshot {
  const online = state.seats.includes('remote') || remoteSeatsOf(setup).length > 0;
  const hot = state.variant.players === 2 && state.seats.length === 2 && state.seats.every((s) => s === 'human');
  if (online || hot) {
    return { moves: state.history, seatless: online ? 'online' : 'hot-seat', ...(isDefault(state.variant) ? {} : { variant: state.variant }) };
  }
  return snapshotOf(state.history, setup, humanSide, level, style);
}

/** What the address shows for a link: the link itself, with `humanSide` and `level` filled in. */
export function snapshotOfLink(link: GameLink, fallback: { humanSide: Side; level: number }): UrlSnapshot {
  return {
    moves: link.moves,
    humanSide: link.humanSide ?? fallback.humanSide,
    level: link.level ?? fallback.level,
    ...(link.style ? { style: link.style } : {}),
    ...(link.variant ? { variant: link.variant } : {}),
    ...(link.seats ? { seats: link.seats } : {}),
  };
}

/** True for a link that is not the standard game: the app continues it without asking which side the person plays. */
export const isVariantLink = (link: GameLink): boolean => !isDefault(link.variant ?? DEFAULT_VARIANT);
