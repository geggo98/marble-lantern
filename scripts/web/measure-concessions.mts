// Measurement of the concessions (plan: Phase 0, 3 and 4). Run it through scripts/web/measure-concessions.zsh (lock, --status).
// Docs: scripts/web/measure-concessions.md. Modelled on calibrate-skill.mts (CppCore in Node, one file per finished unit).
//
// THREE MEASUREMENTS, all 2 players, adjacent hop, 4 rows (2p-adj-r4), seeded (no Math.random anywhere):
//   denial    DENIAL RATE. Games of an engine against a "human proxy" (classic, 1000 nodes). At every engine move after the
//             opening, D = steps denied to the human = max(0, before - after) of Engine.hopGains for the move played. Engines:
//             classic choose; considerate and cooperative (ConcessionEngine); baseline = pick uniformly among the moves with
//             loss <= BASELINE_BAND (20 points, the search-noise band) of the same analysis. Same budgets for all.
//   strength  STRENGTH of rungs: match results of a candidate against the classical ladder (1000/5000/20000/100000 nodes; since
//             2026-12-19 also the weak end 50..707 nodes, the styles at 50..20000 nodes and error-budget rungs of all three styles),
//             colours alternate on the same opening (pair = 2 games), fixed seeds, draws per the game rules (200 plies).
//             Elo: docs/elo.md method in a reduced form, see fitNetwork().
//   cost      COST: mean ms per move of classic choose and ConcessionEngine.choose on the same fixed positions.
//
// UNITS. One unit = one finished game (denial, strength) or one budget (cost); it is one file <out>.units/<id>.json, written
// under a temporary name and renamed. A rerun skips finished units (--resume is the default and cannot be turned off).
// The result file --out is derived from the unit files (aggregate) at the end of every run and by --aggregate.
// Parallel use: --shard K/N takes every N-th unit; one process per shard, each with its own lock (the wrapper holds it).
//
// Exit: 0 = done or nothing left, 1 = at least one ERROR, 2 = wrong call, 75 = running (--status), 130/143 = stopped
// (the running game is discarded and counts as left). Progress: one line on stderr per few seconds.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, basename } from 'node:path';
import { cpus, loadavg } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';
import { CppCore } from '../../web/src/engines/cpp/core';
import type { CppModuleFactory } from '../../web/src/engines/cpp/core';
import type { Engine } from '../../web/src/engines/engine';
import { ConcessionEngine, classicProfile, effectiveLoss, mulberry32 } from '../../web/src/concessions';
import type { ConcessionProfile, PlayStyle } from '../../web/src/concessions';
import { DELTA_CONSIDERATE, DELTA_COOPERATIVE, LAMBDA } from '../../web/src/concessions';
import { ratingOfNodes, rungsOf } from '../../web/src/adaptive/rungs';

const webDir = fileURLToPath(new URL('../../web/', import.meta.url));
const USAGE =
  'usage: measure-concessions.mts --out FILE [--games N] [--denial-games N] [--only denial|strength|cost] [--shard K/N] [--seed S] [--quick] [--aggregate] [--status]';
const MOVE_LIMIT = 200; // web/src/game/board-state.ts
const OPENING_PLIES = 4;
const BASELINE_BAND = 20; // points: the search-noise band (web/src/engines/analysis.ts)
const HUMAN_PROXY_NODES = 1000;
const LADDER = [1000, 5000, 20000, 100000] as const;
const GAME_TYPE = '2p-adj-r4';
const TAU = 38; // Elo disagreement between matches on 2p-adj-r4 (docs/elo.md, "The published fit")
/** Round 1 error ladder (style considerate only, kept so that its finished units stay valid): L = 10, 20, 35, 55, 86. */
const ERROR_LEVELS = [10, 20, 35, 55, 86] as const;
/** Round 3 finer error ladder, measured for all three styles (classic, considerate, cooperative). */
const FINE_ERROR_LEVELS = [3, 5, 8, 12, 16, 20, 25, 35] as const;
/** Round 4 (after round 3 showed a 290 Elo gap between L = 25 and 35 and that cooperative needs L above 35 to get weak): tied by the chain only. */
const WEAK_ERROR_LEVELS = [30, 38, 40, 45, 50, 55, 60, 70, 100] as const; // 45 and 60: round 5; 38 and 55: round 6, closing gaps of 205-220 Elo of the considerate ladder
/** Round 3 weak-end node budgets of the two concession styles (and of classic 50/100/200/500 as their references). */
const LOW_BUDGETS = [50, 100, 200, 500] as const;
/** Round 6: extra node budgets of the two styles, so that no step of a style ladder is above 200 Elo (rungs 150 and 2236; 10000 is not needed: 5000 -> 20000 is 132 and 183 Elo), and classic 707 between 500 and 1000. */
const STYLE_EXTRA_BUDGETS = [150, 2236] as const;
const ERROR_NODES = 50;
const NAME = 'measure-concessions';

function die(message: string, code: number): never {
  process.stderr.write(`${NAME}: ${message}\n`);
  return process.exit(code);
}

