// Requirements: controller.ts header (update rule r += K (S - target), K schedule 160,120,96,80,64 then 48, clamp, guest, one
// result per game id, persistence under ml.adaptive.v1) and the plan's "Simulation (seeded, Unit)" section.
// Expected values are computed by hand from the formulas, not taken from program output.
import { describe, expect, it } from 'vitest';
import { ADAPTIVE_KEY, K_LATER, K_SCHEDULE, applyResult, browserAdaptiveStore, initialRating, initialState, kFor, loadState, parseAdaptive, saveState, update } from './controller';
import type { ControllerState } from './controller';
import { targetWinRate } from './game-type';
import { nearestRung, rungsOf, strongestRung, weakestRung } from './rungs';

const st = (rating: number, games = 0): ControllerState => ({ rating, games, version: 1, seen: [], clamped: null });
const T = '2p-adj-r4';

describe('update arithmetic (two players, target 0.5)', () => {
  it('first game K = 160: win 1000 -> 1080, loss -> 920, draw -> 1000', () => {
    expect(update(st(1000), 1, T).rating).toBe(1080);
    expect(update(st(1000), 0, T).rating).toBe(920);
    expect(update(st(1000), 0.5, T).rating).toBe(1000);
  });
  it('K schedule 160,120,96,80,64 then 48', () => {
    expect([...K_SCHEDULE]).toEqual([160, 120, 96, 80, 64]);
    expect(K_LATER).toBe(48);
    expect([0, 1, 2, 3, 4, 5, 6, 100].map(kFor)).toEqual([160, 120, 96, 80, 64, 48, 48, 48]);
    // win at games = 1 (second game): 1000 + 120 * 0.5 = 1060; at games = 5: 1000 + 48 * 0.5 = 1024
    expect(update(st(1000, 1), 1, T).rating).toBe(1060);
    expect(update(st(1000, 5), 1, T).rating).toBe(1024);
  });
  it('counts the game', () => {
    expect(update(st(1000, 2), 1, T).games).toBe(3);
  });
  it('three players, target 1/3: win +106.667, loss -53.333', () => {
    expect(targetWinRate('3p-adj-r4')).toBeCloseTo(1 / 3, 15);
    expect(update(st(1000), 1, '3p-adj-r4').rating).toBeCloseTo(1000 + 160 * (2 / 3), 9);
    expect(update(st(1000), 0, '3p-adj-r4').rating).toBeCloseTo(1000 - 160 / 3, 9);
    expect(update(st(1000), 1 / 3, '3p-adj-r4').rating).toBeCloseTo(1000, 9);
  });
  it('guest freezes the state, even the game count', () => {
    const s = st(1000, 3);
    expect(update(s, 1, T, true)).toEqual(s);
  });
});

describe('clamping', () => {
  it('reports weakest and strongest, and stays inside the table', () => {
    const lo = weakestRung(T).rating;
    const hi = strongestRung(T).rating;
    expect(update(st(lo), 0, T)).toMatchObject({ rating: lo, clamped: 'weakest' });
    expect(update(st(hi), 1, T)).toMatchObject({ rating: hi, clamped: 'strongest' });
    expect(update(st(lo), 1, T).clamped).toBeNull(); // a win lifts it off the floor: lo + 80
    expect(update(st(1000), 1, T).clamped).toBeNull();
  });
});

describe('initialRating', () => {
  it('level 1 (1,000 nodes) rating without an estimate: 604', () => {
    expect(initialRating(T)).toBe(604);
    expect(initialRating(T, null)).toBe(604);
    expect(initialRating('3p-adj-r4')).toBe(742);
  });
  it('from a skill estimate in nodes: 20,000 nodes -> 1000; between rungs interpolated on log(nodes)', () => {
    expect(initialRating(T, 20000)).toBe(1000);
    expect(initialRating(T, Math.sqrt(5000 * 10000))).toBeCloseTo((838 + 863) / 2, 6);
  });
  it('initialState starts with no games', () => {
    expect(initialState(T)).toMatchObject({ rating: 604, games: 0, clamped: null, seen: [] });
  });
});

describe('applyResult: one result per game id', () => {
  it('applies once, ignores a repeat, uncounted games and guest mode', () => {
    const s0 = st(1000);
    const a = applyResult(s0, { gameId: 'x', counts: true, score: 1 }, T);
    expect(a).toMatchObject({ applied: true, reason: null });
    expect(a.state.rating).toBe(1080);
    const b = applyResult(a.state, { gameId: 'x', counts: true, score: 1 }, T);
    expect(b).toMatchObject({ applied: false, reason: 'duplicate' });
    expect(b.state).toEqual(a.state);
    expect(applyResult(s0, { gameId: 'y', counts: false, score: 1 }, T)).toMatchObject({ applied: false, reason: 'not counted' });
    expect(applyResult(s0, { gameId: 'z', counts: true, score: 1, guest: true }, T)).toMatchObject({ applied: false, reason: 'guest' });
  });
  it('a game id is remembered for the last 50 results only', () => {
    let s = st(1000);
    for (let i = 0; i < 52; i++) s = applyResult(s, { gameId: `g${i}`, counts: true, score: 0.5 }, T).state;
    expect(s.seen).toHaveLength(50);
    expect(s.seen[0]).toBe('g2');
  });
});

