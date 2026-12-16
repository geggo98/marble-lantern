/**
 * Races between the operations that load a game (review finding, game protocol, important): `answer`, `#answerMesh`, `challenge`, `#challengeMesh` and `resume` check that no game is
 * loaded, then await (the engine of the variant, the store, the probe) and load their own game without checking again.
 *
 * Oracle: docs/plans/2026-12-10-online-game.spec.md, "Invitation", rule 2, line 233: "One loaded game. An outgoing challenge is the loaded game in phase `challenging`, so its tab holds
 * no second game. A side is busy while its loaded game is in `starting`, `syncing`, `playing` or `waiting-for-opponent`. While the side is busy or its loaded game is in `challenging`,
 * `challenge()` returns `busy` and sends nothing. If a CHALLENGE arrives while the side is busy, then it answers DECLINE `busy`." and rule 7 (line 238): "If it has an outgoing challenge of
 * its own, [the guest] first sends CANCEL `withdrawn` for that one." The expected values follow from "no second game": of two operations that race for the one slot, one loads its game
 * and the other answers `busy` (DECLINE `busy`, `challenge()` returns `busy`, `resume()` rejects) and sends nothing else; the held need is released once per game.
 * The fakes delay each await: a latch parks every call of the engine check, of the probe or of the contact list until the test lets it pass, in an order that the test chooses.
 * Contribution: the re-checks after the last await of `answer`, `#answerMesh`, `challenge`, `#challengeMesh` and `resume` (the true arms of their `busy` and `outgoing` conditions).
 */
import { describe, expect, it, vi } from 'vitest';
import { settle } from './testing/fakes';
import { CLOSED4, firstLegal, makeRig, makeSide, startGame } from './testing/rig';
import { FP, ID, injectSignal, makeMeshRig, restartSide, signalsToOf, startMeshGame, threeSeats } from './testing/mesh-fakes';
import type { MeshRig, MeshSide } from './testing/mesh-fakes';
import type { AppSignal } from './types';

const G1 = Uint8Array.from({ length: 16 }, (_, i) => 0x41 + i);
const G2 = Uint8Array.from({ length: 16 }, (_, i) => 0x61 + i);
const two = (gameId: Uint8Array): AppSignal => ({ type: 'challenge', gameId, variant: CLOSED4, players: 2, hostSeat: 0, yourSeat: 1, third: { kind: 'none' }, start: [] });
const three = (gameId: Uint8Array): AppSignal => ({ type: 'challenge', gameId, variant: CLOSED4, players: 3, hostSeat: 0, yourSeat: 1, third: { kind: 'person', fingerprint: FP.D }, start: [] });

/** Parks every call until the test releases it; `release(i)` lets the i-th of the calls that are parked now pass. */
function latch() {
  const waiting: (() => void)[] = [];
  return {
    pass: (): Promise<void> => new Promise<void>((resolve) => void waiting.push(resolve)),
    get pending(): number { return waiting.length; },
    release(i: number): void { waiting.splice(i, 1)[0]!(); },
  };
}
type Latch = ReturnType<typeof latch>;

/** How the two parked calls pass: both in one tick (the first or the second one first), or one after the other with the first one running to its end before the second one passes. */
const MODES = [['together, first call first', [0, 0], false], ['together, second call first', [1, 0], false], ['one after the other, first call first', [0, 0], true], ['one after the other, second call first', [1, 0], true]] as const;
async function letPass(l: Latch, order: readonly number[], spaced: boolean): Promise<void> {
  expect(l.pending).toBe(2);
  for (const i of order) {
    l.release(i);
    if (spaced) await settle();
  }
  await settle();
}

type Point = 'engine' | 'probe' | 'contacts';
/** Parks the calls of one await of a side: `engine` is `ensureVariant`, `probe` the probe of P4, `contacts` the contact list (the label of the record). */
function park(s: MeshSide, point: Point): Latch {
  const l = latch();
  if (point === 'engine') s.ensureVariant.mockImplementation(async () => { await l.pass(); return true; });
  if (point === 'probe') {
    const orig = s.online.probe.bind(s.online);
    s.online.probe = async (c) => { await l.pass(); return orig(c); };
  }
  if (point === 'contacts') {
    const orig = s.store.contacts.bind(s.store);
    s.store.contacts = async () => { await l.pass(); return orig(); };
  }
  return l;
}

/** The sides that only send a CHALLENGE in the test are played by hand: their instances stop, so that they do not answer the ACCEPT of the side under test. */
const phantoms = (r: MeshRig, ...names: ('A' | 'B' | 'C')[]): void => {
  for (const n of names) r[n.toLowerCase() as 'a' | 'b' | 'c'].games.shutdown();
};

