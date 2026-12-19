// GAME RECORD: what is kept about every finished game of the adaptive mode, in this browser.
//
// WHAT IT DOES, IN PLAIN WORDS
//   One JSON object per game: who played, which engine setting, how it ended, whether it counted, the rating before and
//   after. The newest 200 games are kept; the move list (a string in the `g=v1` link format, opaque here) only for the newest
//   50. The format is versioned (`v: 1`) and is meant to be exportable later (docs/web-ui.md, "Planned: human data export").
//
// THE RULE, WITH A WORKED EXAMPLE
//   Storage key `ml.games.v1`: { v: 1, games: [record, ...] }, oldest first.
//   Saving the 201st record drops the oldest: 201 records in, 200 out, the first record gone. 55 records with moves in -> the
//   moves of the 5 oldest are removed, the records stay.
//   Loading is strict per record: a record that is not valid is dropped, the valid ones stay; text that is not a valid file
//   gives an empty list. Nothing throws. When localStorage is missing or blocked, a copy in memory serves the page, like the
//   measurement ledger (web/src/skill/ledger.ts).
//
// ORIGIN, RATIONALE, LIMITS
//   Origin: plan "Phase 1". Rationale: 200 games are about a year of play; moves cost about 1 KB a game, so 50 games are
//   about 50 KB. Limits: no personal data is stored besides a random profile id; moves of older games are lost on purpose.
//   Seats are generic (human | engine) so that a later human-versus-human mode needs no new format.

export const GAMES_KEY = 'ml.games.v1';
export const GAMES_MAX = 200;
export const MOVES_MAX = 50;

export type SeatRecord =
  | { kind: 'human'; profile: string }
  | { kind: 'engine'; engine: string; engineVersion: string; style: string; rung: string; nodes: number; errorBudget: number };

export type ResultKind = 'win' | 'draw' | 'move-limit' | 'no-moves' | 'ranking' | 'abandoned';

export interface ResultRecord {
  kind: ResultKind;
  /** Seat of the winner for 'win'. */
  winner?: number;
  /** Seats by rank, first place first, for 'ranking'. */
  ranking?: number[];
  plies: number;
  /** Steps to the goal per seat at the end, when known. */
  distances?: number[];
}

export interface FlagsRecord {
  undos: number;
  guideLevel: number;
  swapped: boolean;
  loaded: boolean;
  changedMidGame: boolean;
  adjudicated: boolean;
  guest: boolean;
}

export interface GameRecord {
  v: 1;
  id: string;
  profile: string;
  /** Game type key (game-type.ts). */
  type: string;
  /** ISO 8601 date. */
  date: string;
  seats: SeatRecord[];
  result: ResultRecord;
  flags: FlagsRecord;
  counted: boolean;
  /** Score of the human when counted, else null. */
  score: number | null;
  rating: { before: number; after: number; k: number; tableVersion: number };
  /** Moves in the `g=v1` link format; only kept for the newest MOVES_MAX games. */
  moves?: string;
}

export interface GameStore {
  load(): GameRecord[];
  save(records: readonly GameRecord[]): void;
}

const RESULT_KINDS: readonly string[] = ['win', 'draw', 'move-limit', 'no-moves', 'ranking', 'abandoned'];
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isStr = (x: unknown): x is string => typeof x === 'string';
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isNumList = (x: unknown): x is number[] => Array.isArray(x) && x.every(isNum);

function parseSeat(x: unknown): SeatRecord | null {
  if (!isObj(x)) return null;
  if (x.kind === 'human') return isStr(x.profile) ? { kind: 'human', profile: x.profile } : null;
  if (x.kind === 'engine' && isStr(x.engine) && isStr(x.engineVersion) && isStr(x.style) && isStr(x.rung) && isNum(x.nodes) && isNum(x.errorBudget)) {
    return { kind: 'engine', engine: x.engine, engineVersion: x.engineVersion, style: x.style, rung: x.rung, nodes: x.nodes, errorBudget: x.errorBudget };
  }
  return null;
}

