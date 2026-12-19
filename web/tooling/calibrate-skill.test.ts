// Tests of scripts/web/calibrate-skill.mts: the pure parts (calibrate-skill-lib.ts) and the aggregate and usage paths of the script, which
// need no engine. The expected values are worked out by hand from the specification (docs/web-ui.md "Calibration", docs/rules.md "move limit"),
// not read from the code's output. The engine runs themselves are measured by running the script (docs/web-ui.md), not here.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULT_VARIANT, moveLimit } from '../src/game/variant';
import {
  buildLadder, largestRise, oneOrMany, parseRows, parseShard, randomMoverStat, randomUnitName, randomUnitPattern, rawLadder, shardOf, unitName, unitPattern, variantForRows,
} from '../../scripts/web/calibrate-skill-lib';

const webDir = fileURLToPath(new URL('../', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'calibrate-skill-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('flags and names', () => {
  it('--rows accepts 4 and 5 only', () => {
    expect(parseRows('4')).toBe(4);
    expect(parseRows('5')).toBe(5);
    for (const bad of ['', '3', '6', '4.0', '05', 'five']) expect(parseRows(bad)).toBeNull();
  });

  it('the calibrated game: two players, adjacent jumps, and the move limit of the rules (200 plies on 4 rows, 250 on 5)', () => {
    expect(variantForRows(4)).toEqual(DEFAULT_VARIANT);
    expect(variantForRows(5)).toEqual({ jump: 'adjacent', players: 2, rows: 5 });
    expect(moveLimit(variantForRows(4))).toBe(200);
    expect(moveLimit(variantForRows(5))).toBe(250);
    expect(Object.isFrozen(variantForRows(4))).toBe(false); // a copy: the shared default is never handed out
  });

  it('4 rows keeps the old file names; 5 rows carries the rows in the name; the patterns never cross', () => {
    expect(unitName(4, 500, 3)).toBe('r500-g3.json');
    expect(unitName(5, 500, 3)).toBe('rows5-r500-g3.json');
    expect(unitPattern(4).test('r500-g3.json')).toBe(true);
    expect(unitPattern(4).test('rows5-r500-g3.json')).toBe(false);
    expect(unitPattern(5).test('rows5-r500-g3.json')).toBe(true);
    expect(unitPattern(5).test('r500-g3.json')).toBe(false);
    expect(unitPattern(4).test('rm-rows4-g3.json')).toBe(false);
    expect(randomUnitName(5, 7)).toBe('rm-rows5-g7.json');
    expect(randomUnitPattern(5).test('rm-rows5-g7.json')).toBe(true);
    expect(randomUnitPattern(5).test('rm-rows4-g7.json')).toBe(false);
  });

  it('--shard i/n: n processes cover the list once, without overlap', () => {
    expect(parseShard('0/1')).toEqual({ index: 0, count: 1 });
    expect(parseShard('5/6')).toEqual({ index: 5, count: 6 });
    for (const bad of ['6/6', '1/0', '-1/2', '1', 'a/b', '1/2/3']) expect(parseShard(bad)).toBeNull();
    const list = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    expect(shardOf(list, 0, 3)).toEqual([0, 3, 6, 9]);
    expect(shardOf(list, 1, 3)).toEqual([1, 4, 7]);
    expect(shardOf(list, 2, 3)).toEqual([2, 5, 8]);
    expect(shardOf(list, 0, 1)).toEqual(list);
  });
});

