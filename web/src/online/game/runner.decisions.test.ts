/**
 * The owner decisions of 2026-12-10 in the runner (spec docs/plans/2026-12-10-online-game.spec.md, criteria 10, 41 to 44 and the
 * decisions R4 to R8): continued challenges with the start position, the replay of a hostile start position before the prompt, glare
 * for every pair of kinds, moves during an ICE restart, the quota rules, the label and the retention calls.
 * Oracle: the spec's rules 3, 5, 9 and 13 of "Rules of the invitation", the table "Session protocol" step 2, "Retention of saved games" and the
 * criteria text. The 30 moves are the first 30 plies of a legal game of the test helper `wonGame2` (ply 30 is even, so seat 0 moves next).
 * Each fake is written from the spec it stands for (`testing/fakes.ts`).
 * Contribution: the continued-game branches of `challenge`, `#onChallenge` and `#onHello`; the `quota` branches of `#persist`; `#sweep`.
 */
import { describe, expect, it } from 'vitest';
import { encodeMoves } from '../../app/game-url';
import { wonGame2 } from '../../engines/testing/won-game';
import { FakeClock, MemoryStore, hexOf, pairOnline, settle } from './testing/fakes';
import { sweepSavedGames } from './index';
import { parseMessage } from './codec';
import { encodeLevels } from './levels';
import { CLOSED4, FP_A, FP_B, firstLegal, inject, makeController, makeRig, makeSide, phaseOf, sentOfType, sentSignals, startGame, challengeSig, twoSeats } from './testing/rig';
import type { GameView, StoredLevel } from './types';

const MOVES30 = wonGame2().history.slice(0, 30);
const game = (s: { games: { view(): { game: GameView | null } } }): GameView | null => s.games.view().game;
const gid = (n: number): Uint8Array => Uint8Array.from({ length: 16 }, () => n);

describe('a continued challenge (criterion 42, owner decisions R4 and R5)', () => {
  it('goes out with kind continued and n = 30, the guest lists it with these moves, and after "Accept" both controllers hold exactly them', async () => {
    const r = await makeRig();
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 1), start: MOVES30 })).toBe('sent');
    await settle();
    expect(r.a.checkPosition).toHaveBeenCalledWith({ jump: 'adjacent', players: 2 }, MOVES30);
    expect(sentOfType(r.a, 'challenge')).toMatchObject([{ start: MOVES30 }]);
    expect(r.b.games.view().incoming).toMatchObject([{ kind: 'continued', start: MOVES30, hostSeat: 1 }]);
    expect(game(r.a)).toMatchObject({ phase: 'challenging', kind: 'continued', startPly: 30 });
    await r.b.games.answer(r.b.peer, true);
    await r.clock.advance(2_500);
    for (const s of [r.a, r.b]) {
      expect(s.controller.state.history).toEqual(MOVES30);
      expect(game(s)).toMatchObject({ phase: 'playing', kind: 'continued', startPly: 30 });
    }
    expect(r.a.controller.state.sideToMove).toBe(0); // ply 30 is even: seat 0 moves
    // host seat 1: A plays seat 1, so A waits and B moves first
    expect(game(r.a)).toMatchObject({ turn: 0 }); // the seat on turn: B's seat 0
    expect(game(r.b)).toMatchObject({ turn: 'local' });
  });

  it('is stored with kind continued, the start ply, every move and the contact\'s name as the label of its seat', async () => {
    const r = await makeRig();
    await startGame(r, 0, CLOSED4, MOVES30);
    const rec = [...r.a.store.games.values()][0]!;
    expect(rec).toMatchObject({ kind: 'continued', startPly: 30, moves: encodeMoves(MOVES30), status: 'running', seats: [{ kind: 'local' }, { kind: 'contact', contactId: r.a.peer, label: `Contact ${r.a.peer}` }], contactIds: [r.a.peer], role: 'host' });
    expect(Object.keys(rec).sort()).toEqual(['contactIds', 'createdAt', 'end', 'help', 'hostSeat', 'id', 'kind', 'moves', 'pendingHelp', 'players', 'role', 'seats', 'startPly', 'status', 'updatedAt', 'variant']);
    // the start position has no levels: every move of it is 3 "not recorded" (spec, "The level of a move"); 30 moves: 8 bytes of 2-bit levels, all 0xFF but the last 2 levels
    expect(rec.help).toBe(encodeLevels(new Array<StoredLevel>(30).fill(3)));
    const guest = [...r.b.store.games.values()][0]!;
    expect(guest).toMatchObject({ kind: 'continued', startPly: 30, moves: encodeMoves(MOVES30), role: 'guest' });
  });

  it('both SYNCs of the first session carry the start position: a side that has not loaded it yet still sends its whole history (session protocol, step 1)', async () => {
    const r = await makeRig();
    await startGame(r, 0, CLOSED4, MOVES30);
    const link = r.a.online.links[0]!;
    for (const end of [link.initiator, link.responder]) {
      const syncs = end.sent.map((b) => parseMessage(b, 200, 30)).filter((m) => m?.type === 'sync');
      expect(syncs).toMatchObject([{ moves: MOVES30, levels: new Array(30).fill(3) }]);
    }
  });

  it('a challenge from ply 0 goes out as a new game: n = 0 and no replay', async () => {
    const r = await makeRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: [] });
    await settle();
    expect(sentOfType(r.a, 'challenge')).toMatchObject([{ start: [] }]);
    expect(r.a.checkPosition).not.toHaveBeenCalled();
    expect(r.b.checkPosition).not.toHaveBeenCalled();
    expect(r.b.games.view().incoming).toMatchObject([{ kind: 'new', start: [] }]);
  });

  it('the host sends only a playable position: illegal and finished give `unsupported` and nothing leaves; the length is bounded by moveLimit - 1', async () => {
    const r = await makeRig();
    for (const answer of ['illegal', 'finished'] as const) {
      r.a.checkPosition.mockResolvedValueOnce(answer);
      expect(await r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: MOVES30 })).toBe('unsupported');
    }
    expect(r.a.online.sent).toHaveLength(0);
    expect(game(r.a)).toBeNull();
    const walk = (n: number): number[] => Array.from({ length: n }, (_, i) => i);
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: walk(200) })).toBe('unsupported'); // moveLimit
    expect(r.a.online.sent).toHaveLength(0);
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: walk(199) })).toBe('sent'); // moveLimit - 1
  });
});

