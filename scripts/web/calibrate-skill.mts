// Calibration of the skill estimate (docs/web-ui.md, section "Skill estimate"). Run it through scripts/web/calibrate-skill.zsh.
//
// For each node budget of a ladder, the engine at that budget plays whole games against itself. The first OPENING plies of each
// game are random legal moves (seeded: the seed of game i is SEED + i, the same for every budget, so the budgets are measured on
// the same openings). For every engine move after the opening, the script measures the loss exactly as the app does: all legal
// moves of the position before the move are scored with engine.analyse at SKILL_NODES (the same analysis player and budget), and
// loss = scoreLoss(best score, score of the move played). The raw losses go to one file per (budget, game); `--aggregate` turns
// the files into web/src/skill/calibration.json (statistic of stats.ts, isotonic smoothing, notes on monotonicity).
//
//   run mode (default)   --work DIR --rungs 500,1000,...  --games N  [--seed S] [--opening N] [--public DIR] [--rows 4|5] [--shard i/n]
//   aggregate mode       --aggregate --work DIR --out FILE [--rungs ...] [--rows 4|5]
//   random mover         --random-mover --work DIR --games N [--seed S] [--rows 4|5] [--opponent-nodes N] [--max-moves N] [--shard i/n]
//                        --aggregate --random-mover --work DIR --out FILE [--rows 4|5]
//
// --rows 5 calibrates the 5-row board (15 pieces, move limit 250, no race table): the same statistic, the same analysis budget. The files of
// a 5-row run are named rows5-r<nodes>-g<game>.json, the result gets a top-level `rows: 5`. Without --rows (4 rows) nothing changes: file
// names, results and the 4-row calibration.json are as before. --shard i/n lets n processes share one work dir: process i does every n-th unit.
// --random-mover measures the mean capped loss of a player that picks uniformly among the legal moves (side 0) against the engine at
// --opponent-nodes (default 1000, the setting of web/src/skill/skill.real.test.ts); every random move is analysed like a human move.
//
// Resume: a finished (budget, game) has its file in DIR; a rerun skips it. Files are written under a temporary name and renamed.
// Exit: 0 = done or nothing left, 1 = error, 2 = wrong call, 130/143 = stopped (the running game is discarded).
import { readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';
import { CppCore } from '../../web/src/engines/cpp/core';
import type { CppModuleFactory } from '../../web/src/engines/cpp/core';
import { SKILL_NODES, scoreLoss } from '../../web/src/engines/analysis';
import type { Calibration } from '../../web/src/skill/calibration';
import { LOSS_CAP, seededRandom } from '../../web/src/skill/stats';
import { moveLimit } from '../../web/src/game/variant';
import { needsTable } from '../../web/src/engines/variant-args';
import {
  buildLadder, largestRise, oneOrMany, parseRows, parseShard, randomMoverStat, randomUnitName, randomUnitPattern, rawLadder, round2, shardOf, unitName, unitPattern,
  variantForRows,
} from './calibrate-skill-lib';

const webDir = fileURLToPath(new URL('../../web/', import.meta.url));
const USAGE =
  'usage: calibrate-skill.mts --work DIR [--rungs a,b,c] [--games N] [--seed S] [--opening N] [--public DIR] [--rows 4|5] [--shard i/n] | --aggregate --work DIR --out FILE [--rows 4|5]' +
  ' | --random-mover --work DIR --games N [--seed S] [--rows 4|5] [--opponent-nodes N] [--max-moves N] [--shard i/n] | --aggregate --random-mover --work DIR --out FILE [--rows 4|5]';
const DEFAULT_RUNGS = [500, 1000, 2000, 5000, 10_000, 20_000, 50_000, 100_000, 200_000, 500_000];
// The game rules end a game at moveLimit(variant) plies: 200 on 4 rows, 250 on 5 rows (web/src/game/variant.ts); the engine refuses to move after that.

function die(message: string, code: number): never {
  process.stderr.write(`calibrate-skill: ${message}\n`);
  return process.exit(code);
}

let values: ReturnType<typeof parseArgs>['values'];
try {
  values = parseArgs({
    options: {
      work: { type: 'string' }, rungs: { type: 'string' }, games: { type: 'string', default: '12' }, seed: { type: 'string', default: '1000' },
      opening: { type: 'string', default: '4' }, public: { type: 'string', default: join(webDir, 'public') },
      aggregate: { type: 'boolean', default: false }, out: { type: 'string' },
      rows: { type: 'string', default: '4' }, shard: { type: 'string', default: '0/1' }, 'random-mover': { type: 'boolean', default: false },
      'opponent-nodes': { type: 'string', default: '1000' }, 'max-moves': { type: 'string', default: '0' },
    },
    strict: true,
  }).values;
} catch (e) {
  die(`${(e as Error).message}\n${USAGE}`, 2);
}
const work = values.work as string | undefined;
if (!work) die(USAGE, 2);
const rungs = values.rungs ? (values.rungs as string).split(',').map(Number) : DEFAULT_RUNGS;
if (rungs.some((r) => !Number.isInteger(r) || r < 1)) die(`bad --rungs\n${USAGE}`, 2);
const games = Number(values.games);
const seedBase = Number(values.seed);
const openingPlies = Number(values.opening);
if (![games, seedBase, openingPlies].every(Number.isInteger) || games < 1) die(USAGE, 2);
const rows = parseRows(values.rows as string) ?? die(`bad --rows (4 or 5)\n${USAGE}`, 2);
const shard = parseShard(values.shard as string) ?? die(`bad --shard (i/n with 0 <= i < n)\n${USAGE}`, 2);
const randomMover = values['random-mover'] as boolean;
const opponentNodes = Number(values['opponent-nodes']);
const maxMoves = Number(values['max-moves']);
if (![opponentNodes, maxMoves].every(Number.isInteger) || opponentNodes < 1 || maxMoves < 0) die(USAGE, 2);
if (randomMover && values.rungs) die(`--random-mover takes no --rungs\n${USAGE}`, 2);
const variant = variantForRows(rows);
const moveCap = moveLimit(variant);
if (values.aggregate) {
  if (!existsSync(work)) die(`work directory ${work} does not exist`, 1);
} else {
  mkdirSync(work, { recursive: true });
}

const unitFile = (nodes: number, game: number): string => join(work, unitName(rows, nodes, game));
const randomFile = (game: number): string => join(work, randomUnitName(rows, game));

interface Unit {
  nodes: number;
  game: number;
  seed: number;
  /** Plies of the finished game, and who won (side of the last mover), or -1 if the ply limit ended it. */
  plies: number;
  winner: number;
  /** For each analysed move: its ply and its raw loss, flattened [ply, loss, ply, loss, ...]. */
  moves: number[];
  ms: number;
  engineVersion: string;
  /** Only in a 5-row run; the 4-row unit files have no such field. */
  rows?: 5;
}

/** One game of the random-mover measurement: the raw losses of the random mover's moves. */
interface RandomUnit {
  rows: number;
  game: number;
  seed: number;
  opponentNodes: number;
  maxMoves: number;
  plies: number;
  losses: number[];
  ms: number;
  engineVersion: string;
}

const readUnit = (path: string): Unit => JSON.parse(readFileSync(path, 'utf8')) as Unit;

// ---------------------------------------------------------------------------------------------------------------- aggregate
if (values.aggregate && randomMover) {
  const out = values.out as string | undefined;
  if (!out) die(USAGE, 2);
  const files = readdirSync(work).filter((f) => randomUnitPattern(rows).test(f));
  const units = files.map((f) => JSON.parse(readFileSync(join(work, f), 'utf8')) as RandomUnit).sort((a, b) => a.game - b.game);
  if (units.length === 0) die(`no random-mover unit files for ${rows} rows in ${work}`, 1);
  const s = randomMoverStat(units.flatMap((u) => u.losses))!;
  const result = {
    v: 1,
    rows,
    statistic: { name: 'mean of the per-move losses of a uniformly random mover (side 0), each capped at cap points', cap: LOSS_CAP },
    analysisNodes: SKILL_NODES,
    opponent: { id: 'cpp-wasm', nodes: oneOrMany(units.map((u) => u.opponentNodes)) },
    engine: { id: 'cpp-wasm', version: [...new Set(units.map((u) => u.engineVersion.replace(/-dirty$/, '')))].join(',') },
    date: new Date().toISOString().slice(0, 10),
    seeds: units.map((u) => u.seed),
    games: units.length,
    moves: s.moves,
    maxMoves: oneOrMany(units.map((u) => u.maxMoves)),
    stat: round2(s.stat),
    median: round2(s.median),
    se: round2(s.se),
    notes:
      `A player that picks uniformly among the legal moves plays side 0 against the engine; every random move is analysed at ${SKILL_NODES} nodes ` +
      'like a human move. The standard error treats the moves as independent, which they are not.',
  };
  const tmp = `${out}.tmp.${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(result, null, 2)}\n`);
  renameSync(tmp, out);
  process.stderr.write(`calibrate-skill: wrote ${out}; random mover on ${rows} rows: ${result.stat} +- ${result.se} over ${result.moves} moves in ${result.games} game(s)\n`);
  process.exit(0);
}
if (values.aggregate) {
  const out = values.out as string | undefined;
  if (!out) die(USAGE, 2);
  const files = readdirSync(work).filter((f) => unitPattern(rows).test(f));
  const units = files.map((f) => readUnit(join(work, f)));
  const raw = rawLadder(units, values.rungs ? rungs : null);
  const nodesList = raw.map((r) => r.nodes);
  if (nodesList.length === 0) die(`no unit files in ${work}`, 1);
  const { ladder, violations, resolvedUpTo } = buildLadder(raw);
  const versions = [...new Set(units.map((u) => u.engineVersion.replace(/-dirty$/, "")))]; // "dirty": only web/ files differed during the run
  const seeds = [...new Set(units.map((u) => u.seed))].sort((a, b) => a - b);
  // Only the 5-row notes carry these two sentences, so that the notes of the 4-row default stay as they were.
  const rise = rows === 5 ? largestRise(raw) : null;
  const top = nodesList[nodesList.length - 1]!;
  const rows5Notes =
    rows === 5
      ? ` The highest rung is ${top} nodes.` +
        (rise
          ? ` The largest rise of the raw ladder is ${rise.from} to ${rise.to} nodes: +${round2(rise.diff)} points, ${rise.z.toFixed(1)} standard errors of the difference` +
            ' (square root of the sum of the squared standard errors of the two rungs; the moves of a game are not independent, so the true figure is smaller).'
          : '')
      : '';
  const calibration: Calibration & { rows?: 5 } = {
    v: 1,
    ...(rows === 5 ? { rows: 5 as const } : {}),
    statistic: { name: 'mean of the per-move losses, each capped at cap points', cap: LOSS_CAP },
    analysisNodes: SKILL_NODES,
    engine: { id: 'cpp-wasm', version: versions.join(',') },
    date: new Date().toISOString().slice(0, 10),
    openingPlies,
    seeds,
    ladder,
    resolvedUpTo,
    notes:
      `Self-play with the engine at each node budget${rows === 5 ? ' on the 5-row board (15 pieces, move limit 250)' : ''}; loss of every move after the random opening, measured by analyse at ${SKILL_NODES} nodes. ` +
      `${violations} of ${raw.length - 1} neighbouring rungs of the raw ladder increased with the budget` +
      (violations > 0 ? ' (noise); the column "smoothed" is the isotonic fit that the app uses.' : '; the raw ladder was already monotone.') +
      rows5Notes,
  };
  const tmp = `${out}.tmp.${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(calibration, null, 2)}\n`);
  renameSync(tmp, out);
  process.stderr.write(`calibrate-skill: wrote ${out}; ${violations} violation(s) in the raw ladder\n`);
  for (const r of ladder) process.stderr.write(`  ${String(r.nodes).padStart(7)} nodes  ${String(r.moves).padStart(5)} moves  stat ${r.stat}  smoothed ${r.smoothed}  median ${r.median}\n`);
  process.stderr.write(`  resolved up to ${calibration.resolvedUpTo} nodes\n`);
  process.exit(0);
}

