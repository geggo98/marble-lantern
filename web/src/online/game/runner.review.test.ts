/**
 * Regression tests for the findings of the review of the runner (P5): the cutoff of the automatic attempts, the order of the
 * records of a session, what SYNC and END carry, the end of a game whose stored history is refused, a controller that no longer
 * holds the online game, and an engine that fails while a game is set up.
 *
 * Expected values come from docs/plans/2026-12-10-online-game.spec.md (the sections and rows named at each test), never from
 * the code under test.
 */
import { describe, expect, it, vi } from 'vitest';
import { decodeMoves, encodeMoves } from '../../app/game-url';
import { makeMove } from '../../engines/engine';
import { parseMessage } from './codec';
import { FakeSession, settle } from './testing/fakes';
import { firstLegal, peerHello, makeRig, makeSide, sentOfType, startGame, startScripted, twoSeats } from './testing/rig';
import type { GameView } from './types';

const gv = (s: { games: { view(): { game: GameView | null } } }): GameView | null => s.games.view().game;
const typesOf = (session: FakeSession): (string | undefined)[] => session.sent.map((b) => parseMessage(b, 250)?.type);

describe('automatic attempts end at 600,000 ms although a session never opens or never syncs (spec "Sessions and reconnect", item "Attempts")', () => {
  // Spec, "Attempts": "it starts automatic attempts at most once in 15,000 ms ... In `waiting-for-opponent`, an automatic attempt
  // starts only before 600,000 ms of that phase have passed; from 600,000 ms on, the view shows `auto: false`."
  // Failure modes row: "The peer's tab reloads, closes or is discarded: this side waits, with attempts for 10 minutes".
  async function attempts(r: Awaited<ReturnType<typeof makeRig>>, peerGoes: () => Promise<void> | void): Promise<{ times: number[]; connects: number }> {
    const base = r.a.online.probes.length;
    const baseConnects = r.a.online.connects.length;
    const t0 = r.clock.now();
    await peerGoes();
    r.a.online.links.at(-1)!.drop();
    await r.clock.advance(1_200_000);
    return { times: r.a.online.probes.slice(base).map((t) => t - t0), connects: r.a.online.connects.length - baseConnects };
  }

  it('the peer reloaded and did not resume: its signalling is online, every session fails; no attempt at or after 600,000 ms, none sooner than 15,000 ms apart', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(10);
    const { times, connects } = await attempts(r, async () => {
      r.b.games.shutdown();
      await makeSide('B', r.b.online, r.b.store, r.clock, 9); // the new instance of the peer lists the game as suspended and expects no offer
    });
    expect(times[0]).toBeLessThanOrEqual(2_000); // the first attempt comes at once, after the 2,000 ms between two attempts at the latest
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(15_000);
    expect(times.at(-1)!).toBeLessThan(600_000);
    expect(times.length).toBeLessThanOrEqual(40); // 0, 15,000 ... 585,000
    expect(connects).toBeLessThanOrEqual(40);
    expect(gv(r.a)).toMatchObject({ phase: 'waiting-for-opponent', auto: false });
  });

  it('sessions open and the peer never answers: the same bound', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const { times } = await attempts(r, () => {
      r.b.games.shutdown();
      r.b.online.expectAll = true; // the peer accepts every offer and then says nothing
    });
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(15_000);
    expect(times.at(-1)!).toBeLessThan(600_000);
    expect(gv(r.a)).toMatchObject({ phase: 'waiting-for-opponent', auto: false });
  });
});

describe('the own SYNC follows the own HELLO on the wire (spec "Session protocol", step 1; phase table)', () => {
  // Spec, "Session protocol", step 1: the side "sends HELLO, then SYNC with its whole history". Phase table: an ACK after HELLO and
  // before the peer's SYNC is a REJECT `protocol`. P4 orders records by call order, `send` resolves after sealing.
  it('a HELLO whose send() resolves late does not let an ACK overtake the SYNC; both sides play', async () => {
    const r = await makeRig();
    let release!: () => void;
    r.a.online.sendGate = new Promise<void>((res) => (release = res));
    await startGame(r, 0);
    await r.clock.advance(1_000);
    release();
    await r.clock.advance(1_000);
    const first = typesOf(r.a.online.links[0]!.initiator);
    expect(first.slice(0, 2)).toEqual(['hello', 'sync']);
    expect(first.indexOf('ack')).toBeGreaterThan(first.indexOf('sync'));
    expect(gv(r.a)).toMatchObject({ phase: 'playing' });
    expect(gv(r.b)).toMatchObject({ phase: 'playing' });
  });

  it('resign() while the HELLO is not yet sealed puts RESIGN after HELLO and SYNC; the peer ends as opponent-resigned', async () => {
    const r = await makeRig();
    let release!: () => void;
    r.a.online.sendGate = new Promise<void>((res) => (release = res));
    await startGame(r, 0);
    expect(gv(r.a)).toMatchObject({ phase: 'syncing' });
    const resigned = r.a.games.resign();
    release();
    await resigned;
    await r.clock.advance(100);
    const sent = typesOf(r.a.online.links[0]!.initiator);
    expect(sent.slice(0, 2)).toEqual(['hello', 'sync']);
    expect(sent.at(-1)).toBe('resign');
    expect(gv(r.b)).toMatchObject({ phase: 'over', reason: 'opponent-resigned' });
  });
});