// -------------------------------------------------------------------------------------------------------------- arguments
let values: ReturnType<typeof parseArgs>['values'];
try {
  values = parseArgs({
    options: {
      out: { type: 'string' }, games: { type: 'string' }, 'denial-games': { type: 'string' }, only: { type: 'string' },
      shard: { type: 'string', default: '1/1' }, seed: { type: 'string', default: '7000' }, quick: { type: 'boolean', default: false },
      aggregate: { type: 'boolean', default: false }, status: { type: 'boolean', default: false }, held: { type: 'string', default: '' },
      resume: { type: 'boolean', default: true }, public: { type: 'string', default: join(webDir, 'public') },
    },
    strict: true,
  }).values;
} catch (e) {
  die(`${(e as Error).message}\n${USAGE}`, 2);
}
const out = values.out as string | undefined;
if (!out || !out.startsWith('/')) die(`--out must be an absolute path\n${USAGE}`, 2);
const quick = values.quick as boolean;
const only = values.only as string | undefined;
if (only !== undefined && !['denial', 'strength', 'cost'].includes(only)) die(`bad --only\n${USAGE}`, 2);
const gamesPerPairing = Number((values.games as string | undefined) ?? (quick ? 2 : 40));
const denialGames = Number((values['denial-games'] as string | undefined) ?? (quick ? 2 : 24));
const seedBase = Number(values.seed);
const shardMatch = /^(\d+)\/(\d+)$/.exec(values.shard as string);
if (!shardMatch || ![gamesPerPairing, denialGames, seedBase].every(Number.isInteger) || gamesPerPairing < 2 || denialGames < 1) die(USAGE, 2);
const shardK = Number(shardMatch[1]);
const shardN = Number(shardMatch[2]);
if (shardK < 1 || shardK > shardN) die(`bad --shard\n${USAGE}`, 2);
const shardTag = `${shardK}of${shardN}`;
const unitsDir = `${out}.units`;
const statusFile = (tag: string): string => `${out}.status.${tag}.json`;
const costPositions = quick ? 3 : 24;
const budgets = quick ? [1000] : [1000, 5000, 20000];
mkdirSync(unitsDir, { recursive: true });

// ------------------------------------------------------------------------------------------------------------------ units
type UnitKind = 'denial' | 'strength' | 'cost';
interface Candidate {
  /** Short name used in ids and tables, e.g. 'considerate@5000' or 'err86'. */
  name: string;
  style: PlayStyle;
  nodes: number;
  errorBudget: number;
}
interface UnitSpec {
  id: string;
  kind: UnitKind;
  cand?: Candidate;
  /** denial: 'classic' | 'considerate' | 'cooperative' | 'baseline'; strength: opponent nodes */
  engine?: string;
  opp?: Candidate;
  game: number;
  nodes?: number;
}

/** Names: 'considerate@500' (a style rung), 'err12' (considerate with error budget, round 1 spelling), 'cerr12' (classic), 'kerr12' (cooperative). */
const ERR_PREFIX: Record<PlayStyle, string> = { classic: 'cerr', considerate: 'err', cooperative: 'kerr' };
const cand = (style: PlayStyle, nodes: number, errorBudget = 0): Candidate => ({
  name: errorBudget > 0 ? `${ERR_PREFIX[style]}${errorBudget}` : `${style}@${nodes}`, style, nodes, errorBudget,
});

const classicC = (nodes: number): Candidate => ({ name: `n${nodes}`, style: 'classic', nodes, errorBudget: 0 });

/** Classic opponents of a style rung below 1000 nodes: its own budget and the neighbours on both sides (round 3). */
const LOW_OPPONENTS: Record<number, number[]> = {
  50: [50, 100, 200, 500], 100: [50, 100, 200, 500], 150: [100, 200, 500], 200: [100, 200, 500, 1000], 500: [200, 500, 1000],
  2236: [1000, 2236, 5000],
};

/** Opponents per candidate: the rungs that bracket its expected strength (not all four, to keep the run short). */
function opponentsOf(c: Candidate): number[] {
  if (quick) return [1000];
  if (c.errorBudget > 0) return [];
  if (LOW_OPPONENTS[c.nodes]) return LOW_OPPONENTS[c.nodes]!;
  if (c.nodes <= 1000) return [1000, 5000];
  if (c.nodes <= 5000) return [1000, 5000, 20000];
  return [5000, 20000, 100000];
}

const STYLES: PlayStyle[] = ['considerate', 'cooperative'];
const strengthCandidates: Candidate[] = [
  ...(quick ? [] : [...LOW_BUDGETS, ...STYLE_EXTRA_BUDGETS].flatMap((n) => STYLES.map((st) => cand(st, n)))),
  ...budgets.flatMap((n) => [cand('considerate', n), cand('cooperative', n)]),
  ...(quick ? [cand('considerate', ERROR_NODES, 86)] : ERROR_LEVELS.map((l) => cand('considerate', ERROR_NODES, l))),
  ...(quick ? [] : (['classic', 'considerate', 'cooperative'] as PlayStyle[]).flatMap((st) => [...FINE_ERROR_LEVELS, ...WEAK_ERROR_LEVELS].map((l) => cand(st, ERROR_NODES, l)))),
];
// the same candidate can be listed twice (considerate L = 20 and 35 are in both ladders): keep the first
const uniqueCands = (cs: Candidate[]): Candidate[] => [...new Map(cs.map((c) => [c.name, c])).values()];
const allStrengthCands = uniqueCands(strengthCandidates);
const errCands = allStrengthCands.filter((c) => c.errorBudget > 0);