// ---------------------------------------------------------------------------------------------------------------- run
let stopSignal: string | null = null;
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { stopSignal = s; });
// A node signal handler runs only when the event loop gets control. The engine calls are synchronous, so every ply hands control back once;
// without it the handler would never run and SIGINT/SIGTERM would be ignored until the run ended (measured 2026-12-19: SIGTERM did nothing for 30 s).
const yieldToSignals = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Whether a process with this id exists (signal 0 only checks): the temporary file of a live process belongs to a running shard. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}
let cleanup = 0;
for (const f of readdirSync(work)) {
  const m = /\.tmp\.(\d+)$/.exec(f);
  if (m && !alive(Number(m[1]))) {
    cleanup++;
    unlinkSync(join(work, f)); // CLEANUP: leftover of an interrupted run (a live pid is another shard of this work dir)
    process.stderr.write(`calibrate-skill: CLEANUP removed ${f}\n`);
  }
}

const manifest = JSON.parse(readFileSync(join(values.public as string, 'engines', 'engines.json'), 'utf8')) as {
  version: string;
  engines: Record<string, { files: { path: string }[] }>;
};
const entry = manifest.engines['cpp-wasm'] ?? die('engines.json has no cpp-wasm; run devenv tasks run web:engines', 1);
const mainFile = entry.files.find((f) => f.path.endsWith('.js'))?.path ?? die('cpp-wasm has no .js file', 1);
const factory = ((await import(/* @vite-ignore */ pathToFileURL(join(values.public as string, mainFile)).href)) as { default: CppModuleFactory }).default;
const core = await CppCore.create(factory);
// The 5-row board needs no race table (needsTable): the table was built for 10 pieces and the engine turns race play off there.
if (needsTable(variant)) core.installTable(new Uint8Array(gunzipSync(readFileSync(join(values.public as string, 'tables', 'rows2.bin.gz')))), true);