const accepts = (s: MeshSide, to: 'A' | 'B' | 'C') => signalsToOf(s, to, 'accept');
const declines = (s: MeshSide, to: 'A' | 'B' | 'C') => signalsToOf(s, to, 'decline');

describe('answer() against answer(): two prompts, two clicks (the player double-clicks "Accept")', () => {
  for (const point of ['engine', 'contacts'] as const) {
    it.each(MODES)(`${point} parked, %s: one game loads, the other contact gets DECLINE busy and no ACCEPT, one need is held`, async (_name, order, spaced) => {
      const r = await makeMeshRig();
      phantoms(r, 'A', 'C');
      injectSignal(r.b, 'A', two(G1));
      injectSignal(r.b, 'C', two(G2));
      await settle();
      expect(r.b.games.view().incoming).toHaveLength(2);
      const l = park(r.b, point);
      const first = r.b.games.answer(r.b.id('A'), true);
      const second = r.b.games.answer(r.b.id('C'), true);
      await settle();
      await letPass(l, order, spaced);
      await Promise.all([first, second]);
      const winner = accepts(r.b, 'A').length === 1 ? 'A' : 'C';
      const loser = winner === 'A' ? 'C' : 'A';
      expect(accepts(r.b, winner)).toHaveLength(1);
      expect(accepts(r.b, loser)).toEqual([]);
      expect(declines(r.b, loser)).toEqual([{ type: 'decline', gameId: loser === 'A' ? G1 : G2, reason: 'busy' }]);
      expect(declines(r.b, winner)).toEqual([]);
      expect(r.b.games.view().game).toMatchObject({ phase: 'starting' });
      expect(r.b.online.needHeld).toBe(1);
    });
  }
});

describe('answer() of a game of two against answer() of a game of three people', () => {
  it.each(MODES)('contacts parked, %s: one game loads, the other contact gets DECLINE busy, and a game that loaded is not set aside', async (_name, order, spaced) => {
    const r = await makeMeshRig();
    phantoms(r, 'A', 'C');
    injectSignal(r.b, 'A', two(G1));
    injectSignal(r.b, 'C', three(G2));
    await settle();
    expect(r.b.games.view().incoming).toHaveLength(2);
    const l = park(r.b, 'contacts');
    const first = r.b.games.answer(r.b.id('A'), true);
    const second = r.b.games.answer(r.b.id('C'), true);
    await settle();
    await letPass(l, order, spaced);
    await Promise.all([first, second]);
    const winner = accepts(r.b, 'A').length === 1 ? 'A' : 'C';
    const loser = winner === 'A' ? 'C' : 'A';
    expect(accepts(r.b, winner)).toHaveLength(1);
    expect(accepts(r.b, loser)).toEqual([]);
    expect(declines(r.b, loser)).toEqual([{ type: 'decline', gameId: loser === 'A' ? G1 : G2, reason: 'busy' }]);
    expect(r.b.games.view().game).toMatchObject({ phase: 'starting', players: winner === 'A' ? 2 : 3 });
    if (winner === 'A') expect(r.b.online.needHeld).toBe(1);
  });
});

describe('challenge() against challenge() (the player sends two offers)', () => {
  for (const point of ['engine', 'probe', 'contacts'] as const) {
    it.each(MODES)(`${point} parked, %s: one returns sent and the other busy; one CHALLENGE goes out and one need is held`, async (_name, order, spaced) => {
      const r = await makeMeshRig();
      const l = park(r.a, point);
      const first = r.a.games.challenge({ variant: CLOSED4, seats: [{ kind: 'me' }, { kind: 'contact', contactId: ID.B }], start: [] });
      const second = r.a.games.challenge({ variant: CLOSED4, seats: [{ kind: 'me' }, { kind: 'contact', contactId: ID.C }], start: [] });
      await settle();
      await letPass(l, order, spaced);
      expect((await Promise.all([first, second])).sort()).toEqual(['busy', 'sent']);
      expect(r.a.online.sent.filter((x) => x.type === 0x10)).toHaveLength(1);
      expect(r.a.games.view().game).toMatchObject({ phase: 'challenging' });
      expect(r.a.online.needHeld).toBe(1);
    });
  }

  it.each(MODES)('two games of three people, engine parked, %s: one returns sent and the other busy; each guest gets one CHALLENGE', async (_name, order, spaced) => {
    const r = await makeMeshRig();
    const l = park(r.a, 'engine');
    const first = r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] });
    const second = r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 1), start: [] });
    await settle();
    await letPass(l, order, spaced);
    expect((await Promise.all([first, second])).sort()).toEqual(['busy', 'sent']);
    expect([signalsToOf(r.a, 'B', 'challenge').length, signalsToOf(r.a, 'C', 'challenge').length]).toEqual([1, 1]);
    expect(r.a.games.view().game).toMatchObject({ phase: 'challenging', players: 3 });
  });
});