/**
 * All pairings (first = candidate, second = opponent). Round 3 (weak end of the styles, 2026-12-19) is added at the end of the list;
 * see the comments in the function body. Round 1: concession rungs against the classical ladder. Round 2 (added after
 * round 1 showed that the error rungs lose every game against 1000 nodes): the weak side is tied to the ladder through extra edges,
 * classic 50/200/500 nodes against 1000, the error rungs against classic 50/200 nodes, and neighbouring error rungs against each other.
 */
function pairings(): [Candidate, Candidate][] {
  const out: [Candidate, Candidate][] = [];
  for (const c of allStrengthCands) for (const o of opponentsOf(c)) out.push([c, classicC(o)]);
  if (!quick) {
    for (const n of [50, 200, 500]) out.push([classicC(n), classicC(1000)]);
    // round 1: considerate error rungs against classic 50/200 and neighbours of the old ladder (stronger L first)
    const old = ERROR_LEVELS.map((l) => cand('considerate', ERROR_NODES, l));
    for (const c of old) for (const n of [50, 200]) out.push([c, classicC(n)]);
    for (let i = 0; i + 1 < old.length; i++) out.push([old[i]!, old[i + 1]!]);
    // round 3: classic 100 and the classic weak ladder (every pair of 50/100/200/500 that is within about 350 Elo)
    out.push([classicC(100), classicC(50)], [classicC(100), classicC(200)], [classicC(100), classicC(500)], [classicC(100), classicC(1000)]);
    out.push([classicC(50), classicC(200)], [classicC(50), classicC(500)], [classicC(200), classicC(500)]);
    out.push([classicC(707), classicC(500)], [classicC(707), classicC(1000)], [classicC(707), classicC(200)]); // round 6: the step 500 -> 1000 was 209 Elo
    // round 3: each style's budgets tied to each other (neighbours) and to its own 1000-node rung
    for (const st of STYLES) {
      const chain = [50, 100, 150, 200, 500, 1000].map((n) => cand(st, n));
      for (let i = 0; i + 1 < chain.length; i++) out.push([chain[i]!, chain[i + 1]!]);
    }
    // round 3: the fine error ladders, per style: against classic 50/100/200/500, neighbours (distance 1 and 2), and the style's 50-node rung
    for (const st of ['classic', 'considerate', 'cooperative'] as PlayStyle[]) {
      const ls = [...new Set<number>([...FINE_ERROR_LEVELS, ...WEAK_ERROR_LEVELS, ...(st === 'considerate' ? ERROR_LEVELS.filter((l) => l <= 35) : [])])].sort((a, b) => a - b);
      const chain = ls.map((l) => cand(st, ERROR_NODES, l));
      for (const c of chain) {
        if (c.errorBudget <= 35) for (const n of [50, 100, 200, 500]) out.push([c, classicC(n)]); // weaker than that: saturated against every classic rung
        if (st !== 'classic') out.push([c, cand(st, 50)]);
      }
      for (let i = 0; i + 1 < chain.length; i++) { out.push([chain[i]!, chain[i + 1]!]); if (i + 2 < chain.length) out.push([chain[i]!, chain[i + 2]!]); }
    }
  } else {
    out.push([classicC(200), classicC(1000)]);
  }
  // dedupe on (candidate, opponent) and on the reversed pair
  const seen = new Set<string>();
  return out.filter(([c, o]) => {
    const k = `${c.name}|${o.name}`;
    if (seen.has(k) || seen.has(`${o.name}|${c.name}`)) return false;
    seen.add(k);
    return true;
  });
}

function allUnits(): UnitSpec[] {
  const units: UnitSpec[] = [];
  const maxGames = Math.max(denialGames, gamesPerPairing, 1);
  // game index outermost: a partial run has the same number of games per pairing (+-1)
  for (let g = 0; g < maxGames; g++) {
    if (only === undefined || only === 'denial') {
      if (g < denialGames) {
        for (const n of budgets) for (const e of ['classic', 'considerate', 'cooperative', 'baseline']) units.push({ id: `den-${e}-n${n}-g${g}`, kind: 'denial', engine: e, nodes: n, game: g });
      }
    }
    if (only === undefined || only === 'strength') {
      if (g < gamesPerPairing) {
        for (const [c, o] of pairings()) units.push({ id: `str-${c.name}-vs-${o.name}-g${g}`, kind: 'strength', cand: c, opp: o, game: g });
      }
    }
  }
  if (only === undefined || only === 'cost') for (const n of [ERROR_NODES, ...budgets]) units.push({ id: `cost-n${n}`, kind: 'cost', nodes: n, game: 0 });
  return units;
}

const unitFile = (id: string): string => join(unitsDir, `${id}.json`);
const tmpMark = `.tmp.${shardTag}.`;

// ------------------------------------------------------------------------------------------------------------------ status
interface Counters { ok: number; skip: number; error: number; cleanup: number; left: number }
const counters: Counters = { ok: 0, skip: 0, error: 0, cleanup: 0, left: 0 };
const startedAt = Date.now();
let total = 0;
function writeStatus(extra: Record<string, unknown> = {}): void {
  const p = statusFile(shardTag);
  const tmp = `${p}${tmpMark}${process.pid}`;
  writeFileSync(tmp, JSON.stringify({ pid: process.pid, shard: shardTag, startedAt: new Date(startedAt).toISOString(), total, ...counters, ...extra }));
  renameSync(tmp, p);
}