// The shard of a unit is its position in the list of ALL units (finished or not), so it does not change as units finish: a run with another
// shard count, or a shard started later, takes exactly the units that no other shard of the same count owns.
const allJobs: { nodes: number; game: number }[] = [];
if (randomMover) {
  for (let game = 0; game < games; game++) allJobs.push({ nodes: opponentNodes, game });
} else {
  for (const nodes of rungs) for (let game = 0; game < games; game++) allJobs.push({ nodes, game });
}
const mine = shardOf(allJobs, shard.index, shard.count);
const isDone = (j: { nodes: number; game: number }): boolean => existsSync(randomMover ? randomFile(j.game) : unitFile(j.nodes, j.game));
const todo = mine.filter((j) => !isDone(j));
const skip = mine.length - todo.length;
const known = new Map<number, number[]>(); // ms per finished unit, by budget, for the ETA
for (const nodes of randomMover ? [] : rungs) {
  for (let game = 0; game < games; game++) {
    if (existsSync(unitFile(nodes, game))) known.set(nodes, [...(known.get(nodes) ?? []), readUnit(unitFile(nodes, game)).ms]);
  }
}
const mean = (a: number[]): number => a.reduce((s, x) => s + x, 0) / a.length;
const allMs = (): number[] => [...known.values()].flat();
const estimate = (nodes: number): number => (known.get(nodes) ? mean(known.get(nodes)!) : allMs().length ? mean(allMs()) * (nodes / 20_000) ** 0.5 : 60_000);

