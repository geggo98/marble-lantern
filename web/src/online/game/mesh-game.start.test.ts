/**
 * The mesh and the start of a game of three people (spec, "The mesh: links, sessions and attempts" and "Invitation with two guests", rule 9; criteria 24, 39 and, for
 * LINKED, 41).
 * Oracle: docs/plans/2026-12-14-online-help-and-three-players.spec.md and the model docs/verification/online-mesh/Start.dfy (the runs of finding F4). Every expected value is
 * derived from the rule it names; none is read from the code under test.
 * Contribution: these tests take the branches of `mesh-game.ts` that start the links (the host's START to both guests, the lead guest's START after the host's, the
 * guest that expects its offers), pass the HELLO of each link, send and receive LINKED, and start or end the game by the rule of the start; the decisions themselves are
 * checked against the model in mesh-start.test.ts.
 */
import { describe, expect, it, vi } from 'vitest';
import { encodeMessage } from './codec';
import { FP, ID, injectSignal, makeMeshRig, messagesOf, signalsToOf, startMeshGame, threeSeats } from './testing/mesh-fakes';
import type { MeshRig, MeshSide } from './testing/mesh-fakes';
import { CLOSED4 } from './testing/rig';
import { settle } from './testing/fakes';
import type { GameMessage } from './types';

const view = (s: MeshSide) => s.games.view().game;
const phase = (s: MeshSide): string | null => view(s)?.phase ?? null;
const linkPhases = (s: MeshSide): string[] => (view(s)?.links ?? []).map((l) => l.phase);

describe('who connects to whom (criterion 24)', () => {
  it('after the host\'s START the lead guest probes, sends START to the co-guest and calls connect; the other guest expects the offer and never connects', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r); // A host on seat 0, B on seat 1 (the lead guest), C on seat 2
    // the host starts both of its links
    expect(r.a.online.connects.map((c) => c.to).sort()).toEqual(['B', 'C']);
    expect([signalsToOf(r.a, 'B', 'start'), signalsToOf(r.a, 'C', 'start')].map((x) => x.length)).toEqual([1, 1]);
    // the lead guest B starts the guest link, once the host's START came
    expect(r.b.online.connects.map((c) => c.to)).toEqual(['C']);
    expect(r.b.online.probes.map((p) => p.to)).toEqual(['C']);
    expect(signalsToOf(r.b, 'C', 'start')).toHaveLength(1);
    expect(signalsToOf(r.b, 'A', 'start')).toEqual([]);
    // the other guest C never connects: it expects the offers of the host and of the lead guest
    expect(r.c.online.connects).toEqual([]);
    expect(r.c.online.probes).toEqual([]);
    expect(r.c.online.expects.map((e) => e.from).sort()).toEqual(['A', 'B']);
    expect(r.b.online.expects.map((e) => e.from)).toEqual(['A']);
    // the three sessions: two on each side, which leaves one place of the three that P4 allows
    expect([r.a, r.b, r.c].map((s) => s.online.liveSessions)).toEqual([2, 2, 2]);
    expect([r.a, r.b, r.c].map((s) => s.online.refused.length)).toEqual([0, 0, 0]);
  });

  it('the lead guest is the guest on the lower seat, whichever contact it is', async () => {
    const r = await makeMeshRig();
    // C takes seat 1 (the lower guest seat) and B seat 2
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.C, ID.B, 0), start: [] })).toBe('sent');
    await settle();
    await r.b.games.answer(ID.A, true);
    await r.c.games.answer(ID.A, true);
    await r.clock.advance(2_500);
    expect(r.c.online.connects.map((c) => c.to)).toEqual(['B']);
    expect(r.b.online.connects).toEqual([]);
  });

  it('with the host on seat 2 the guests sit on seats 0 and 1: the lead guest is the one on seat 0', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r, { hostSeat: 2 });
    expect(r.b.online.connects.map((c) => c.to)).toEqual(['C']); // B on seat 0
    expect(r.c.online.connects).toEqual([]);
    expect([r.a, r.b, r.c].map(phase)).toEqual(['playing', 'playing', 'playing']);
  });

  it('the lead guest does not start its link before the host\'s START has come', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r, { accept: false });
    r.b.online.reachable = false; // the host cannot probe B, so no START reaches it
    await r.b.games.answer(ID.A, true);
    await r.c.games.answer(ID.A, true);
    await r.clock.advance(5_000);
    expect(signalsToOf(r.a, 'B', 'start')).toEqual([]);
    expect(r.b.online.connects).toEqual([]);
    expect(r.b.online.probes).toEqual([]);
    expect(signalsToOf(r.b, 'C', 'start')).toEqual([]);
    // when the host reaches B (its automatic attempt, 20,000 ms after the first), B honours the START and then starts the guest link
    r.b.online.reachable = true;
    await r.clock.advance(20_000);
    expect(r.b.online.connects.map((c) => c.to)).toEqual(['C']);
  });

  it('a START from the co-guest who is not the lead guest is ignored; so is a START at the host, and one from a contact that plays no game', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    const before = [r.a, r.b, r.c].map((s) => s.online.expects.length);
    await r.clock.advance(5_000);
    const sid = new Uint8Array(16).fill(0x77);
    injectSignal(r.b, 'C', { type: 'start', gameId, sessionId: sid }); // C does not start the guest link
    injectSignal(r.a, 'B', { type: 'start', gameId, sessionId: sid }); // the host starts all links of its own
    injectSignal(r.b, 'D', { type: 'start', gameId, sessionId: sid }); // D is no co-player
    await settle();
    expect([r.a, r.b, r.c].map((s) => s.online.expects.length)).toEqual(before);
    expect([r.a, r.b, r.c].map(phase)).toEqual(['playing', 'playing', 'playing']);
  });

  it('a START of the lead guest at the other guest is honoured: a new session ID asks for a new session (rule 9 of P5)', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    await r.clock.advance(5_000);
    const n = r.c.online.expects.length;
    injectSignal(r.c, 'B', { type: 'start', gameId, sessionId: new Uint8Array(16).fill(0x78) });
    await settle();
    expect(r.c.online.expects).toHaveLength(n + 1);
    expect(r.c.online.expects.at(-1)!.from).toBe('B');
  });
});