if (values.status) {
  const held = new Set((values.held as string).split(',').filter(Boolean));
  const expected = allUnits().length;
  const finished = readdirSync(unitsDir).filter((f) => f.endsWith('.json')).length;
  process.stderr.write(`${NAME}: ${finished} of ${expected} unit(s) finished in ${unitsDir}\n`);
  const files = readdirSync(join(out, '..')).filter((f) => f.startsWith(`${basename(out)}.status.`) && f.endsWith('.json'));
  for (const f of files) {
    const s = JSON.parse(readFileSync(join(out, '..', f), 'utf8')) as Record<string, unknown>;
    const active = held.has(String(s.shard));
    let etime = '';
    if (active) {
      try { etime = execFileSync('ps', ['-o', 'etime=', '-p', String(s.pid)], { encoding: 'utf8' }).trim(); } catch { etime = '?'; }
    }
    process.stderr.write(
      `  shard ${s.shard}: ${active ? `laeuft, pid ${s.pid}, seit ${etime}` : 'laeuft nicht'}; ok ${s.ok} skip ${s.skip} error ${s.error} cleanup ${s.cleanup} left ${s.left}` +
        `${s.lastLine ? `; last: ${s.lastLine}` : ''}\n`,
    );
  }
  if (files.length === 0) process.stderr.write('  no status file: no run was started\n');
  process.exit(held.size > 0 ? 75 : 0);
}

// ------------------------------------------------------------------------------------------------------------------ aggregate
interface Stat { n: number; mean: number; se: number }
const statOf = (xs: number[]): Stat => {
  const n = xs.length;
  if (n === 0) return { n: 0, mean: Number.NaN, se: Number.NaN };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const variance = n > 1 ? xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1) : Number.NaN;
  return { n, mean, se: Math.sqrt(variance / n) };
};
const r2 = (x: number): number => (Number.isFinite(x) ? Math.round(x * 100) / 100 : x);
const r0 = (x: number): number => (Number.isFinite(x) ? Math.round(x) : x);
const readJson = <T,>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;

interface DenialUnit { v: 1; id: string; kind: 'denial'; engine: string; nodes: number; game: number; plies: number; engineScore: number; moves: number[]; ms: number }
interface StrengthUnit { v: 1; id: string; kind: 'strength'; cand: Candidate; opp: Candidate | number; game: number; plies: number; candScore: number; ms: number }
interface CostUnit { v: 1; id: string; kind: 'cost'; nodes: number; positions: number; classicMs: number[]; considerateMs: number[]; cooperativeMs: number[]; ms: number; loadavg: number; cpus: number }

const oppName = (o: Candidate | number): string => (typeof o === 'number' ? `n${o}` : o.name);
const LADDER_ANCHORS = new Map<string, number>(LADDER.map((n) => [`n${n}`, ratingOfNodes(GAME_TYPE, n)]));
/** An edge with p outside this band carries no usable information (a rating difference of 400 log10(p/(1-p)) would be +-500 Elo or more). */
const P_MIN = 0.03; // one win in 40 games is still used
const P_MAX = 0.97;

interface Edge { a: string; b: string; games: number; points: number; pairScores: number[] }
interface Fitted { elo: number; pm: number; anchored: boolean }

/**
 * Network fit (docs/elo.md method, reduced): every edge a-b says R(a) - R(b) = y with variance se^2 + tau^2; the ladder rungs
 * 1000/5000/20000/100000 nodes are fixed at their docs/elo.md ratings; the other configs are solved by weighted least squares.
 * The half-width is 1.96 sqrt(diag of the inverse); the uncertainty of the anchors themselves is not included (docs/elo.md: +-116 for 1000
 * nodes, +-86 for 5000, 0 for 20000, +-94 for 100000 nodes).
 */