describe('the ladder from unit files', () => {
  // losses 0, 50, 300 (capped to 200), 10 -> capped 0, 50, 200, 10: mean 65, median (10 + 50) / 2 = 30;
  // deviations -65, -15, 135, -55 -> squares 4225 + 225 + 18225 + 3025 = 25700; variance 25700 / 3; se = sqrt(25700 / 3 / 4)
  const unit = (nodes: number, losses: number[]) => ({ nodes, moves: losses.flatMap((l, i) => [i, l]) });

  it('one rung: capped mean, median and standard error', () => {
    const [r] = rawLadder([unit(100, [0, 50]), unit(100, [300, 10])], null);
    expect(r).toMatchObject({ nodes: 100, games: 2, moves: 4, stat: 65, median: 30 });
    expect(r!.se).toBeCloseTo(Math.sqrt(25700 / 3 / 4), 10);
  });

  it('rungs come out ascending; `only` keeps the named budgets', () => {
    const units = [unit(500, [1]), unit(50, [2]), unit(100, [3])];
    expect(rawLadder(units, null).map((r) => r.nodes)).toEqual([50, 100, 500]);
    expect(rawLadder(units, [100, 500]).map((r) => r.nodes)).toEqual([100, 500]);
  });

  it('smoothing pools a rise: stats 20, 10, 12 with equal weights give 20, 11, 11; one violation; resolved from the pooled rung on', () => {
    const raw = [20, 10, 12].map((stat, i) => ({ nodes: [100, 1000, 10_000][i]!, games: 16, moves: 100, stat, median: 0, se: 1 }));
    const { ladder, violations, resolvedUpTo } = buildLadder(raw);
    expect(ladder.map((r) => r.smoothed)).toEqual([20, 11, 11]);
    expect(ladder.map((r) => r.stat)).toEqual([20, 10, 12]);
    expect(violations).toBe(1);
    expect(resolvedUpTo).toBe(1000); // 11 - 11 <= se at the second rung, 20 - 11 > se at the first
  });

  it('oneOrMany: one value stays a number, several become a sorted array of numbers', () => {
    expect(oneOrMany([1000, 1000])).toBe(1000);
    expect(oneOrMany([0])).toBe(0);
    expect(oneOrMany([2000, 1000, 2000])).toEqual([1000, 2000]);
  });

  it('largestRise: the biggest increase in points and its size in standard errors of the difference', () => {
    // stats 10, 12, 11, 17: rises 2 (z = 2 / hypot(1, 1)), none, 6 (z = 6 / hypot(1, 2)); the larger rise in points is 11 -> 17
    const rung = (nodes: number, stat: number, se: number) => ({ nodes, games: 1, moves: 1, stat, median: 0, se });
    const r = largestRise([rung(1, 10, 1), rung(2, 12, 1), rung(3, 11, 1), rung(4, 17, 2)])!;
    expect([r.from, r.to, r.diff]).toEqual([3, 4, 6]);
    expect(r.z).toBeCloseTo(6 / Math.sqrt(5), 10);
    expect(largestRise([rung(1, 10, 1), rung(2, 9, 1)])).toBeNull();
  });

  it('the random mover: capped mean of every move', () => {
    const s = randomMoverStat([0, 50, 300, 10])!;
    expect(s).toMatchObject({ moves: 4, stat: 65, median: 30 });
    expect(s.se).toBeCloseTo(Math.sqrt(25700 / 3 / 4), 10);
    expect(randomMoverStat([])).toBeNull();
  });
});