describe('a hostile start position (criterion 43, rule 13)', () => {
  const challenge = (n: number, start = MOVES30) => challengeSig(gid(n), CLOSED4, 0, start);

  it.each(['illegal', 'finished'] as const)('a position that the check answers %s gets one DECLINE unsupported and no prompt', async (answer) => {
    const r = await makeRig();
    r.b.checkPosition.mockResolvedValue(answer);
    inject(r.b, { ...challenge(1), start: [...MOVES30] });
    await settle();
    expect(sentOfType(r.b, 'decline')).toMatchObject([{ reason: 'unsupported' }]);
    expect(r.b.games.view().incoming).toEqual([]);
  });

  it('20 continued CHALLENGEs of one contact within 10,000 ms cause exactly one check; the rate stamp comes before the replay', async () => {
    const r = await makeRig();
    for (let i = 0; i < 20; i++) inject(r.b, { ...challenge(10 + i), start: [...MOVES30] });
    await settle();
    expect(r.b.checkPosition).toHaveBeenCalledTimes(1);
    expect(r.b.games.view().incoming).toHaveLength(1);
    await r.clock.advance(10_000);
    inject(r.b, { ...challenge(99), start: [...MOVES30] });
    await settle();
    expect(r.b.checkPosition).toHaveBeenCalledTimes(2);
  });

  it('the prompt is listed only after the check answered: while it waits, nothing is listed', async () => {
    const r = await makeRig();
    let release!: (v: 'playable') => void;
    r.b.checkPosition.mockImplementation(() => new Promise((res) => { release = res; }));
    inject(r.b, { ...challenge(1), start: [...MOVES30] });
    await settle();
    expect(r.b.games.view().incoming).toEqual([]);
    release('playable');
    await settle();
    expect(r.b.games.view().incoming).toHaveLength(1);
  });

  it('checks that take exactly 120,000 ms leave nothing of the window: the prompt is never listed (the boundary of the remaining time)', async () => {
    const r = await makeRig();
    r.b.ensureVariant.mockImplementation(() => new Promise((resolve) => r.clock.setTimer(120_000, () => resolve(true))));
    const seen: number[] = [];
    r.b.games.subscribe((v) => seen.push(v.incoming.length));
    inject(r.b, { ...challenge(1), start: [] });
    await r.clock.advance(120_000);
    await r.clock.advance(1);
    expect(seen.filter((n) => n > 0)).toEqual([]);
    expect(r.b.games.view().incoming).toEqual([]);
  });

  it('a new game needs no check', async () => {
    const r = await makeRig();
    inject(r.b, { ...challenge(1), start: [] });
    await settle();
    expect(r.b.checkPosition).not.toHaveBeenCalled();
    expect(r.b.games.view().incoming).toHaveLength(1);
  });
});