function fitNetwork(edges: Edge[]): { fitted: Map<string, Fitted>; used: Map<Edge, { p: number; y: number; se: number; used: boolean }> } {
  const info = new Map<Edge, { p: number; y: number; se: number; used: boolean }>();
  for (const e of edges) {
    const p = (e.points + 0.5) / (e.games + 1);
    const mean = e.pairScores.reduce((x, y) => x + y, 0) / e.pairScores.length;
    const clustered = e.pairScores.length > 1 ? e.pairScores.reduce((x, v) => x + (v - mean) ** 2, 0) / (e.pairScores.length - 1) / e.pairScores.length : 0;
    const seP = Math.sqrt(Math.max(clustered, (p * (1 - p)) / (e.games + 1))); // floor: zero observed variance keeps the binomial one
    info.set(e, { p, y: 400 * Math.log10(p / (1 - p)), se: ((400 / Math.LN10) * seP) / (p * (1 - p)), used: p >= P_MIN && p <= P_MAX });
  }
  const usedAll = edges.filter((e) => info.get(e)!.used);
  // only configs with a path of used edges to an anchor can be rated (the others make the system singular)
  const reach = new Set<string>(LADDER_ANCHORS.keys());
  for (let grown = true; grown;) {
    grown = false;
    for (const e of usedAll) if (reach.has(e.a) !== reach.has(e.b)) { reach.add(e.a); reach.add(e.b); grown = true; }
  }
  const used = usedAll.filter((e) => reach.has(e.a) && reach.has(e.b));
  const names = [...new Set(used.flatMap((e) => [e.a, e.b]))].filter((n) => !LADDER_ANCHORS.has(n));
  const idx = new Map(names.map((n, i) => [n, i]));
  const m = names.length;
  const A = Array.from({ length: m }, () => new Array<number>(m).fill(0));
  const rhs = new Array<number>(m).fill(0);
  for (const e of used) {
    const { y, se } = info.get(e)!;
    const w = 1 / (se ** 2 + TAU ** 2);
    const ia = idx.get(e.a), ib = idx.get(e.b);
    const ra = LADDER_ANCHORS.get(e.a), rb = LADDER_ANCHORS.get(e.b);
    // residual: (R_a - R_b) - y
    if (ia !== undefined) { A[ia]![ia]! += w; rhs[ia]! += w * (y + (rb ?? 0)); if (ib !== undefined) A[ia]![ib]! -= w; }
    if (ib !== undefined) { A[ib]![ib]! += w; rhs[ib]! += w * ((ra ?? 0) - y); if (ia !== undefined) A[ib]![ia]! -= w; }
  }
  // invert A (Gauss-Jordan); singular = a group of configs without a path to an anchor: left out of the result
  const inv = A.map((row, i) => [...row, ...Array.from({ length: m }, (_, j) => (i === j ? 1 : 0))]);
  const fitted = new Map<string, Fitted>();
  let singular = false;
  for (let c = 0; c < m && !singular; c++) {
    let piv = c;
    for (let r = c + 1; r < m; r++) if (Math.abs(inv[r]![c]!) > Math.abs(inv[piv]![c]!)) piv = r;
    if (Math.abs(inv[piv]![c]!) < 1e-12) { singular = true; break; }
    [inv[c], inv[piv]] = [inv[piv]!, inv[c]!];
    const d = inv[c]![c]!;
    for (let k = 0; k < 2 * m; k++) inv[c]![k]! /= d;
    for (let r = 0; r < m; r++) if (r !== c) { const f = inv[r]![c]!; if (f !== 0) for (let k = 0; k < 2 * m; k++) inv[r]![k]! -= f * inv[c]![k]!; }
  }
  if (!singular) {
    names.forEach((n, i) => {
      const elo = rhs.reduce((acc, v, j) => acc + inv[i]![m + j]! * v, 0);
      fitted.set(n, { elo, pm: 1.96 * Math.sqrt(inv[i]![m + i]!), anchored: true });
    });
  }
  return { fitted, used: info };
}