describe('the start by the LINKED rule (rule 9, criterion 39)', () => {
  it('every side passes both HELLOs, sends LINKED once on each link, and starts only after a LINKED from each co-player', async () => {
    const r = await makeMeshRig();
    for (const s of [r.a, r.b, r.c]) vi.spyOn(s.controller, 'newGame');
    await startMeshGame(r);
    for (const s of [r.a, r.b, r.c]) {
      expect(messagesOf(s).filter((m) => m.type === 'linked')).toHaveLength(2); // one on each link
      expect(s.controller.newGame).toHaveBeenCalledTimes(1);
      expect(s.store.puts).toHaveLength(1); // rule 9: the side stores the game when it starts, once; criterion 32
    }
    expect([r.a, r.b, r.c].map(phase)).toEqual(['playing', 'playing', 'playing']);
    expect([r.a, r.b, r.c].map((s) => linkPhases(s))).toEqual([['playing', 'playing'], ['playing', 'playing'], ['playing', 'playing']]);
    // the controller holds the game: one human seat and two remote seats, at the right place
    expect([r.a, r.b, r.c].map((s) => [...s.controller.state.seats])).toEqual([
      ['human', 'remote', 'remote'], ['remote', 'human', 'remote'], ['remote', 'remote', 'human'],
    ]);
  });

  it('a continued game starts from exactly the moves of its CHALLENGE, on all three sides', async () => {
    const r = await makeMeshRig();
    const first = await r.a.engine.legalMoves([], { jump: 'adjacent', players: 3, rows: 4, camps: 'closed' } as never);
    const start = [first[0]!];
    await startMeshGame(r, { start });
    expect([r.a, r.b, r.c].map((s) => [...s.controller.state.history])).toEqual([start, start, start]);
    expect([r.a, r.b, r.c].map((s) => view(s)!.startPly)).toEqual([1, 1, 1]);
    expect([r.a, r.b, r.c].map((s) => view(s)!.kind)).toEqual(['continued', 'continued', 'continued']);
  });

  it('the guest link never opens, every CANCEL is lost: no side starts, and 300,000 ms after its ACCEPT each guest ends not-started (start-failed); the host has sent LINKED and has no deadline', async () => {
    const r = await makeMeshRig();
    r.net.blocked.add('BC');
    for (const s of [r.a, r.b, r.c]) {
      s.online.dropTypes.add(0x13); // CANCEL
      vi.spyOn(s.controller, 'newGame');
    }
    await startMeshGame(r);
    await r.clock.advance(60_000);
    // the host has both HELLOs and has sent LINKED on both links, but no LINKED came back: nobody has started
    expect([r.a, r.b, r.c].map(phase)).toEqual(['starting', 'starting', 'starting']);
    for (const s of [r.a, r.b, r.c]) expect(s.controller.newGame).not.toHaveBeenCalled();
    expect(messagesOf(r.a).filter((m) => m.type === 'linked')).toHaveLength(2);
    expect(messagesOf(r.b).filter((m) => m.type === 'linked')).toHaveLength(0); // one HELLO only
    // the guests' ACCEPTs left at 0; the deadline is 300,000 ms later
    await r.clock.advance(300_000 - 60_000 - 2_500 - 1);
    expect([r.b, r.c].map(phase)).toEqual(['starting', 'starting']);
    await r.clock.advance(1);
    expect(view(r.b)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'start-failed' });
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'start-failed' });
    expect(signalsToOf(r.b, 'A', 'cancel')).toMatchObject([{ reason: 'start-failed' }]);
    expect(signalsToOf(r.b, 'C', 'cancel')).toMatchObject([{ reason: 'start-failed' }]);
    // the host has sent LINKED on a link: it waits, without a deadline, and "End game" stays
    await r.clock.advance(600_000);
    expect(phase(r.a)).toBe('starting');
    for (const s of [r.a, r.b, r.c]) {
      expect(s.controller.newGame).not.toHaveBeenCalled();
      expect(s.store.puts).toHaveLength(0);
    }
  });

  it('with the CANCELs delivered, the guest whose window ends first ends start-failed, and the others, still starting, end by rule 8 as opponent-cancelled', async () => {
    const r = await makeMeshRig();
    r.net.blocked.add('BC');
    await startMeshGame(r);
    await r.clock.advance(300_000);
    expect(view(r.b)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'start-failed' });
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'opponent-cancelled' });
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'opponent-cancelled' });
  });

  it('the deadline is 300,000 ms after the guest\'s ACCEPT, and not 299,999', async () => {
    const r = await makeMeshRig();
    r.net.blocked.add('BC');
    await startMeshGame(r, { accept: false });
    await r.b.games.answer(ID.A, true);
    await r.c.games.answer(ID.A, true);
    await r.clock.advance(299_999);
    expect(phase(r.b)).toBe('starting');
    await r.clock.advance(1);
    expect(view(r.b)).toMatchObject({ phase: 'over', detail: 'start-failed' });
  });

  it('the run of finding F4: one guest sends LINKED to the co-guest only and the co-guest starts; that guest does not cancel at 300,000 ms, and its CANCEL by hand ends the started game', async () => {
    const r = await makeMeshRig();
    r.a.online.autoOpen = false;
    r.b.online.autoOpen = false;
    for (const s of [r.a, r.b, r.c]) vi.spyOn(s.controller, 'newGame');
    await startMeshGame(r, { accept: false });
    await r.b.games.answer(ID.A, true);
    await r.c.games.answer(ID.A, true);
    await r.clock.advance(100);
    const link = (from: string, to: string) => r.net.links.find((l) => l.from === from && l.to === to)!;
    // C's HELLO of the session with A passes, then that session drops before C's other HELLO passes: C will send LINKED to B only
    link('A', 'C').open();
    await settle();
    link('A', 'C').drop();
    await settle();
    link('A', 'B').open();
    await settle();
    link('B', 'C').open();
    await settle();
    // B has a LINKED from A (sent on the open session when A's second HELLO passed) and one from C: it starts
    expect(view(r.b)!.phase).not.toBe('starting');
    expect(r.b.controller.newGame).toHaveBeenCalledTimes(1);
    expect(phase(r.a)).toBe('starting');
    expect(phase(r.c)).toBe('starting');
    expect(r.a.controller.newGame).not.toHaveBeenCalled();
    expect(r.c.controller.newGame).not.toHaveBeenCalled();
    // C has sent LINKED on one link: no deadline, at 300,000 ms or later
    await r.clock.advance(300_000);
    expect(phase(r.c)).toBe('starting');
    expect(signalsToOf(r.c, 'A', 'cancel')).toEqual([]);
    expect(signalsToOf(r.c, 'B', 'cancel')).toEqual([]);
    // when its player ends the game, its CANCEL ends B's started game and A's
    await r.c.games.leave();
    await settle();
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'cancelled' });
    expect(view(r.b)).toMatchObject({ phase: 'over', reason: 'opponent-left', by: 2 });
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'opponent-cancelled' });
    // B started, so it stored the game (running, then over); A and C never started and stored nothing (rule 9)
    expect(r.b.store.puts.map((p) => [p.status, p.end?.reason ?? null])).toEqual([['running', null], ['over', 'opponent-left']]);
    for (const s of [r.a, r.c]) expect(s.store.puts).toHaveLength(0);
  });

  it('a side that has not started takes the CANCEL of a co-player as the end (rule 8); one that has started takes it as a LEAVE of that co-player (rule 9)', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    // a started game: CANCEL of the co-player on seat 2 ends it as `opponent-left` by that seat
    injectSignal(r.a, 'C', { type: 'cancel', gameId, reason: 'withdrawn' });
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'opponent-left', by: 2 });
    // the END that A relays to the other co-player carries the seat of the one that left (spec, "Ending a three-player game")
    const end = signalsToOf(r.a, 'B', 'end');
    expect(end).toMatchObject([{ kind: 'left', by: 2 }]);
    expect(signalsToOf(r.a, 'C', 'end')).toEqual([]);
  });
});