let lastPly = 0; // throttle of the progress line inside a game
function progressInGame(label: string, ply: number): void {
  const nowMs = performance.now();
  if (nowMs - lastPly < 60_000) return;
  lastPly = nowMs;
  process.stderr.write(`calibrate-skill: ${label} at ply ${ply}/${moveCap}  elapsed ${((nowMs - tStart) / 1000).toFixed(0)}s\n`);
}

/** Plays one game of the random mover (side 0, uniform among the legal moves) against the engine and analyses each of its moves. Returns null if stopped. */
async function playRandomUnit(game: number): Promise<RandomUnit | null> {
  const seed = seedBase + game;
  const random = seededRandom(seed);
  const t0 = performance.now();
  core.newGame({ nodes: [opponentNodes, opponentNodes], variant });
  const history: number[] = [];
  const losses: number[] = [];
  while (history.length < moveCap) {
    await yieldToSignals();
    if (stopSignal) return null;
    if (maxMoves > 0 && losses.length >= maxMoves) break;
    if (core.legalMoves(history, variant).length === 0) break;
    const a = core.analyse(history, null, SKILL_NODES, variant);
    const at = Math.floor(random() * a.moves.length);
    losses.push(scoreLoss(a.position, a.scores[at]!));
    history.push(a.moves[at]!);
    if (history.length >= moveCap || core.legalMoves(history, variant).length === 0) break;
    history.push(core.choose(history, variant).move);
    progressInGame(`random g${game}`, history.length);
  }
  return { rows, game, seed, opponentNodes, maxMoves, plies: history.length, losses, ms: Math.round(performance.now() - t0), engineVersion: manifest.version };
}