function aggregate(): void {
  const files = readdirSync(unitsDir).filter((f) => f.endsWith('.json'));
  const units = files.map((f) => readJson<DenialUnit | StrengthUnit | CostUnit>(join(unitsDir, f)));
  const expected = allUnits();
  // --- denial
  const denial: unknown[] = [];
  for (const n of budgets) {
    for (const e of ['classic', 'considerate', 'cooperative', 'baseline']) {
      const us = units.filter((u): u is DenialUnit => u.kind === 'denial' && u.engine === e && u.nodes === n);
      if (us.length === 0) continue;
      const rec = us.flatMap((u) => { const m: number[][] = []; for (let i = 0; i < u.moves.length; i += 3) m.push([u.moves[i]!, u.moves[i + 1]!, u.moves[i + 2]!]); return m; });
      const perGame = (f: (m: number[]) => number): Stat => statOf(us.map((u) => {
        const ms: number[][] = []; for (let i = 0; i < u.moves.length; i += 3) ms.push([u.moves[i]!, u.moves[i + 1]!, u.moves[i + 2]!]);
        return ms.length ? ms.reduce((a, m) => a + f(m), 0) / ms.length : 0;
      }));
      const d = perGame((m) => m[0]!);
      const share = perGame((m) => (m[0]! >= 3 ? 1 : 0));
      const gain = perGame((m) => m[1]!);
      const before = perGame((m) => m[2]!);
      denial.push({
        engine: e, nodes: n, games: us.length, engineMoves: rec.length,
        meanD: r2(d.mean), meanDpm: r2(1.96 * d.se), shareD3: r2(share.mean), shareD3pm: r2(1.96 * share.se),
        humanGainNext: r2(gain.mean), humanGainNextPm: r2(1.96 * gain.se), humanGainBefore: r2(before.mean),
        engineScore: r2(statOf(us.map((u) => u.engineScore)).mean),
      });
    }
  }
  // --- strength: edges per pairing, then one network fit
  const strength: unknown[] = [];
  const sUnits = units.filter((u): u is StrengthUnit => u.kind === 'strength');
  const groups = new Map<string, StrengthUnit[]>();
  for (const u of sUnits) groups.set(`${u.cand.name}|${oppName(u.opp)}`, [...(groups.get(`${u.cand.name}|${oppName(u.opp)}`) ?? []), u]);
  const edges: Edge[] = [];
  for (const [key, us] of groups) {
    const [a, b] = key.split('|') as [string, string];
    const byOpening = new Map<number, number[]>();
    for (const u of us) byOpening.set(Math.floor(u.game / 2), [...(byOpening.get(Math.floor(u.game / 2)) ?? []), u.candScore]);
    edges.push({ a, b, games: us.length, points: us.reduce((s2, u) => s2 + u.candScore, 0), pairScores: [...byOpening.values()].map((x) => x.reduce((s3, y) => s3 + y, 0) / x.length) });
  }
  const { fitted, used } = fitNetwork(edges);
  const configs = new Map<string, Candidate>();
  for (const u of sUnits) { configs.set(u.cand.name, u.cand); if (typeof u.opp !== 'number') configs.set(u.opp.name, u.opp); }
  for (const [name, c] of [...configs].sort((x, y) => x[1].nodes - y[1].nodes || x[1].errorBudget - y[1].errorBudget)) {
    if (LADDER_ANCHORS.has(name)) continue;
    const fit = fitted.get(name);
    const provisional = rungsOf(GAME_TYPE, c.style).find((r) => r.errorBudget === c.errorBudget && r.nodes === c.nodes)?.rating; // what rungs.ts says now (for comparison)
    strength.push({
      candidate: name, style: c.style, nodes: c.nodes, errorBudget: c.errorBudget,
      elo: fit ? r0(fit.elo) : null, pm: fit ? r0(fit.pm) : null,
      ...(provisional !== undefined ? { ratingInRungsTs: provisional } : {}),
      ...(c.style !== 'classic' && c.errorBudget === 0 && LADDER_ANCHORS.has(`n${c.nodes}`) ? { classicRatingSameNodes: LADDER_ANCHORS.get(`n${c.nodes}`) } : {}),
      edges: edges.filter((e) => e.a === name).map((e) => { const i = used.get(e)!; return { opp: e.b, games: e.games, points: e.points, p: r2(i.p), diff: r0(i.y), seDiff: r0(i.se), used: i.used }; }),
    });
  }
  // --- cost
  const cost: unknown[] = [];
  for (const u of units.filter((x): x is CostUnit => x.kind === 'cost').sort((a, b) => a.nodes - b.nodes)) {
    const c = statOf(u.classicMs), a = statOf(u.considerateMs), b = statOf(u.cooperativeMs);
    cost.push({
      nodes: u.nodes, positions: u.positions,
      classicMs: r2(c.mean), classicMsPm: r2(1.96 * c.se), considerateMs: r2(a.mean), considerateMsPm: r2(1.96 * a.se), cooperativeMs: r2(b.mean), cooperativeMsPm: r2(1.96 * b.se),
      loadavgAtRun: r2(u.loadavg), cpus: u.cpus,
    });
  }
  const result = {
    v: 1, gameType: GAME_TYPE, date: new Date().toISOString(), seed: seedBase, quick,
    constants: { DELTA_CONSIDERATE, DELTA_COOPERATIVE, LAMBDA, BASELINE_BAND, HUMAN_PROXY_NODES, OPENING_PLIES, TAU, MOVE_LIMIT },
    units: { finished: units.length, expected: expected.length, left: expected.filter((u) => !existsSync(unitFile(u.id))).length },
    gamesPerPairing, denialGames, ladder: LADDER.map((n) => ({ nodes: n, elo: ratingOfNodes(GAME_TYPE, n) })),
    denial, strength, cost,
  };
  const tmp = `${out}.tmp.agg.${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(result, null, 2)}\n`);
  renameSync(tmp, out!);
  process.stderr.write(`${NAME}: wrote ${out} (${units.length} of ${expected.length} units)\n`);
}

if (values.aggregate) {
  aggregate();
  process.exit(0);
}

// ------------------------------------------------------------------------------------------------------------------ run
let stopSignal: string | null = null;
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { stopSignal = s; });

// CLEANUP (the wrapper holds the lock of this shard): temporary files of this shard from an earlier run
for (const f of [...readdirSync(unitsDir), ...readdirSync(join(out, '..')).filter((x) => x.startsWith(basename(out)))]) {
  if (f.includes(tmpMark) && !f.endsWith(`.${process.pid}`)) {
    const p = f.startsWith(basename(out)) ? join(out, '..', f) : join(unitsDir, f);
    try { unlinkSync(p); counters.cleanup++; process.stderr.write(`${NAME}: CLEANUP removed ${f}\n`); } catch { /* gone already */ }
  }
}

const manifestDir = values.public as string;
const mainFile = join(manifestDir, 'engines', 'cpp', 'engine-cpp.js');
if (!existsSync(mainFile)) die(`${mainFile} is missing; build the engines (scripts/web/build-wasm.zsh)`, 1);
const factory = ((await import(/* @vite-ignore */ pathToFileURL(mainFile).href)) as { default: CppModuleFactory }).default;
const core = await CppCore.create(factory);
core.installTable(new Uint8Array(gunzipSync(readFileSync(join(manifestDir, 'tables', 'rows2.bin.gz')))), true);

/** The Engine interface over the synchronous core: only what ConcessionEngine.choose calls is real. */
const innerEngine = {
  analyse: async (h: readonly number[], m: readonly number[] | null, n: number) => core.analyse(h, m, n),
  hopGains: async (h: readonly number[], m: readonly number[] | null) => core.hopGains(h, m),
  choose: async (h: readonly number[]) => core.choose(h),
} as unknown as Engine & { hopGains: (h: readonly number[], m: readonly number[] | null) => Promise<ReturnType<CppCore['hopGains']>> };

const profileOf = (c: { style: PlayStyle; nodes: number; errorBudget: number }): ConcessionProfile => ({ style: c.style, nodes: c.nodes, errorBudget: c.errorBudget, ladderBonus: 0 });