describe('HELLO and LINKED on a link', () => {
  const sendOn = async (r: MeshRig, from: 'A' | 'B' | 'C', to: 'A' | 'B' | 'C', m: GameMessage): Promise<void> => {
    const l = r.net.links.find((x) => (x.from === from && x.to === to) || (x.from === to && x.to === from))!;
    const end = l.from === from ? l.initiator : l.responder;
    await end.send(encodeMessage(m));
    await settle();
  };

  it('a HELLO whose seat is not the seat of the link ends the game: REJECT mismatch and END desync to both', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    // C claims seat 1 on its link to A: the link of A to C binds seat 2
    await sendOn(r, 'C', 'A', { type: 'hello', gameId, players: 3, seat: 1, hostSeat: 0, aiSeat: 0xff, variant: CLOSED4, help: 0 });
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'mismatch' });
    expect(signalsToOf(r.a, 'B', 'end')).toMatchObject([{ kind: 'desync' }]);
    expect(signalsToOf(r.a, 'C', 'end')).toMatchObject([{ kind: 'desync' }]);
  });

  it('a HELLO of two players, of another host seat, of an AI seat or of another game is a mismatch', async () => {
    const cases: Partial<Extract<GameMessage, { type: 'hello' }>>[] = [{ players: 2 }, { hostSeat: 1 }, { aiSeat: 2 }, { variant: { ...CLOSED4, rows: 5 } }, { variant: { ...CLOSED4, jump: 'long' } }, { variant: { ...CLOSED4, camps: 'open' } }];
    for (const c of cases) {
      const r = await makeMeshRig();
      const { gameId } = await startMeshGame(r);
      await sendOn(r, 'C', 'A', { type: 'hello', gameId, players: 3, seat: 2, hostSeat: 0, aiSeat: 0xff, variant: CLOSED4, help: 0, ...c } as GameMessage);
      expect(view(r.a), JSON.stringify(c)).toMatchObject({ phase: 'over', reason: 'desync' });
    }
    const r = await makeMeshRig();
    await startMeshGame(r);
    await sendOn(r, 'C', 'A', { type: 'hello', gameId: new Uint8Array(16).fill(1), players: 3, seat: 2, hostSeat: 0, aiSeat: 0xff, variant: CLOSED4, help: 0 });
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'mismatch' });
  });

  it('the peer\'s level of each link shows next to its seat, from the HELLO', async () => {
    const r = await makeMeshRig();
    await r.b.games.setHelpLevel('targets');
    await startMeshGame(r);
    expect(view(r.a)!.seats.map((s) => [s.seat, s.who, s.help])).toEqual([[0, 'local', 'none'], [1, 'contact', 'targets'], [2, 'contact', 'none']]);
    expect(view(r.c)!.seats.map((s) => s.help)).toEqual(['none', 'targets', 'none']);
  });

  it('a level that changes goes to both links as one HELP each', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(1_000);
    await r.a.games.setHelpLevel('ai');
    await settle();
    expect(view(r.b)!.seats[0]!.help).toBe('ai');
    expect(view(r.c)!.seats[0]!.help).toBe('ai');
    expect(messagesOf(r.a, 'B').filter((m) => m.type === 'help')).toEqual([{ type: 'help', help: 2 }]);
    expect(messagesOf(r.a, 'C').filter((m) => m.type === 'help')).toEqual([{ type: 'help', help: 2 }]);
  });

  it('a second LINKED on one session changes nothing; more than 10 within 5,000 ms end the game', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await sendOn(r, 'B', 'A', { type: 'linked' });
    expect(phase(r.a)).toBe('playing');
    for (let i = 0; i < 9; i++) await sendOn(r, 'B', 'A', { type: 'linked' });
    expect(phase(r.a)).toBe('playing'); // 10 copies are accepted
    await sendOn(r, 'B', 'A', { type: 'linked' });
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });

  it('a MOVE of a seat that is not on turn is refused: REJECT `not your turn` (spec, "Moves and ACKs with two peers"; since step 3b the table decides, not the start)', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await sendOn(r, 'B', 'A', { type: 'move', ply: 0, move: 1, help: 0 }); // ply 0 is A's own seat
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'not-your-turn' });
  });

  it('a LINKED comes again on a later session: both sides send it after the peer\'s HELLO of that session', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    r.net.links.find((l) => l.from === 'A' && l.to === 'B')!.drop();
    await r.clock.advance(25_000); // the host's attempt (every 20,000 ms)
    expect(view(r.a)!.phase).toBe('playing');
    expect(messagesOf(r.a, 'B').filter((m) => m.type === 'linked')).toHaveLength(2);
    expect(messagesOf(r.b, 'A').filter((m) => m.type === 'linked')).toHaveLength(2);
  });
});