/** The checked record, or null when anything is missing or of the wrong type. */
export function parseRecord(x: unknown): GameRecord | null {
  if (!isObj(x) || x.v !== 1 || !isStr(x.id) || !isStr(x.profile) || !isStr(x.type) || !isStr(x.date)) return null;
  if (!Array.isArray(x.seats) || x.seats.length < 2 || x.seats.length > 3) return null;
  const seats = x.seats.map(parseSeat);
  if (seats.some((s) => s === null)) return null;
  const r = x.result;
  if (!isObj(r) || !isStr(r.kind) || !RESULT_KINDS.includes(r.kind) || !isNum(r.plies) || r.plies < 0) return null;
  if (r.winner !== undefined && !isNum(r.winner)) return null;
  if (r.ranking !== undefined && !isNumList(r.ranking)) return null;
  if (r.distances !== undefined && !isNumList(r.distances)) return null;
  const f = x.flags;
  if (!isObj(f) || !isNum(f.undos) || !isNum(f.guideLevel)) return null;
  if (typeof f.swapped !== 'boolean' || typeof f.loaded !== 'boolean' || typeof f.changedMidGame !== 'boolean' || typeof f.adjudicated !== 'boolean' || typeof f.guest !== 'boolean') return null;
  if (typeof x.counted !== 'boolean' || !(x.score === null || isNum(x.score))) return null;
  const g = x.rating;
  if (!isObj(g) || !isNum(g.before) || !isNum(g.after) || !isNum(g.k) || !isNum(g.tableVersion)) return null;
  if (x.moves !== undefined && !isStr(x.moves)) return null;
  const result: ResultRecord = { kind: r.kind as ResultKind, plies: r.plies };
  if (r.winner !== undefined) result.winner = r.winner as number;
  if (r.ranking !== undefined) result.ranking = r.ranking as number[];
  if (r.distances !== undefined) result.distances = r.distances as number[];
  const rec: GameRecord = {
    v: 1, id: x.id, profile: x.profile, type: x.type, date: x.date, seats: seats as SeatRecord[], result,
    flags: { undos: f.undos as number, guideLevel: f.guideLevel as number, swapped: f.swapped, loaded: f.loaded, changedMidGame: f.changedMidGame, adjudicated: f.adjudicated, guest: f.guest },
    counted: x.counted, score: x.score as number | null,
    rating: { before: g.before as number, after: g.after as number, k: g.k as number, tableVersion: g.tableVersion as number },
  };
  if (x.moves !== undefined) rec.moves = x.moves as string;
  return rec;
}

/** The newest GAMES_MAX records, with the moves of all but the newest MOVES_MAX removed. Does not change its input. */
export function trimRecords(records: readonly GameRecord[]): GameRecord[] {
  const kept = records.slice(-GAMES_MAX);
  const firstWithMoves = kept.length - MOVES_MAX;
  return kept.map((r, i) => {
    if (i >= firstWithMoves || r.moves === undefined) return r;
    const { moves: _dropped, ...rest } = r;
    return rest;
  });
}

/** Reads stored text strictly: a damaged file gives an empty list, a damaged record is dropped; never an exception. */
export function parseGames(text: string | null): GameRecord[] {
  if (!text) return [];
  try {
    const v = JSON.parse(text) as unknown;
    if (!isObj(v) || v.v !== 1 || !Array.isArray(v.games)) return [];
    const out: GameRecord[] = [];
    for (const raw of v.games) {
      const rec = parseRecord(raw);
      if (rec) out.push(rec);
    }
    return trimRecords(out);
  } catch {
    return [];
  }
}

export const serializeGames = (records: readonly GameRecord[]): string => JSON.stringify({ v: 1, games: trimRecords(records) });

/** The store of the page: localStorage when it works, memory otherwise. */
export function browserGameStore(storage: () => Storage | null = () => globalThis.localStorage ?? null): GameStore {
  let memory: GameRecord[] = [];
  let dirty = false; // a write failed: the memory copy is newer than the stored text and stays the truth until a save works
  return {
    load() {
      try {
        const s = storage();
        if (s && !dirty) memory = parseGames(s.getItem(GAMES_KEY));
      } catch {
        /* blocked: keep the memory copy */
      }
      return structuredClone(memory);
    },
    save(records) {
      memory = trimRecords(structuredClone([...records]));
      try {
        storage()?.setItem(GAMES_KEY, serializeGames(memory));
        dirty = false;
      } catch {
        dirty = true;
        /* full or blocked: the memory copy still serves this page */
      }
    },
  };
}

/** Appends one record and saves; the ring buffer cuts the oldest. */
export function appendGame(store: GameStore, record: GameRecord): void {
  store.save([...store.load(), record]);
}