type Mover = (history: number[]) => Promise<number>;
class Stopped extends Error {}
const mix = (...xs: number[]): number => xs.reduce((a, x) => (Math.imul(a ^ x, 0x9e3779b1) + 0x7f4a7c15) >>> 0, 0x12345);

/** Random opening of OPENING_PLIES plies; the same seed gives the same opening for every engine. */
function opening(seed: number): number[] {
  const random = mulberry32(seed);
  const history: number[] = [];
  for (let i = 0; i < OPENING_PLIES; i++) {
    const legal = core.legalMoves(history);
    history.push(legal[Math.floor(random() * legal.length)]!);
  }
  return history;
}

/** Plays from `history` until the game ends; `movers[seat]` chooses. Returns the winner seat or -1 for a draw. onMove sees every move before it is made. */
async function play(history: number[], movers: [Mover, Mover], onMove?: (h: number[], seat: number, move: number) => void): Promise<number> {
  for (;;) {
    if (stopSignal) throw new Stopped();
    const o = core.outcome(history);
    if (o.kind === 'win') return o.winner;
    if (o.kind !== 'ongoing' || history.length >= MOVE_LIMIT) return -1;
    const seat = history.length % 2;
    const move = await movers[seat]!(history);
    onMove?.(history, seat, move);
    history.push(move);
  }
}

const classicMover = (): Mover => async (h) => core.choose(h).move;

function baselineMover(nodes: number, seed: number): Mover {
  const random = mulberry32(seed);
  return async (h) => {
    const a = core.analyse(h, null, nodes);
    const best = Math.max(...a.scores);
    const allowed = a.moves.filter((_, i) => effectiveLoss(best, a.scores[i]!) <= BASELINE_BAND);
    return allowed[Math.floor(random() * allowed.length)]!;
  };
}

function engineMover(kind: string, nodes: number, humanSeat: number, seed: number): Mover {
  if (kind === 'classic') return classicMover();
  if (kind === 'baseline') return baselineMover(nodes, seed);
  const ce = new ConcessionEngine(innerEngine, [humanSeat], profileOf({ style: kind as PlayStyle, nodes, errorBudget: 0 }), seed);
  return async (h) => (await ce.choose(h)).move;
}

async function runDenial(u: UnitSpec): Promise<DenialUnit> {
  const t0 = performance.now();
  const engineSeat = u.game % 2; // colours alternate by game index; the opening is the same for all engines of a game index
  const humanSeat = 1 - engineSeat;
  const nodes = u.nodes!;
  core.newGame({ nodes: engineSeat === 0 ? [nodes, HUMAN_PROXY_NODES] : [HUMAN_PROXY_NODES, nodes] });
  const history = opening(mix(seedBase, 1, u.game));
  const moves: number[] = [];
  const engineM = engineMover(u.engine!, nodes, humanSeat, mix(seedBase, 2, u.game));
  const movers: [Mover, Mover] = engineSeat === 0 ? [engineM, classicMover()] : [classicMover(), engineM];
  const winner = await play(history, movers, (h, seat, move) => {
    if (seat !== engineSeat || h.length < OPENING_PLIES) return;
    const g = core.hopGains(h, [move]);
    const before = g.before[humanSeat]!;
    const after = g.after[0]![humanSeat]!;
    moves.push(Math.max(0, before - after), after, before);
  });
  return { v: 1, id: u.id, kind: 'denial', engine: u.engine!, nodes, game: u.game, plies: history.length, engineScore: winner === -1 ? 0.5 : winner === engineSeat ? 1 : 0, moves, ms: Math.round(performance.now() - t0) };
}

function concessionMover(c: Candidate, humanSeat: number, seed: number): Mover {
  if (c.style === 'classic' && c.errorBudget === 0) return classicMover();
  const ce = new ConcessionEngine(innerEngine, [humanSeat], profileOf(c), seed);
  return async (h) => (await ce.choose(h)).move;
}

async function runStrength(u: UnitSpec): Promise<StrengthUnit> {
  const t0 = performance.now();
  const c = u.cand!;
  const o = u.opp!;
  const candSeat = u.game % 2;
  const seatNodes = (x: Candidate): number => (x.style === 'classic' && x.errorBudget === 0 ? x.nodes : 1); // a concession engine never uses the seat budget
  core.newGame({ nodes: candSeat === 0 ? [seatNodes(c), seatNodes(o)] : [seatNodes(o), seatNodes(c)] });
  const history = opening(mix(seedBase, 3, Math.floor(u.game / 2))); // the two games of a pair share the opening
  const candM = concessionMover(c, 1 - candSeat, mix(seedBase, 4, u.game, c.errorBudget, c.nodes));
  const oppM = concessionMover(o, candSeat, mix(seedBase, 7, u.game, o.errorBudget, o.nodes));
  const winner = await play(history, candSeat === 0 ? [candM, oppM] : [oppM, candM]);
  return { v: 1, id: u.id, kind: 'strength', cand: c, opp: o, game: u.game, plies: history.length, candScore: winner === -1 ? 0.5 : winner === candSeat ? 1 : 0, ms: Math.round(performance.now() - t0) };
}