describe('glare for every pair of kinds (criterion 10, rule 9)', () => {
  it.each([
    ['new', 'new', [], []],
    ['new', 'continued', [], MOVES30],
    ['continued', 'new', MOVES30, []],
    ['continued', 'continued', MOVES30, MOVES30.slice(0, 20)],
  ] as const)('%s against %s: the smaller fingerprint keeps its challenge, the other ends as `crossed`, sees the kept one with its kind and start, and no game starts without its answer', async (_ka, _kb, startA, startB) => {
    const r = await makeRig(); // the fingerprint of A is smaller
    const [ra, rb] = await Promise.all([
      r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: startA }),
      r.b.games.challenge({ variant: CLOSED4, seats: twoSeats(r.b.peer, 1), start: startB }),
    ]);
    expect([ra, rb]).toEqual(['sent', 'sent']);
    await r.clock.advance(3_000);
    expect(sentOfType(r.b, 'cancel')).toMatchObject([{ reason: 'withdrawn' }]);
    expect(sentOfType(r.a, 'cancel')).toHaveLength(0);
    expect(game(r.b)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'crossed' });
    expect(game(r.a)).toMatchObject({ phase: 'challenging' });
    expect(r.b.games.view().incoming).toMatchObject([{ kind: startA.length === 0 ? 'new' : 'continued', start: [...startA], hostSeat: 0 }]);
    expect(r.b.controller.state.history).toEqual([]); // nothing started by itself
    await r.b.games.answer(r.b.peer, true);
    await r.clock.advance(2_500);
    expect(game(r.a)).toMatchObject({ phase: 'playing', role: 'host', startPly: startA.length });
    expect(game(r.b)).toMatchObject({ phase: 'playing', role: 'guest', startPly: startA.length });
    expect(r.b.controller.state.history).toEqual([...startA]);
  });
});

describe('glare when the peer\'s challenge will not be listed (spec rule 9 and criterion 10: the own challenge is withdrawn only when the kept one is listed)', () => {
  it('the contact\'s prompt stamp is still taken: the yielding side keeps its own challenge and sends no CANCEL', async () => {
    const r = await makeRig(); // the fingerprint of A is smaller
    await r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: [] });
    await settle();
    expect(r.b.games.view().incoming).toHaveLength(1); // B took its prompt stamp for A at t0
    r.a.games.cancelChallenge();
    await r.clock.advance(3_000);
    const before = sentOfType(r.b, 'cancel').length;
    await Promise.all([
      r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: [] }),
      r.b.games.challenge({ variant: CLOSED4, seats: twoSeats(r.b.peer, 1), start: [] }),
    ]);
    await r.clock.advance(1_000);
    expect(sentOfType(r.b, 'cancel')).toHaveLength(before);
    expect(game(r.b)).toMatchObject({ phase: 'challenging' });
  });

  it('the kept challenge carries a start position that the yielding side cannot play: it keeps its own challenge and declines with `unsupported`', async () => {
    const r = await makeRig();
    r.b.checkPosition.mockResolvedValue('illegal');
    await Promise.all([
      r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: MOVES30 }),
      r.b.games.challenge({ variant: CLOSED4, seats: twoSeats(r.b.peer, 1), start: [] }),
    ]);
    await r.clock.advance(1_000);
    expect(sentOfType(r.b, 'cancel')).toHaveLength(0);
    expect(sentOfType(r.b, 'decline')).toMatchObject([{ reason: 'unsupported' }]);
    expect(game(r.b)).not.toMatchObject({ detail: 'crossed' });
  });
});

describe('retention by time without an online game (ADR 0007 D16, layer 2: finished games stay 90 days; D8 keeps the player offline)', () => {
  it('sweepSavedGames deletes an expired saved game with no online instance, and swallows a failing store', async () => {
    const clock = new FakeClock();
    const store = new MemoryStore(FP_A, []);
    const NINETY_DAYS = 7_776_000_000;
    const rec = (n: number, endAt: number) => ({ id: `g${n}`, contactId: null, label: 'Ada', role: 'host', hostSeat: 0, variant: CLOSED4, kind: 'new', startPly: 0, moves: '', status: 'over', end: { reason: 'left', at: endAt }, createdAt: endAt - 1, updatedAt: endAt }) as never;
    const now = clock.now();
    store.games.set('old', rec(1, now - NINETY_DAYS)); // ended 7,776,000,000 ms ago
    store.games.set('young', rec(2, now - NINETY_DAYS + 1)); // ended 7,775,999,999 ms ago
    expect(await sweepSavedGames(store, { clock })).toBe(1);
    expect([...store.games.keys()]).toEqual(['young']);
    store.sweepGames = async () => {
      throw new Error('consent required');
    };
    expect(await sweepSavedGames(store, { clock })).toBe(0);
  });

  it('the sweep of the start is awaited: createOnlineGames resolves only after it, so the first list shows no expired record', async () => {
    const clock = new FakeClock();
    const { a } = pairOnline(clock);
    const store = new MemoryStore(FP_A, [{ id: a.peerId, fp: FP_B }]);
    let finished = false;
    store.sweepGames = async () => {
      await new Promise<void>((res) => clock.setTimer(50, res));
      finished = true;
      return 0;
    };
    const ce = await makeController();
    let resolved = false;
    const made = makeSide('A', a, store, clock, 1, ce).then((s) => {
      resolved = true;
      return s;
    });
    await settle();
    expect(resolved).toBe(false);
    await clock.advance(50);
    await made;
    expect(finished).toBe(true);
  });
});

