// CONTROLLER: the Elo staircase. After every counted game the rating moves toward the strength at which the human wins as
// often as the target (one game in two; with three players one in three).
//
// WHAT IT DOES, IN PLAIN WORDS
//   Keeps one number, the rating of the engine to play next, per profile and game type. Win: the engine gets stronger.
//   Loss: weaker. Draw: no change. Big steps at the start, small steps later. It never needs the rung table to be right:
//   if the table is off, the rating simply ends up at a different number that still gives the same win rate.
//
// THE RULE, WITH A WORKED EXAMPLE
//   r_new = r + K * (S - target)           S = score of the human (counting.ts), target = 0.5 (2 players) or 1/3 (3 players)
//   K     = K_SCHEDULE[games] = 160, 120, 96, 80, 64 for the 1st..5th counted game, then 48
//   Two players, rating 1000, first game (K = 160):  win  -> 1000 + 160 * (1 - 0.5)   = 1080
//                                                    loss -> 1000 + 160 * (0 - 0.5)   =  920
//                                                    draw -> 1000 + 160 * (0.5 - 0.5) = 1000
//   Three players, rating 1000, first game:          win  -> 1000 + 160 * (1 - 1/3)   = 1106.67
//                                                    loss -> 1000 + 160 * (0 - 1/3)   =  946.67
//   The result is clamped to [weakest rung, strongest rung] of the game type; `clamped` says which end was hit.
//   Fixed point: the rating stops moving when the mean score equals the target. Each step changes the rating by exactly
//   K * (S - target), so over a run of games with constant K the total movement is K * sum(S - target): a rating that
//   stays inside the table can only stay put if the mean score is the target. That is why the table may be wrong.
//   Start: `initialRating`: from the skill estimate (node budget) when there is one, else the rating of level 1 (1,000 nodes).
//   Guest mode freezes the state. One result per game id: the last SEEN_MAX ids are kept, a repeat changes nothing.
//
// ORIGIN, RATIONALE, LIMITS
//   Origin: plan "Kernidee" and "Phase 2" (K = 160, 120, 96, 80, 64, then 48), owner decisions of 2026-12-19. This is
//   the Elo update of chess federations, with a high K at the start (large uncertainty) and a low K later. Rationale: a
//   fixed point of 50 % that does not depend on table accuracy. Limits: a player who changes strength quickly is followed with
//   a lag of about 1 / (K * 0.0014) = 15 games (at K = 48, the slope of the logistic curve near 50 % is 0.0014 per Elo).
//   No randomness is used here; the rung that is played is chosen by rungs.ts from the rating alone.
//   Persistence: key `ml.adaptive.v1`, one entry per `<profile>|<game type>`; localStorage with memory fallback like the
//   measurement ledger (web/src/skill/ledger.ts).
import { targetWinRate } from './game-type';
import type { GameType } from './game-type';
import { RUNG_TABLE_VERSION, ratingForNodes, ratingOfNodes, strongestRung, weakestRung } from './rungs';

export const ADAPTIVE_KEY = 'ml.adaptive.v1';
/** K for the 1st, 2nd, ... counted game; every later game uses K_LATER. */
export const K_SCHEDULE: readonly number[] = [160, 120, 96, 80, 64];
export const K_LATER = 48;
/** How many recent game ids are kept for the one-result-per-game rule. */
export const SEEN_MAX = 50;

export type Clamp = 'weakest' | 'strongest' | null;

export interface ControllerState {
  rating: number;
  /** Counted games so far. */
  games: number;
  /** Version of the rung table the rating belongs to (rungs.ts RUNG_TABLE_VERSION). */
  version: number;
  /** Recent game ids that were already applied, oldest first. */
  seen: string[];
  /** What the LAST update hit: the end of the table, or null. */
  clamped: Clamp;
}

/** The K of the next game of a state with `games` counted games. */
export const kFor = (games: number): number => K_SCHEDULE[games] ?? K_LATER;

/** The start rating: the skill estimate in nodes when given, else the rating of level 1 (1,000 nodes). */
export function initialRating(type: GameType, skillEstimateNodes?: number | null): number {
  return skillEstimateNodes && skillEstimateNodes > 0 ? ratingForNodes(type, skillEstimateNodes) : ratingOfNodes(type, 1000);
}

export function initialState(type: GameType, skillEstimateNodes?: number | null): ControllerState {
  return { rating: initialRating(type, skillEstimateNodes), games: 0, version: RUNG_TABLE_VERSION, seen: [], clamped: null };
}