describe('challenge() against answer(): an offer and a click on "Accept" at the same time', () => {
  it.each(MODES)('contacts parked, %s: the loaded game is the one that finished first; no game is lost and no need leaks', async (_name, order, spaced) => {
    const r = await makeMeshRig();
    phantoms(r, 'C');
    injectSignal(r.a, 'C', two(G2));
    await settle();
    expect(r.a.games.view().incoming).toHaveLength(1);
    const l = park(r.a, 'contacts');
    const offer = r.a.games.challenge({ variant: CLOSED4, seats: [{ kind: 'me' }, { kind: 'contact', contactId: ID.B }], start: [] });
    const accept = r.a.games.answer(r.a.id('C'), true);
    await settle();
    await letPass(l, order, spaced);
    const [offered] = await Promise.all([offer, accept]);
    // the answer withdraws an offer of its own (rule 7); an offer that comes after the answer is busy (rule 2). Either way one game is loaded, it is the guest's game, and one need is held.
    expect(accepts(r.a, 'C')).toHaveLength(1);
    expect(r.a.games.view().game).toMatchObject({ phase: 'starting' });
    expect(r.a.online.needHeld).toBe(1);
    if (offered === 'busy') expect(signalsToOf(r.a, 'B', 'challenge')).toEqual([]);
    else expect(signalsToOf(r.a, 'B', 'cancel')).toMatchObject([{ reason: 'withdrawn' }]);
  });
});

describe('resume() against resume() (a double click on "Resume")', () => {
  it.each(MODES)('engine parked, %s: one game loads, the other call rejects with "another game is loaded"; the controller loads once and one need is held', async (_name, order, spaced) => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(10);
    r.a.games.shutdown();
    r.a.online.links.at(-1)!.drop();
    const fresh = await makeSide('A', r.a.online, r.a.store, r.clock, 9);
    const key = [...fresh.store.games.keys()][0]!;
    const load = vi.spyOn(fresh.controller, 'loadGame');
    const l = latch();
    fresh.ensureVariant.mockImplementation(async () => { await l.pass(); return true; });
    const first = fresh.games.resume(key).then(() => 'resumed', (e: Error) => e.message);
    const second = fresh.games.resume(key).then(() => 'resumed', (e: Error) => e.message);
    await settle();
    await letPass(l, order, spaced);
    expect((await Promise.all([first, second])).sort()).toEqual(['another game is loaded', 'resumed']);
    expect(load).toHaveBeenCalledTimes(1);
    expect(fresh.online.needHeld).toBe(1);
  });
});

describe('resume() of a game of three people against resume() (a double click on "Resume")', () => {
  it.each(MODES)('engine parked, %s: one game loads, the other call rejects with "another game is loaded"', async (_name, order, spaced) => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const fresh = await restartSide(r, 'B');
    const key = [...fresh.store.games.keys()][0]!;
    const l = latch();
    fresh.ensureVariant.mockImplementation(async () => { await l.pass(); return true; });
    const first = fresh.games.resume(key).then(() => 'resumed', (e: Error) => e.message);
    const second = fresh.games.resume(key).then(() => 'resumed', (e: Error) => e.message);
    await settle();
    await letPass(l, order, spaced);
    expect((await Promise.all([first, second])).sort()).toEqual(['another game is loaded', 'resumed']);
    expect(fresh.games.view().game).toMatchObject({ players: 3 });
  });
});

describe('an offer that is out against answer() of another contact (rule 7: the answer withdraws the offer of its own)', () => {
  it('a game of three people that is out gets CANCEL withdrawn to both guests, and the accepted game of two starts', async () => {
    const r = await makeMeshRig();
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] })).toBe('sent');
    await settle();
    injectSignal(r.a, 'D', two(G2)); // a fourth contact of A, who is no guest of the offer, challenges A
    await settle();
    expect(r.a.games.view().incoming).toHaveLength(1);
    await r.a.games.answer(ID.D, true).catch(() => undefined); // the ACCEPT to the fourth contact has no node in the rig; the withdrawal and the loaded game are what counts
    await settle();
    expect(signalsToOf(r.a, 'B', 'cancel')).toMatchObject([{ reason: 'withdrawn' }]);
    expect(signalsToOf(r.a, 'C', 'cancel')).toMatchObject([{ reason: 'withdrawn' }]);
    expect(r.a.games.view().game).toMatchObject({ phase: 'starting', players: 2 });
  });
});