describe('moves during an ICE restart (criterion 44, owner decision R7)', () => {
  it('playLocal resolves while the session is interrupted: the MOVE goes out on that session, the view says interrupted, and the next session\'s SYNC repairs a lost MOVE', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const link = r.a.online.links.at(-1)!;
    link.initiator.set({ kind: 'interrupted' });
    link.responder.set({ kind: 'interrupted' });
    await settle();
    expect(game(r.a)).toMatchObject({ phase: 'playing', interrupted: true });
    const move = firstLegal(r.a);
    link.responder.state_ = { kind: 'handshake' }; // the path is down: the peer does not get the record before the session ends
    await expect(r.a.games.playLocal(move)).resolves.toBeUndefined();
    const sent = link.initiator.sent.map((b) => parseMessage(b, 200)).filter((m) => m?.type === 'move');
    expect(sent).toMatchObject([{ type: 'move', ply: 0, move }]);
    expect(r.a.controller.state.history).toEqual([move]);
    expect(r.b.controller.state.history).toEqual([]);
    link.drop(); // the restart fails: `lost`
    await r.clock.advance(20_000);
    expect(r.a.online.links.length).toBeGreaterThan(1); // a new session
    expect(r.b.controller.state.history).toEqual([move]); // the SYNC of the new session carried it
    expect(phaseOf(r.a)).toBe('playing');
    expect(phaseOf(r.b)).toBe('playing');
  });
});

describe('the store of the games (criterion 41, retention)', () => {
  it('a quota on a move ends the game as local-error with LEAVE and END', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    r.a.store.quotaPuts = 1;
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    expect(game(r.a)).toMatchObject({ phase: 'over', reason: 'local-error' });
    expect(sentOfType(r.a, 'end')).toMatchObject([{ kind: 'left' }]);
    expect(game(r.b)).toMatchObject({ phase: 'over', reason: 'opponent-left' });
  });

  it('a quota on the write that ends a game leaves it over with its reason, unsaved, and the next instance lists no suspended game', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    expect(game(r.a)).toMatchObject({ phase: 'playing' });
    r.a.store.quotaPuts = 1;
    await r.a.games.resign();
    await r.clock.advance(5);
    expect(game(r.a)).toMatchObject({ phase: 'over', reason: 'resigned', saved: false });
    expect(r.a.store.games.size).toBe(0);
    expect((await r.a.store.listGames()).filter((g) => g.status === 'running')).toEqual([]);
  });

  it('a game that ends and is stored is saved: true', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.resign();
    await r.clock.advance(5);
    expect(game(r.a)).toMatchObject({ phase: 'over', saved: true });
  });

  it('the sweep runs when the instance starts and after the write that ends a game; deleteAllGames leaves a running game', async () => {
    const r = await makeRig();
    expect(r.a.store.sweeps.length).toBe(1);
    await startGame(r, 0);
    expect(r.a.store.sweeps.length).toBe(1);
    await r.a.games.resign();
    await r.clock.advance(5);
    expect(r.a.store.sweeps.length).toBe(2);
    expect(r.b.store.sweeps.length).toBe(2);
    await r.a.games.deleteAllGames();
    expect(r.a.store.games.size).toBe(0);
  });

  it('no record of a game holds a session ID or a channel ID (rule: what a record never holds)', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    const text = JSON.stringify([...r.a.store.games.values(), ...r.b.store.games.values()]);
    for (const id of [...r.a.ids.channelIds, ...r.a.ids.sessionIds, ...r.b.ids.channelIds]) {
      expect(text).not.toContain(Buffer.from(id).toString('base64url'));
      expect(text).not.toContain(hexOf(id));
    }
    expect(sentSignals(r.a).length).toBeGreaterThan(0);
  });
});