/** One staircase step. `guest` freezes the state (nothing changes, not even the game count). */
export function update(state: ControllerState, score: number, type: GameType, guest = false): ControllerState {
  if (guest) return state;
  const raw = state.rating + kFor(state.games) * (score - targetWinRate(type));
  const lo = weakestRung(type).rating;
  const hi = strongestRung(type).rating;
  const clamped: Clamp = raw < lo ? 'weakest' : raw > hi ? 'strongest' : null;
  return { ...state, rating: Math.min(hi, Math.max(lo, raw)), games: state.games + 1, clamped };
}

export interface GameResultInput {
  gameId: string;
  /** From `classifyResult`. */
  counts: boolean;
  score: number;
  guest?: boolean;
}

export interface ApplyReport {
  state: ControllerState;
  applied: boolean;
  /** Why nothing changed, when `applied` is false. */
  reason: 'duplicate' | 'not counted' | 'guest' | null;
}

/** Applies one finished game once: a repeated id, an uncounted game or guest mode changes nothing. */
export function applyResult(state: ControllerState, result: GameResultInput, type: GameType): ApplyReport {
  if (state.seen.includes(result.gameId)) return { state, applied: false, reason: 'duplicate' };
  if (result.guest) return { state, applied: false, reason: 'guest' };
  if (!result.counts) return { state, applied: false, reason: 'not counted' };
  const next = update(state, result.score, type);
  return { state: { ...next, seen: [...state.seen, result.gameId].slice(-SEEN_MAX) }, applied: true, reason: null };
}

// ---- persistence -----------------------------------------------------------------------------------------------------

export type AdaptiveData = Record<string, ControllerState>;

export interface AdaptiveStore {
  load(): AdaptiveData;
  save(data: AdaptiveData): void;
}

/** The key of one state inside the stored object. */
export const entryKey = (profile: string, type: GameType): string => `${profile}|${type}`;

function parseState(x: unknown): ControllerState | null {
  if (typeof x !== 'object' || x === null) return null;
  const s = x as Record<string, unknown>;
  if (typeof s.rating !== 'number' || !Number.isFinite(s.rating)) return null;
  if (typeof s.games !== 'number' || !Number.isInteger(s.games) || s.games < 0) return null;
  if (typeof s.version !== 'number' || !Number.isInteger(s.version)) return null;
  if (!Array.isArray(s.seen) || !s.seen.every((i) => typeof i === 'string')) return null;
  if (s.clamped !== null && s.clamped !== 'weakest' && s.clamped !== 'strongest') return null;
  return { rating: s.rating, games: s.games, version: s.version, seen: (s.seen as string[]).slice(-SEEN_MAX), clamped: s.clamped };
}

/** Reads stored text strictly: unexpected text gives an empty object, one damaged entry is dropped; never an exception. */
export function parseAdaptive(text: string | null): AdaptiveData {
  if (!text) return {};
  try {
    const v = JSON.parse(text) as Record<string, unknown>;
    if (v.v !== 1 || typeof v.entries !== 'object' || v.entries === null || Array.isArray(v.entries)) return {};
    const out: AdaptiveData = {};
    for (const [k, raw] of Object.entries(v.entries)) {
      const s = parseState(raw);
      if (s) out[k] = s;
    }
    return out;
  } catch {
    return {};
  }
}

export const serializeAdaptive = (data: AdaptiveData): string => JSON.stringify({ v: 1, entries: data });

const copyOf = (d: AdaptiveData): AdaptiveData => JSON.parse(JSON.stringify(d)) as AdaptiveData;

/** The store of the page: localStorage when it works, memory otherwise. */
export function browserAdaptiveStore(storage: () => Storage | null = () => globalThis.localStorage ?? null): AdaptiveStore {
  let memory: AdaptiveData = {};
  let dirty = false; // a write failed: the memory copy is newer than the stored text and stays the truth until a save works
  return {
    load() {
      try {
        const s = storage();
        if (s && !dirty) memory = parseAdaptive(s.getItem(ADAPTIVE_KEY));
      } catch {
        /* blocked: keep the memory copy */
      }
      return copyOf(memory);
    },
    save(data) {
      memory = copyOf(data);
      try {
        storage()?.setItem(ADAPTIVE_KEY, serializeAdaptive(memory));
        dirty = false;
      } catch {
        dirty = true;
        /* full or blocked: the memory copy still serves this page */
      }
    },
  };
}

/** The state of a profile and game type from the store, or a fresh one. */
export function loadState(store: AdaptiveStore, profile: string, type: GameType, skillEstimateNodes?: number | null): ControllerState {
  return store.load()[entryKey(profile, type)] ?? initialState(type, skillEstimateNodes);
}

export function saveState(store: AdaptiveStore, profile: string, type: GameType, state: ControllerState): void {
  const data = store.load();
  data[entryKey(profile, type)] = state;
  store.save(data);
}