describe('resign and leave of a game of three', () => {
  it('leave before the start sends CANCEL withdrawn to both co-players; after the start LEAVE on both sessions and END left to both', async () => {
    const r = await makeMeshRig();
    r.net.blocked.add('BC');
    await startMeshGame(r);
    await r.b.games.leave();
    await settle();
    expect(view(r.b)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'cancelled' });
    expect(signalsToOf(r.b, 'A', 'cancel')).toMatchObject([{ reason: 'withdrawn' }]);
    expect(signalsToOf(r.b, 'C', 'cancel')).toMatchObject([{ reason: 'withdrawn' }]);
    const q = await makeMeshRig();
    await startMeshGame(q);
    await q.b.games.leave();
    await settle();
    expect(view(q.b)).toMatchObject({ phase: 'over', reason: 'left', by: 1 });
    expect(messagesOf(q.b, 'A').filter((m) => m.type === 'leave')).toHaveLength(1);
    expect(messagesOf(q.b, 'C').filter((m) => m.type === 'leave')).toHaveLength(1);
    expect(signalsToOf(q.b, 'A', 'end')).toMatchObject([{ kind: 'left', by: 1 }]);
    expect(signalsToOf(q.b, 'C', 'end')).toMatchObject([{ kind: 'left', by: 1 }]);
    // A and C end as `opponent-left` with the seat of B
    expect(view(q.a)).toMatchObject({ phase: 'over', reason: 'opponent-left', by: 1 });
    expect(view(q.c)).toMatchObject({ phase: 'over', reason: 'opponent-left', by: 1 });
    // the END that a co-player relays says the same once
    expect(signalsToOf(q.a, 'C', 'end')).toMatchObject([{ kind: 'left', by: 1 }]);
  });

  it('resign: RESIGN on both sessions and END resigned to both; the others end as opponent-resigned with the seat', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.c.games.resign();
    await settle();
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'resigned', by: 2 });
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'opponent-resigned', by: 2 });
    expect(view(r.b)).toMatchObject({ phase: 'over', reason: 'opponent-resigned', by: 2 });
    expect(r.a.controller.state.outcome).toMatchObject({ kind: 'resigned' });
  });

  it('a RESIGN with a ply outside L - 2 to L + 2 is a protocol violation; at the edges it is accepted', async () => {
    for (const [ply, ok] of [[2, true], [0, true], [3, false], [65535, false]] as const) {
      const r = await makeMeshRig();
      await startMeshGame(r);
      const l = r.net.links.find((x) => x.from === 'A' && x.to === 'B')!;
      await l.responder.send(encodeMessage({ type: 'resign', ply }));
      await settle();
      expect(view(r.a), `ply ${ply}`).toMatchObject(ok ? { phase: 'over', reason: 'opponent-resigned' } : { phase: 'over', reason: 'desync' });
    }
  });
});