let positionCache: number[][] | null = null;
/** Fixed positions for the cost measurement: snapshots of seeded classic games (1000 nodes) at plies 10, 20, 30, 40. */
async function costPositionList(): Promise<number[][]> {
  if (positionCache) return positionCache;
  const list: number[][] = [];
  for (let s = 0; list.length < costPositions; s++) {
    core.newGame({ nodes: [1000, 1000] });
    const h = opening(mix(seedBase, 5, s));
    await play(h, [classicMover(), classicMover()], (hh) => {
      if (hh.length > 0 && hh.length % 10 === 0 && list.length < costPositions) list.push([...hh]);
    });
  }
  return (positionCache = list);
}

async function runCost(u: UnitSpec): Promise<CostUnit> {
  const t0 = performance.now();
  const positions = await costPositionList();
  const nodes = u.nodes!;
  const time = async (f: (h: number[]) => Promise<unknown>): Promise<number[]> => {
    const ms: number[] = [];
    for (const h of positions) {
      if (stopSignal) throw new Stopped();
      const t = performance.now();
      await f(h);
      ms.push(performance.now() - t);
    }
    return ms;
  };
  core.newGame({ nodes: [nodes, nodes] });
  const classic = await time(async (h) => core.choose(h));
  const mk = (style: PlayStyle): ConcessionEngine => new ConcessionEngine(innerEngine, [0], profileOf({ style, nodes, errorBudget: 0 }), mix(seedBase, 6));
  const considerate = mk('considerate');
  const cooperative = mk('cooperative');
  return {
    v: 1, id: u.id, kind: 'cost', nodes, positions: positions.length, classicMs: classic,
    considerateMs: await time(async (h) => considerate.choose(h)), cooperativeMs: await time(async (h) => cooperative.choose(h)),
    ms: Math.round(performance.now() - t0), loadavg: loadavg()[0]!, cpus: cpus().length,
  };
}

// ---- the work list: valid finished units are SKIP, damaged ones are removed (CLEANUP) and done again
const everything = allUnits();
const mine = everything.filter((_, i) => i % shardN === shardK - 1);
const todo: UnitSpec[] = [];
for (const u of mine) {
  const f = unitFile(u.id);
  if (existsSync(f)) {
    let valid = false;
    try { valid = readJson<{ v?: number; id?: string }>(f).id === u.id; } catch { valid = false; }
    if (valid) { counters.skip++; continue; }
    unlinkSync(f);
    counters.cleanup++;
    process.stderr.write(`${NAME}: CLEANUP removed damaged ${basename(f)}\n`);
  }
  todo.push(u);
}
total = todo.length;
counters.left = todo.length;
process.stderr.write(`${NAME}: shard ${shardTag}: ${todo.length} unit(s) to do, ${counters.skip} already done${quick ? ' (quick)' : ''}\n`);
writeStatus();

const doneMs = new Map<UnitKind, number[]>();
const meanMs = (k: UnitKind): number | null => { const a = doneMs.get(k); return a && a.length ? a.reduce((s, x) => s + x, 0) / a.length : null; };
const allDone = (): number[] => [...doneMs.values()].flat();
const guess = (k: UnitKind): number => meanMs(k) ?? (allDone().length ? allDone().reduce((s, x) => s + x, 0) / allDone().length : 20_000);

const tStart = performance.now();
let lastLine = 0;
for (const [index, u] of todo.entries()) {
  if (stopSignal) break;
  let unit: DenialUnit | StrengthUnit | CostUnit;
  try {
    unit = u.kind === 'denial' ? await runDenial(u) : u.kind === 'strength' ? await runStrength(u) : await runCost(u);
  } catch (e) {
    if (e instanceof Stopped) break; // the running unit is discarded; it stays left
    counters.error++;
    counters.left--;
    process.stderr.write(`${NAME}: ERROR ${u.id}: ${(e as Error).message}\n`);
    continue;
  }
  const path = unitFile(u.id);
  const tmp = `${path}${tmpMark}${process.pid}`;
  writeFileSync(tmp, JSON.stringify(unit));
  renameSync(tmp, path);
  counters.ok++;
  counters.left--;
  doneMs.set(u.kind, [...(doneMs.get(u.kind) ?? []), unit.ms]); // the rate counts real work only, never SKIPs
  const now = performance.now();
  if (now - lastLine >= 5000 || counters.left === 0) {
    lastLine = now;
    const elapsed = (now - tStart) / 1000;
    const eta = todo.slice(index + 1).reduce((s, x) => s + guess(x.kind), 0) / 1000;
    const line = `${counters.ok + counters.error}/${todo.length} ${u.id} ${(unit.ms / 1000).toFixed(1)}s  ${(counters.ok / elapsed * 60).toFixed(1)} units/min  ETA ${eta.toFixed(0)}s  elapsed ${elapsed.toFixed(0)}s`;
    process.stderr.write(`${line}\n`);
    writeStatus({ lastLine: line });
  }
}
writeStatus({ finishedAt: new Date().toISOString() });
const left = counters.left;
try { aggregate(); } catch (e) { process.stderr.write(`${NAME}: aggregate failed: ${(e as Error).message}\n`); }
process.stderr.write(
  `${NAME}: ${counters.ok} ok, ${counters.skip} skip, ${counters.error} error, ${counters.cleanup} cleanup, ${left} left` +
    `${stopSignal ? ' - stopped' : left === 0 && counters.error === 0 ? ' - nothing more to do' : counters.error ? ' - the next run repeats the errors' : ''}\n`,
);
process.exit(stopSignal ? (stopSignal === 'SIGINT' ? 130 : 143) : counters.error ? 1 : 0);