describe('persistence under ml.adaptive.v1', () => {
  const fake = (): Storage => {
    const m = new Map<string, string>();
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k), clear: () => m.clear(), key: () => null, length: 0 } as Storage;
  };
  it('one entry per profile and game type, read back by a new store', () => {
    const s = fake();
    const store = browserAdaptiveStore(() => s);
    saveState(store, 'p1', T, st(1111, 7));
    saveState(store, 'p1', '3p-adj-r4', st(900, 2));
    expect(ADAPTIVE_KEY).toBe('ml.adaptive.v1');
    const again = browserAdaptiveStore(() => s);
    expect(loadState(again, 'p1', T).rating).toBe(1111);
    expect(loadState(again, 'p1', '3p-adj-r4').games).toBe(2);
    expect(loadState(again, 'p2', T).games).toBe(0); // another profile starts fresh
  });
  it('damaged data gives an empty object; one damaged entry is dropped', () => {
    for (const t of [null, '', '{', '[]', '{"v":2,"entries":{}}', '{"v":1,"entries":[]}']) expect(parseAdaptive(t)).toEqual({});
    const good = st(1000);
    const text = JSON.stringify({ v: 1, entries: { a: good, b: { rating: 'x' }, c: { ...good, clamped: 'up' } } });
    expect(Object.keys(parseAdaptive(text))).toEqual(['a']);
  });
  it('memory fallback when storage is missing or throws', () => {
    for (const storage of [() => null, () => { throw new Error('blocked'); }]) {
      const store = browserAdaptiveStore(storage);
      saveState(store, 'p', T, st(777, 1));
      expect(loadState(store, 'p', T).rating).toBe(777);
    }
  });
});

// ---- convergence simulation ----------------------------------------------------------------------------------------

/** mulberry32: a small seeded PRNG, written here so that the test is deterministic. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface SimOptions {
  type: string;
  /** True strength of the player at game i, on the scale of the TRUE rung strengths. */
  strength: (i: number) => number;
  games: number;
  seed: number;
  drawRate?: number;
  /** True strength of a rung, given the rating the app's table believes it has. Identity = the table is right. */
  truth?: (tableRating: number) => number;
}

interface SimResult { scores: number[]; ratings: number[]; clamps: number }

/**
 * Plays the REAL controller (update, nearestRung) against a synthetic player.
 * Two players: P(win) = 1 / (1 + 10^((rung - s) / 400)). Three players (one against two copies of the rung, Luce model of
 * docs/elo.md): P(win) = 10^(s/400) / (10^(s/400) + 2 * 10^(rung/400)); no draws.
 */