describe('the script (no engine needed)', () => {
  const run = (...args: string[]) =>
    spawnSync('node', ['--import', './bench/register.mjs', '../scripts/web/calibrate-skill.mts', ...args], { cwd: webDir, encoding: 'utf8' });
  const writeUnit = (dir: string, file: string, unit: object): void => writeFileSync(join(dir, file), JSON.stringify(unit));
  const base = { seed: 1000, plies: 10, winner: 0, ms: 1, engineVersion: 'abc1234-dirty' };

  it('a wrong call ends with 2', () => {
    const w = join(scratch, 'usage');
    for (const args of [['--work', w, '--rows', '6'], ['--work', w, '--shard', '3/3'], ['--work', w, '--random-mover', '--rungs', '50'], ['--rows', '5']]) {
      expect(run(...args).status, args.join(' ')).toBe(2);
    }
  });

  it('--rows 5 aggregates only the 5-row files, writes `rows: 5` and keeps every field of the 4-row format', () => {
    const w = join(scratch, 'agg');
    mkdirSync(w);
    // 5 rows: rung 50 has losses 40 and 60 (mean 50), rung 100 has 10 and 30 (mean 20)
    writeUnit(w, 'rows5-r50-g0.json', { ...base, rows: 5, nodes: 50, game: 0, moves: [4, 40, 6, 60] });
    writeUnit(w, 'rows5-r100-g0.json', { ...base, rows: 5, nodes: 100, game: 0, moves: [4, 10, 6, 30] });
    writeUnit(w, 'r50-g0.json', { ...base, nodes: 50, game: 0, moves: [4, 999] }); // a 4-row file in the same directory is not counted
    const out = join(w, 'calibration.r5.json');
    const r = run('--aggregate', '--work', w, '--rows', '5', '--out', out);
    expect(r.status, r.stderr).toBe(0);
    const c = JSON.parse(readFileSync(out, 'utf8'));
    expect(c.rows).toBe(5);
    for (const key of ['v', 'statistic', 'analysisNodes', 'engine', 'date', 'openingPlies', 'seeds', 'ladder', 'resolvedUpTo', 'notes']) expect(c).toHaveProperty(key);
    expect(c.analysisNodes).toBe(20_000);
    expect(c.statistic.cap).toBe(200);
    expect(c.engine.version).toBe('abc1234'); // "-dirty" is dropped
    expect(c.ladder.map((l: { nodes: number; stat: number; moves: number; smoothed: number }) => [l.nodes, l.moves, l.stat, l.smoothed])).toEqual([[50, 2, 50, 50], [100, 2, 20, 20]]);
    expect(c.notes).toContain('5-row');
    expect(c.notes).toContain('The highest rung is 100 nodes.');
    for (const l of c.ladder) for (const k of ['nodes', 'moves', 'games', 'stat', 'median', 'se', 'smoothed']) expect(typeof l[k], k).toBe('number');
    expect(typeof c.resolvedUpTo).toBe('number');
    expect(c.seeds.every((x: unknown) => typeof x === 'number')).toBe(true);
    expect(typeof c.openingPlies).toBe('number');
  });

  it('4 rows: no `rows` field, the 4-row files only', () => {
    const w = join(scratch, 'agg4');
    mkdirSync(w);
    writeUnit(w, 'r50-g0.json', { ...base, nodes: 50, game: 0, moves: [4, 40, 6, 60] });
    writeUnit(w, 'rows5-r50-g0.json', { ...base, rows: 5, nodes: 50, game: 0, moves: [4, 999] });
    const out = join(w, 'c.json');
    expect(run('--aggregate', '--work', w, '--out', out).status).toBe(0);
    const c = JSON.parse(readFileSync(out, 'utf8'));
    expect(c).not.toHaveProperty('rows');
    expect(c.notes).not.toContain('highest rung'); // the 4-row notes are unchanged
    expect(c.ladder).toHaveLength(1);
    expect(c.ladder[0].stat).toBe(50);
  });

  it('--aggregate --random-mover: capped mean over the games of the chosen board size', () => {
    const w = join(scratch, 'rm');
    mkdirSync(w);
    const rm = { rows: 5, opponentNodes: 1000, maxMoves: 0, plies: 8, ms: 1, engineVersion: 'abc1234' };
    writeUnit(w, 'rm-rows5-g0.json', { ...rm, game: 0, seed: 1000, losses: [0, 50] });
    writeUnit(w, 'rm-rows5-g1.json', { ...rm, game: 1, seed: 1001, losses: [300, 10] });
    writeUnit(w, 'rm-rows4-g0.json', { ...rm, rows: 4, game: 0, seed: 1000, losses: [200] });
    const out = join(w, 'rm.json');
    const r = run('--aggregate', '--random-mover', '--work', w, '--rows', '5', '--out', out);
    expect(r.status, r.stderr).toBe(0);
    const c = JSON.parse(readFileSync(out, 'utf8'));
    expect(c).toMatchObject({ rows: 5, games: 2, moves: 4, stat: 65, median: 30, analysisNodes: 20_000 });
    // numbers stay numbers (a .join(',') once turned them into the strings "1000" and "0")
    expect(c.opponent.nodes).toBe(1000);
    expect(c.maxMoves).toBe(0);
    for (const key of ['rows', 'analysisNodes', 'games', 'moves', 'stat', 'median', 'se']) expect(typeof c[key], key).toBe('number');
    expect(c.seeds).toEqual([1000, 1001]);
    expect(typeof c.engine.version).toBe('string');
  });

  it('--aggregate --random-mover: games with different settings give a sorted array of numbers, not a joined string', () => {
    const w = join(scratch, 'rm-mixed');
    mkdirSync(w);
    const rm = { rows: 5, plies: 8, ms: 1, engineVersion: 'abc1234' };
    writeUnit(w, 'rm-rows5-g0.json', { ...rm, game: 0, seed: 1000, opponentNodes: 2000, maxMoves: 0, losses: [0] });
    writeUnit(w, 'rm-rows5-g1.json', { ...rm, game: 1, seed: 1001, opponentNodes: 1000, maxMoves: 30, losses: [10] });
    const out = join(w, 'rm.json');
    expect(run('--aggregate', '--random-mover', '--work', w, '--rows', '5', '--out', out).status).toBe(0);
    const c = JSON.parse(readFileSync(out, 'utf8'));
    expect(c.opponent.nodes).toEqual([1000, 2000]);
    expect(c.maxMoves).toEqual([0, 30]);
  });

  it('--aggregate on a missing work directory fails (1) and does not create it', () => {
    const w = join(scratch, 'no-such-dir');
    expect(run('--aggregate', '--work', w, '--out', join(scratch, 'x.json')).status).toBe(1);
    expect(existsSync(w)).toBe(false);
  });

  it('--status is read-only: it creates neither the work directory nor a lock file', () => {
    const w = join(scratch, 'status-fresh');
    const wrapper = fileURLToPath(new URL('../../scripts/web/calibrate-skill.zsh', import.meta.url));
    const r = spawnSync('zsh', [wrapper, '--status', '--work', w, '--rows', '5'], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('not running');
    expect(existsSync(w)).toBe(false);
    mkdirSync(w);
    expect(spawnSync('zsh', [wrapper, '--status', '--work', w], { encoding: 'utf8' }).status).toBe(0);
    expect(readdirSync(w)).toEqual([]); // an existing directory gets no lock file either
  });
});