describe('SYNC carries only moves that the store holds (spec "Moves: validation and answers", Rationale; "Merge of histories")', () => {
  // Rationale: "Storing before sending keeps every sent local move in the stored history, which the merge after a reload relies on."
  it('a move made while waiting, with the store write still open when a session opens: SYNC leaves after the write; both sides agree', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    r.a.online.peerReachable = false;
    r.a.online.links.at(-1)!.drop();
    await settle();
    let release!: () => void;
    r.a.store.gate = new Promise<void>((res) => (release = res));
    const move = firstLegal(r.a);
    const played = r.a.games.playLocal(move);
    await settle();
    const storedWhenSent: number[] = [];
    const syncLengths: number[] = [];
    const orig = FakeSession.prototype.send;
    const spy = vi.spyOn(FakeSession.prototype, 'send').mockImplementation(async function (this: FakeSession, body: Uint8Array) {
      const m = parseMessage(body, 250);
      if (this.role === 'initiator' && m?.type === 'sync') {
        syncLengths.push(m.moves.length);
        const rec = [...r.a.store.games.values()][0]!;
        storedWhenSent.push(decodeMoves(rec.moves, 250).length);
      }
      return orig.call(this, body);
    });
    try {
      r.a.online.peerReachable = true;
      await r.clock.advance(15_100); // the next automatic attempt; its session opens while the write waits
      release();
      await played;
      await r.clock.advance(1_000);
    } finally {
      spy.mockRestore();
    }
    expect(syncLengths.length).toBeGreaterThan(0);
    syncLengths.forEach((n, i) => expect(n).toBeLessThanOrEqual(storedWhenSent[i]!));
    expect(r.b.controller.state.history).toEqual([move]);
    expect(gv(r.a)).toMatchObject({ phase: 'playing' });
    expect(gv(r.b)).toMatchObject({ phase: 'playing' });
  });
});

describe('a stored history that the engine refuses ends the game as local-error (spec "Storage", item "Validation on load"; "Ending a game" row "this side\'s engine or store fails")', () => {
  async function suspended(): Promise<{ r: Awaited<ReturnType<typeof makeRig>>; fresh: Awaited<ReturnType<typeof makeSide>>; key: string }> {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(10);
    r.a.games.shutdown();
    r.a.online.links.at(-1)!.drop();
    const fresh = await makeSide('A', r.a.online, r.a.store, r.clock, 9);
    return { r, fresh, key: [...fresh.store.games.keys()][0]! };
  }

  it('the record becomes over/local-error with its own moves, END left carries them, and the controller keeps its game', async () => {
    const { r, fresh, key } = await suspended();
    const stored = encodeMoves([makeMove(0, 1), makeMove(1, 0)]); // decodes, but no engine accepts it: a move from a cell that holds no piece
    fresh.store.games.get(key)!.moves = stored;
    const before = fresh.controller.state;
    await fresh.games.resume(key);
    await r.clock.advance(100);
    expect(gv(fresh)).toMatchObject({ phase: 'over', reason: 'local-error' });
    expect(fresh.store.games.get(key)).toMatchObject({ status: 'over', end: { reason: 'local-error' }, moves: stored });
    const ends = sentOfType(fresh, 'end') as { kind: string; moves: number[] }[];
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ kind: 'left', moves: decodeMoves(stored, 250) });
    expect(fresh.controller.state.outcome).toBeNull();
    expect(fresh.controller.state.history).toEqual(before.history);
    expect(fresh.online.needHeld).toBe(0);
  });

  it('a new challenge on the same instance then starts a game', async () => {
    const { r, fresh, key } = await suspended();
    fresh.store.games.get(key)!.moves = encodeMoves([makeMove(0, 1), makeMove(1, 0)]);
    await fresh.games.resume(key);
    await r.clock.advance(100);
    await r.b.games.leave();
    await r.clock.advance(11_000);
    expect(fresh.games.view().suspended).toEqual([]);
    expect(await fresh.games.challenge({ variant: { jump: 'adjacent', rows: 4, camps: 'closed' }, seats: twoSeats(fresh.peer, 0), start: [] })).toBe('sent');
    await settle();
    await r.b.games.answer(r.b.peer, true);
    await r.clock.advance(2_500);
    expect(gv(fresh)).toMatchObject({ phase: 'playing' });
  });

  it('an engine that fails to list the legal moves after a legal history was loaded ends the game as local-error too', async () => {
    const { r, fresh, key } = await suspended();
    const orig = fresh.engine.legalMoves.bind(fresh.engine);
    let calls = 0;
    const spy = vi.spyOn(fresh.engine, 'legalMoves').mockImplementation((...args) => (calls++ === 0 ? orig(...args) : Promise.reject(new Error('worker crashed'))));
    try {
      await fresh.games.resume(key);
      await r.clock.advance(100);
    } finally {
      spy.mockRestore();
    }
    expect(gv(fresh)).toMatchObject({ phase: 'over', reason: 'local-error' });
    expect(fresh.store.games.get(key)).toMatchObject({ status: 'over', end: { reason: 'local-error' } });
    expect(sentOfType(fresh, 'end')).toMatchObject([{ kind: 'left' }]);
  });
});