function simulate(o: SimOptions): SimResult {
  const rnd = prng(o.seed);
  const truth = o.truth ?? ((x: number) => x);
  const three = o.type.startsWith('3p');
  let state = initialState(o.type);
  const scores: number[] = [];
  const ratings: number[] = [];
  let clamps = 0;
  for (let i = 0; i < o.games; i++) {
    const rung = truth(nearestRung(o.type, state.rating).rating);
    const s = o.strength(i);
    const p = three ? 10 ** (s / 400) / (10 ** (s / 400) + 2 * 10 ** (rung / 400)) : 1 / (1 + 10 ** ((rung - s) / 400));
    const draw = !three && o.drawRate !== undefined && rnd() < o.drawRate;
    const win = !draw && rnd() < p;
    const score = draw ? 0.5 : win ? 1 : 0;
    state = update(state, score, o.type);
    if (state.clamped) clamps++;
    scores.push(score);
    ratings.push(state.rating);
  }
  return { scores, ratings, clamps };
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const window = (xs: number[]) => xs.slice(200, 2000);

describe('convergence: the staircase finds the target win rate (seeded, 2000 games)', () => {
  it.each([700, 1000, 1200])('two players, true strength %i: mean score of games 200..2000 within 0.5 +- 0.04', (s) => {
    const r = simulate({ type: T, strength: () => s, games: 2000, seed: 11 + s });
    expect(Math.abs(mean(window(r.scores)) - 0.5)).toBeLessThan(0.04);
  });
  it.each([700, 1000, 1200])('with 10 percent draws, strength %i: mean score still 0.5 +- 0.04', (s) => {
    const r = simulate({ type: T, strength: () => s, games: 2000, seed: 23 + s, drawRate: 0.1 });
    expect(Math.abs(mean(window(r.scores)) - 0.5)).toBeLessThan(0.04);
  });
  it.each([700, 1000, 1200])('with a WRONG rung table (table ratings = 1000 + 0.7 * (true - 1000)), strength %i: still 0.5 +- 0.04', (s) => {
    const r = simulate({ type: T, strength: () => s, games: 2000, seed: 37 + s, truth: (x) => 1000 + (x - 1000) / 0.7 });
    expect(Math.abs(mean(window(r.scores)) - 0.5)).toBeLessThan(0.04);
  });
  it('the rating settles where the player is: end rating within 150 of the true strength (right table)', () => {
    for (const s of [700, 1000]) {
      const r = simulate({ type: T, strength: () => s, games: 2000, seed: 5 + s });
      const late = mean(r.ratings.slice(1500));
      expect(Math.abs(late - s)).toBeLessThan(150);
    }
  });
  it('a player who improves by +300 Elo over 500 games is followed (rating within 100 of the new strength after 700 games)', () => {
    const strength = (i: number) => 700 + 300 * Math.min(1, i / 500);
    const r = simulate({ type: T, strength, games: 700, seed: 99 });
    // average of the last 50 ratings, to look through the one-game noise of K = 48
    expect(Math.abs(mean(r.ratings.slice(650)) - 1000)).toBeLessThan(100);
  });
  it('a player weaker than the weakest rung hits the weakest clamp and the controller reports it', () => {
    const lo = weakestRung(T).rating;
    const r = simulate({ type: T, strength: () => lo - 300, games: 300, seed: 3 });
    expect(r.clamps).toBeGreaterThan(30);
    // the same through the public update(): losing at the floor says 'weakest'
    let s: ControllerState = st(lo + 1);
    for (let i = 0; i < 5; i++) s = update(s, 0, T);
    expect(s).toMatchObject({ rating: lo, clamped: 'weakest' });
  });
  it('a player of strength 300 (above the provisional bottom rung, which is below 0) does NOT hit the clamp', () => {
    const r = simulate({ type: T, strength: () => 300, games: 1000, seed: 4 });
    expect(r.clamps).toBeLessThan(10);
  });
  it('three players, target 1/3: mean score of games 200..2000 within 1/3 +- 0.04 for strength 800 and 1000', () => {
    for (const s of [800, 1000]) {
      const r = simulate({ type: '3p-adj-r4', strength: () => s, games: 2000, seed: 71 + s });
      expect(Math.abs(mean(window(r.scores)) - 1 / 3)).toBeLessThan(0.04);
    }
  });
  it('the real controller functions agree with the simulation loop (hand-checked trajectory)', () => {
    // one hand-checked trajectory through update(): win, loss, win from 1000 with K = 160, 120, 96
    let s = st(1000);
    s = update(s, 1, T); // 1000 + 160 * 0.5 = 1080
    s = update(s, 0, T); // 1080 - 120 * 0.5 = 1020
    s = update(s, 1, T); // 1020 + 96 * 0.5 = 1068
    expect(s.rating).toBe(1068);
    expect(nearestRung(T, s.rating).nodes).toBe(44721); // 1068 is 30 from 1098 and 68 from 1000
  });
});

// Requirement (D5): after a failed write the memory copy stays the truth; a stale stored value must not overwrite it.
describe('lost writes (ml.adaptive.v1)', () => {
  const failing = (stored: string | null, getThrows = false): Storage => ({
    getItem: () => { if (getThrows) throw new Error('blocked'); return stored; },
    setItem: () => { throw new Error('quota'); },
  }) as unknown as Storage;
  const stale = JSON.stringify({ v: 1, entries: { [`p|${T}`]: st(900, 3) } });
  it('setItem throws, getItem works: the next load returns the unsaved state', () => {
    const store = browserAdaptiveStore(() => failing(stale));
    saveState(store, 'p', T, st(1234, 4));
    expect(loadState(store, 'p', T).rating).toBe(1234);
    expect(loadState(store, 'p', T).games).toBe(4);
  });
  it('setItem and getItem throw: the memory copy serves as before', () => {
    const store = browserAdaptiveStore(() => failing(stale, true));
    saveState(store, 'p', T, st(1234, 4));
    expect(loadState(store, 'p', T).rating).toBe(1234);
  });
  it('a later successful save clears the flag: storage is read again', () => {
    const m = new Map<string, string>();
    let broken = true;
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { if (broken) throw new Error('quota'); m.set(k, v); } } as unknown as Storage;
    const store = browserAdaptiveStore(() => s);
    saveState(store, 'p', T, st(1234, 4));
    broken = false;
    saveState(store, 'p', T, st(1300, 5));
    m.set(ADAPTIVE_KEY, JSON.stringify({ v: 1, entries: { [`p|${T}`]: st(1500, 9) } })); // another tab wrote
    expect(loadState(store, 'p', T).rating).toBe(1500);
  });
});