/** Plays one game and measures the loss of every engine move after the opening. Returns null if stopped. */
async function playUnit(nodes: number, game: number): Promise<Unit | null> {
  const seed = seedBase + game;
  const random = seededRandom(seed);
  const t0 = performance.now();
  core.newGame({ nodes: [nodes, nodes], variant });
  const history: number[] = [];
  const moves: number[] = [];
  let winner = -1;
  for (let ply = 0; ply < moveCap; ply++) {
    await yieldToSignals();
    if (stopSignal) return null;
    const legal = core.legalMoves(history, variant);
    if (legal.length === 0) {
      winner = (history.length - 1) % 2; // the side that made the last move won
      break;
    }
    if (ply < openingPlies) {
      history.push(legal[Math.floor(random() * legal.length)]!);
      continue;
    }
    let move: number;
    try {
      move = core.choose(history, variant).move;
    } catch (e) {
      throw new Error(`${(e as Error).message} (ply ${ply}, seed ${seed}, ${legal.length} legal moves, history ${history.join(',')})`);
    }
    const a = core.analyse(history, null, SKILL_NODES, variant);
    const played = a.scores[a.moves.indexOf(move)];
    if (played === undefined) throw new Error(`the engine chose move ${move}, which analyse did not score (ply ${ply}, seed ${seed})`);
    moves.push(ply, scoreLoss(a.position, played));
    history.push(move);
    progressInGame(`r${nodes} g${game}`, ply);
  }
  const unit: Unit = { nodes, game, seed, plies: history.length, winner, moves, ms: Math.round(performance.now() - t0), engineVersion: manifest.version };
  return rows === 5 ? { ...unit, rows } : unit;
}

const rungsText = randomMover ? `random mover vs ${opponentNodes} nodes` : `rungs ${rungs.join(',')}`;
process.stderr.write(
  `calibrate-skill: ${todo.length} unit(s) to do, ${skip} already done (${rungsText}, ${games} game(s) each, ${rows} rows${shard.count > 1 ? `, shard ${shard.index}/${shard.count}` : ''})\n`,
);
let ok = 0;
let err = 0;
const tStart = performance.now();
let lastLine = 0;
for (const [index, u] of todo.entries()) {
  if (stopSignal) break;
  let unit: Unit | RandomUnit | null;
  try {
    unit = randomMover ? await playRandomUnit(u.game) : await playUnit(u.nodes, u.game);
  } catch (e) {
    err++;
    process.stderr.write(`calibrate-skill: ERROR ${randomMover ? 'random' : `r${u.nodes}`} g${u.game}: ${(e as Error).message}\n`);
    continue;
  }
  if (!unit) break; // stopped: the running game is discarded
  const path = randomMover ? randomFile(u.game) : unitFile(u.nodes, u.game);
  const tmp = `${path}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(unit));
  renameSync(tmp, path);
  ok++;
  if (!randomMover) known.set(u.nodes, [...(known.get(u.nodes) ?? []), unit.ms]);
  else known.set(0, [...(known.get(0) ?? []), unit.ms]);
  const nowMs = performance.now();
  if (nowMs - lastLine >= 5000 || ok + err === todo.length) {
    lastLine = nowMs;
    const elapsedS = (nowMs - tStart) / 1000;
    const etaS = todo.slice(index + 1).reduce((s, x) => s + (randomMover ? mean(known.get(0)!) : estimate(x.nodes)), 0) / 1000;
    const what = randomMover ? `random g${u.game} ${unit.plies} plies ${(unit as RandomUnit).losses.length} moves` : `r${u.nodes} g${u.game} ${unit.plies} plies ${(unit as Unit).moves.length / 2} moves`;
    process.stderr.write(
      `${ok + err}/${todo.length}  ${what} ${(unit.ms / 1000).toFixed(0)}s  ` +
        `rate ${((ok / elapsedS) * 3600).toFixed(1)} units/h  ETA ${etaS.toFixed(0)}s  elapsed ${elapsedS.toFixed(0)}s\n`,
    );
  }
}
const left = todo.length - ok - err;
process.stderr.write(
  `calibrate-skill: ${ok} ok, ${skip} skip, ${err} error, ${cleanup} cleanup, ${left} left${stopSignal ? ' - stopped' : left === 0 && err === 0 ? ' - nothing more to do' : ''}\n`,
);
process.exit(stopSignal ? (stopSignal === 'SIGINT' ? 130 : 143) : err ? 1 : 0);