describe('the runner never touches a controller that holds another game (spec "Interplay", rule 4; "Constraints")', () => {
  async function replaced() {
    const s = await startScripted(0);
    const c = s.a.controller;
    // the app shell replaces the controller's game by an offline game and plays one move
    await c.newGame({ seats: ['human', 'engine'], variant: c.state.variant });
    await c.play(firstLegal(s.a));
    await settle();
    return { s, c };
  }

  it('leave() ends neither the offline game nor does it store or send its moves as the online game', async () => {
    const { s, c } = await replaced();
    const offline = [...c.state.history];
    await s.a.games.leave();
    await settle();
    expect(c.state.outcome).toBeNull();
    expect(c.state.history).toEqual(offline);
    const rec = [...s.a.store.games.values()][0]!;
    expect(rec.moves).toBe(''); // the online game had no move
    expect(sentOfType(s.a, 'end').every((e) => (e as { moves: number[] }).moves.length === 0)).toBe(true);
  });

  it('the online game is stopped and listed as suspended; a MOVE of the peer changes nothing on the offline game', async () => {
    const { s, c } = await replaced();
    expect(gv(s.a)).toBeNull();
    expect(s.a.games.view().suspended).toHaveLength(1);
    const offline = [...c.state.history];
    await s.send({ type: 'move', ply: 0, move: 0, help: 0 }).catch(() => undefined);
    await settle();
    expect(c.state.outcome).toBeNull();
    expect(c.state.history).toEqual(offline);
    expect(s.a.online.needHeld).toBe(0);
  });
});

describe('an engine that fails while HELLO sets the game up is a local fault, not the peer\'s (spec "Moves: validation and answers", row "an engine error"; "Failure modes")', () => {
  it('the game ends as local-error with LEAVE, and the peer\'s legal first MOVE is not answered with REJECT', async () => {
    const s = await startScripted(1, false); // A hosts seat 1: the remote seat 0 moves first
    const legal = await s.a.engine.legalMoves([], s.a.controller.state.variant);
    const spy = vi.spyOn(s.a.engine, 'legalMoves').mockRejectedValueOnce(new Error('worker crashed'));
    try {
      await s.send(peerHello(s.gameId, 1, { jump: 'adjacent', rows: 4, camps: 'closed' }));
    } finally {
      spy.mockRestore();
    }
    await s.send({ type: 'sync', moves: [], levels: [] }).catch(() => undefined);
    await s.send({ type: 'ack', n: 0 }).catch(() => undefined);
    await s.send({ type: 'move', ply: 0, move: legal[0]!, help: 0 }).catch(() => undefined);
    await s.clock.advance(100);
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'local-error' });
    const types = s.received().map((m) => m.type);
    expect(types).toContain('leave');
    expect(types).not.toContain('reject');
    expect(sentOfType(s.a, 'end')).toMatchObject([{ kind: 'left' }]);
  });
});
