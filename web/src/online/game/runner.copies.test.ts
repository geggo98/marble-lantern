/**
 * Retries without double processing, "Rebuild connection", the retry bounds, the confirmed ply and the restart after a desync, in the runner.
 * Oracle: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Retries without double processing" (the copy table), "Moves and ACKs with two peers"
 * (the MOVE table), "Rebuild connection", "Rate limits for retries", "Confirmed ply and common position", "Restarting a desynced game" and the criteria 40 to 47 of
 * "Done looks like"; the tables of docs/verification/online-mesh/Node.dfy (`FixedRules(TwoPlayers)`). The scripted peer and the fakes are written from the specs.
 * Contribution: `#onMove` (copy and conflict rows), `#onAck`, `#onSync` (copy), `#onHello` (copy), `#copyFlood`, `#onChallenge`, `#onAccept`, `#onStart`,
 * `#onRetry`, `#onEnd` (after a desync), `rebuild`, `#attempt` and `#kickAuto` (budget), `#commonPlyOf`, `restartOffer`.
 */
import { describe, expect, it } from 'vitest';
import { encodeMoves } from '../../app/game-url';
import { makeMove } from '../../engines/engine';
import { settle } from './testing/fakes';
import { CLOSED4, challengeSig, firstLegal, inject, makeRig, peerHello, sentOfType, startGame, startScripted } from './testing/rig';
import type { Scripted, Side } from './testing/rig';
import type { GameMessage, GameView, RejectCode } from './types';

const gv = (s: { games: { view(): { game: GameView | null } } }): GameView | null => s.games.view().game;
const lastLink = (s: Side) => s.online.links.at(-1)!;
const rejects = (s: Scripted): RejectCode[] => s.received().flatMap((m) => (m.type === 'reject' ? [m.code] : []));
const acks = (s: Scripted): number[] => s.received().flatMap((m) => (m.type === 'ack' ? [m.n] : []));

/** `n` plies of a game with the scripted peer: A moves (and the peer acknowledges) or the peer moves, by the seat on turn. The last ACK is left out with `lastAck: false`. */
async function playPlies(s: Scripted, n: number, lastAck = true): Promise<void> {
  for (let i = 0; i < n; i++) {
    const len = s.a.controller.state.history.length;
    if (s.a.controller.isHumanTurn()) {
      await s.a.games.playLocal(firstLegal(s.a));
      await settle();
      if (i < n - 1 || lastAck) await s.send({ type: 'ack', n: len + 1 });
    } else {
      await s.send({ type: 'move', ply: len, move: s.a.controller.state.legal[0]!, help: 0 });
    }
  }
}

describe('copies of MOVE (criterion 40; R13)', () => {
  /** A hosts seat 1 and has the peer's first move at ply 0. */
  async function afterPeerMove(): Promise<{ s: Scripted; move: number; others: number[] }> {
    const s = await startScripted(1);
    const legal = [...s.a.controller.state.legal];
    await s.send({ type: 'move', ply: 0, move: legal[0]!, help: 0 });
    return { s, move: legal[0]!, others: legal.slice(1) };
  }

  it('a MOVE of ply L - 1 with the stored move and level gets ACK with L, also a third copy; history, store and phase stay unchanged', async () => {
    const { s, move } = await afterPeerMove();
    expect(acks(s)).toEqual([0, 1]);
    const puts = s.a.store.puts.length;
    for (let i = 0; i < 3; i++) await s.send({ type: 'move', ply: 0, move, help: 0 });
    expect(acks(s)).toEqual([0, 1, 1, 1, 1]);
    expect(s.a.controller.state.history).toEqual([move]);
    expect(s.a.store.puts.length).toBe(puts);
    expect(gv(s.a)).toMatchObject({ phase: 'playing', levels: [0] });
    expect(rejects(s)).toEqual([]);
  });

  it('a copy of an older ply of the peer (not only L - 1) gets its ACK: ply + 1', async () => {
    const { s, move } = await afterPeerMove();
    await s.a.games.playLocal(firstLegal(s.a)); // ply 1
    await settle();
    await s.send({ type: 'ack', n: 2 });
    await s.send({ type: 'move', ply: 2, move: s.a.controller.state.legal[0]!, help: 0 }); // ply 2: the peer again
    expect(s.a.controller.state.history).toHaveLength(3);
    await s.send({ type: 'move', ply: 0, move, help: 0 });
    expect(acks(s).at(-1)).toBe(1);
    expect(s.a.controller.state.history).toHaveLength(3);
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
  });

  it('the same ply with another move: REJECT conflict, desync', async () => {
    const { s, others } = await afterPeerMove();
    await s.send({ type: 'move', ply: 0, move: others[0]!, help: 0 });
    expect(rejects(s)).toEqual(['conflict']);
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'conflict', cause: 'conflict' });
    expect(s.a.controller.state.history).toHaveLength(1);
  });

  it('the same ply with the same move and another level: REJECT conflict, desync', async () => {
    const { s, move } = await afterPeerMove();
    await s.send({ type: 'move', ply: 0, move, help: 1 });
    expect(rejects(s)).toEqual(['conflict']);
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'conflict' });
  });

  it('a MOVE of the ply of A\'s own seat below L is no copy: REJECT wrong ply', async () => {
    const s = await startScripted(0);
    const m = firstLegal(s.a);
    await s.a.games.playLocal(m);
    await settle();
    await s.send({ type: 'ack', n: 1 });
    await s.send({ type: 'move', ply: 0, move: m, help: 0 }); // the peer sends A's own move back as a MOVE
    expect(rejects(s)).toEqual(['wrong-ply']);
  });
});

describe('copies of ACK, SYNC and HELLO (criterion 41)', () => {
  it('an ACK with an n already accepted changes nothing: A keeps playing, the move stays confirmed, also a third copy', async () => {
    const s = await startScripted(0);
    await s.a.games.playLocal(firstLegal(s.a));
    await settle();
    await s.send({ type: 'ack', n: 1 });
    expect(gv(s.a)).toMatchObject({ phase: 'playing', unconfirmed: false });
    for (let i = 0; i < 3; i++) await s.send({ type: 'ack', n: 1 });
    await s.send({ type: 'ack', n: 0 }); // the n of the SYNC's ACK
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    expect(s.a.controller.state.history).toHaveLength(1);
    expect(rejects(s)).toEqual([]);
  });

  it('an ACK with a higher n while the ACK queue is empty ends the game with desync, protocol', async () => {
    const s = await startScripted(0);
    await s.a.games.playLocal(firstLegal(s.a));
    await settle();
    await s.send({ type: 'ack', n: 1 });
    await s.send({ type: 'ack', n: 2 });
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
    expect(rejects(s)).toEqual(['protocol']);
  });

  it('an ACK that confirms the oldest local move still works after copies of earlier ACKs', async () => {
    const s = await startScripted(0);
    await s.send({ type: 'ack', n: 0 }); // a copy of the SYNC's ACK while no move waits
    await s.a.games.playLocal(firstLegal(s.a));
    await settle();
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    await s.send({ type: 'ack', n: 1 });
    expect(gv(s.a)).toMatchObject({ unconfirmed: false });
    await s.clock.advance(20_000);
    expect(gv(s.a)).toMatchObject({ unconfirmed: false }); // the queue is empty: no timer is left
  });

  it('an equal second SYNC gets the first ACK\'s n and changes nothing, although the history has grown', async () => {
    const s = await startScripted(1);
    await s.send({ type: 'move', ply: 0, move: s.a.controller.state.legal[0]!, help: 0 });
    await s.send({ type: 'sync', moves: [], levels: [] }); // the SYNC of the session again; A's own SYNC and ACK carried 0
    expect(acks(s)).toEqual([0, 1, 0]);
    expect(s.a.controller.state.history).toHaveLength(1);
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
  });

  it('a copy of HELLO and of SYNC after the SYNC does not move the session back: the ACK of the SYNC still settles it', async () => {
    const s = await startScripted(0, false);
    await s.send(peerHello(s.gameId, 0));
    await s.send({ type: 'sync', moves: [], levels: [] });
    await s.send(peerHello(s.gameId, 0));
    await s.send({ type: 'sync', moves: [], levels: [] });
    await s.send({ type: 'ack', n: 0 });
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    expect(rejects(s)).toEqual([]);
  });

  it('a second SYNC that is a prefix of the history but not the first one: no change, no answer', async () => {
    const s = await startScripted(1, false);
    await s.send(peerHello(s.gameId, 1));
    const first = s.a.controller.state.legal[0]!;
    await s.send({ type: 'sync', moves: [first], levels: [0] });
    expect(acks(s)).toEqual([1]);
    await s.send({ type: 'sync', moves: [], levels: [] });
    expect(acks(s)).toEqual([1]);
    expect(gv(s.a)).toMatchObject({ phase: 'syncing', levels: [0] });
  });

  it('a second SYNC that differs at a stored ply: REJECT conflict', async () => {
    const s = await startScripted(1, false);
    await s.send(peerHello(s.gameId, 1));
    const legal = [...s.a.controller.state.legal];
    await s.send({ type: 'sync', moves: [legal[0]!], levels: [0] });
    await s.send({ type: 'sync', moves: [legal[1]!], levels: [0] });
    expect(rejects(s)).toEqual(['conflict']);
  });

  it('a second SYNC that is a prefix of the history raises the confirmed ply by its common prefix (source 3)', async () => {
    // A hosts seat 0 and holds [m0], unacknowledged; the peer's first SYNC held nothing, a second one holds m0: the peer has it
    const s = await startScripted(0);
    await s.a.games.playLocal(firstLegal(s.a));
    await settle();
    await s.send({ type: 'sync', moves: [s.a.controller.state.history[0]!], levels: [0] });
    await s.send({ type: 'reject', ply: 1, code: 'protocol' });
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', commonPly: 1 });
  });

  it('the ACK of a SYNC raises the confirmed ply (source 2): the peer lacked the move, its ACK says that it has it', async () => {
    // A hosts seat 0 and holds [m0]; the new session\'s SYNC of the peer is empty, A\'s SYNC carries m0, and the peer acknowledges with n = 1
    const s = await startScripted(0);
    await s.a.games.playLocal(firstLegal(s.a));
    await settle();
    s.link.initiator.set({ kind: 'closed', reason: 'lost' });
    await s.nextLink();
    await s.send(peerHello(s.gameId, 0));
    await s.send({ type: 'sync', moves: [], levels: [] });
    await s.send({ type: 'ack', n: 1 });
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    await s.send({ type: 'reject', ply: 1, code: 'protocol' });
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', commonPly: 1 });
  });

  it('the ACK of the SYNC sets the highest accepted n: a copy of it, once the history is not empty, is a copy and no violation', async () => {
    const s = await startScripted(1, false);
    await s.send(peerHello(s.gameId, 1));
    await s.send({ type: 'sync', moves: [s.a.controller.state.legal[0]!], levels: [0] });
    await s.send({ type: 'ack', n: 1 });
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    await s.send({ type: 'ack', n: 1 });
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    expect(rejects(s)).toEqual([]);
  });

  it('an equal second HELLO changes nothing', async () => {
    const s = await startScripted(0);
    await s.send(peerHello(s.gameId, 0));
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    expect(rejects(s)).toEqual([]);
  });
});

describe('copies of the game-ending messages and of the app signals (criterion 42)', () => {
  it('a second RESIGN, LEAVE or END, equal or not, leaves the stored end unchanged', async () => {
    const s = await startScripted(0);
    await s.send({ type: 'resign', ply: 0 });
    const key = [...s.a.store.games.keys()][0]!;
    const stored = structuredClone(s.a.store.games.get(key)!);
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'opponent-resigned', by: 1 });
    await s.send({ type: 'resign', ply: 0 }).catch(() => undefined);
    await s.send({ type: 'leave', ply: 0 }).catch(() => undefined);
    inject(s.a, { type: 'end', gameId: s.gameId, kind: 'left', by: 1, moves: [], levels: [] });
    inject(s.a, { type: 'end', gameId: s.gameId, kind: 'resigned', by: 1, moves: [], levels: [] });
    await settle();
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'opponent-resigned', by: 1 });
    expect(s.a.store.games.get(key)).toEqual(stored);
  });

  it('a copy of a CHALLENGE gives one prompt with an unchanged answerBy; the same game ID with another variant is dropped and the first stays', async () => {
    const r = await makeRig();
    await r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] });
    await settle();
    const first = r.b.games.view().incoming;
    expect(first).toHaveLength(1);
    const gameId = first[0]!.gameId;
    const raw = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    await r.clock.advance(10_500); // past the rate stamp of the prompt: a copy is no longer stopped by it
    inject(r.b, challengeSig(raw, CLOSED4, 0, []));
    await settle();
    expect(r.b.games.view().incoming).toHaveLength(1);
    expect(r.b.games.view().incoming[0]).toMatchObject({ gameId, answerBy: first[0]!.answerBy, arrivedAt: first[0]!.arrivedAt });
    await r.clock.advance(10_500);
    inject(r.b, challengeSig(raw, { ...CLOSED4, rows: 5 }, 0, []));
    await settle();
    expect(r.b.games.view().incoming).toHaveLength(1);
    expect(r.b.games.view().incoming[0]).toMatchObject({ variant: CLOSED4, answerBy: first[0]!.answerBy });
  });

  it('a copy of ACCEPT after START gets no CANCEL and no second START', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const gameId = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    const starts = sentOfType(r.a, 'start').length;
    inject(r.a, { type: 'accept', gameId });
    await r.clock.advance(3_000);
    expect(sentOfType(r.a, 'cancel')).toHaveLength(0);
    expect(sentOfType(r.a, 'start')).toHaveLength(starts);
    expect(gv(r.a)).toMatchObject({ phase: 'playing' });
  });

  it('a copy of START with the session ID of the open session leaves it open and calls no expectOffer', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const start = sentOfType(r.a, 'start')[0] as { gameId: Uint8Array; sessionId: Uint8Array };
    const expects = r.b.online.expects.length;
    await r.clock.advance(3_000); // past the 2,000 ms of an honoured START
    inject(r.b, { type: 'start', gameId: start.gameId, sessionId: start.sessionId });
    await r.clock.advance(100);
    expect(r.b.online.expects).toHaveLength(expects);
    expect(lastLink(r.a).responder.closeCalls).toEqual([]);
    expect(lastLink(r.a).responder.state().kind).toBe('open');
    expect(gv(r.b)).toMatchObject({ phase: 'playing' });
  });

  it('a copy of START while its offer is awaited calls no second expectOffer; a START with another session ID does', async () => {
    const r = await makeRig();
    r.a.online.connect = () => new Promise(() => undefined); // the host\'s connect never gets through: the offer of the START is awaited, no session arrives
    await r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] });
    await settle();
    await r.b.games.answer(r.b.peer, true);
    await r.clock.advance(100);
    const start = sentOfType(r.a, 'start')[0] as { gameId: Uint8Array; sessionId: Uint8Array };
    expect(r.b.online.expects).toHaveLength(1);
    await r.clock.advance(3_000);
    inject(r.b, { type: 'start', gameId: start.gameId, sessionId: start.sessionId });
    await r.clock.advance(100);
    expect(r.b.online.expects).toHaveLength(1);
    inject(r.b, { type: 'start', gameId: start.gameId, sessionId: new Uint8Array(16).fill(0x77) });
    await r.clock.advance(100);
    expect(r.b.online.expects).toHaveLength(2);
  });

  it('a RETRY without a running attempt starts one, also while the session is open: the guest knows that its session is dead', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const gameId = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    await r.clock.advance(11_000);
    const connects = r.a.online.connects.length;
    const first = lastLink(r.a);
    inject(r.a, { type: 'retry', gameId });
    await r.clock.advance(2_500);
    expect(first.initiator.closeCalls).toEqual(['normal']);
    expect(r.a.online.connects.length).toBe(connects + 1);
    expect(gv(r.a)).toMatchObject({ phase: 'playing' });
  });

  it('a RETRY while an attempt runs starts none; after the attempt failed, a RETRY starts one', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const gameId = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    r.a.online.autoOpen = false;
    lastLink(r.a).drop();
    await r.clock.advance(100);
    const connects = r.a.online.connects.length;
    expect(lastLink(r.a).initiator.state().kind).toBe('handshake'); // the attempt of the host runs
    await r.clock.advance(12_000);
    inject(r.a, { type: 'retry', gameId });
    await r.clock.advance(100);
    expect(r.a.online.connects).toHaveLength(connects);
    expect(lastLink(r.a).initiator.closeCalls).toEqual([]);
    lastLink(r.a).fail('no-path');
    await r.clock.advance(100);
    inject(r.a, { type: 'retry', gameId });
    await r.clock.advance(100);
    expect(r.a.online.connects.length).toBeGreaterThan(connects);
  });
});

describe('"Rebuild connection" (criterion 43)', () => {
  it('in playing with a local move unconfirmed, the host closes the session, sends START with a new session ID and calls connect; after HELLO, SYNC and ACK the move is on the board once with its level', async () => {
    const s = await startScripted(0);
    await s.a.games.setHelpLevel('ai');
    await s.a.games.playLocal(firstLegal(s.a));
    await settle();
    await s.clock.advance(11_000);
    expect(gv(s.a)).toMatchObject({ phase: 'playing', unconfirmed: true });
    const key = [...s.a.store.games.keys()][0]!;
    const before = structuredClone(s.a.store.games.get(key)!);
    const connects = s.a.online.connects.length;
    const first = s.link;
    s.a.games.rebuild();
    await settle();
    expect(first.initiator.closeCalls).toEqual(['normal']);
    const starts = sentOfType(s.a, 'start') as { sessionId: Uint8Array }[];
    expect(starts).toHaveLength(2);
    expect(starts[1]!.sessionId).not.toEqual(starts[0]!.sessionId);
    expect(s.a.online.connects).toHaveLength(connects + 1);
    const second = await s.nextLink();
    expect(second).not.toBe(first);
    // the peer answers on the new session: HELLO, SYNC with the one move (A's SYNC carried it), ACK
    const sync = s.received().find((m) => m.type === 'sync') as Extract<GameMessage, { type: 'sync' }>;
    expect(sync).toMatchObject({ moves: [s.a.controller.state.history[0]!], levels: [2] });
    await s.send(peerHello(s.gameId, 0));
    await s.send({ type: 'sync', moves: [s.a.controller.state.history[0]!], levels: [2] });
    await s.send({ type: 'ack', n: 1 });
    expect(gv(s.a)).toMatchObject({ phase: 'playing', unconfirmed: false, levels: [2] });
    expect(s.a.controller.state.history).toHaveLength(1);
    expect(s.a.store.games.get(key)).toMatchObject({ moves: before.moves, help: before.help, pendingHelp: before.pendingHelp });
    expect(s.received().filter((m) => m.type === 'move')).toEqual([]); // no old message is sent again
  });

  it('the guest\'s click closes its session and sends RETRY; both histories and levels are equal afterwards and the move is on each board once', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.setHelpLevel('ai');
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    const old = lastLink(r.a);
    r.b.games.rebuild();
    await r.clock.advance(100);
    expect(old.responder.closeCalls).toEqual(['normal']);
    expect(sentOfType(r.b, 'retry')).toHaveLength(1);
    await r.clock.advance(2_500);
    expect(r.a.online.links.length).toBeGreaterThan(1);
    for (const x of [r.a, r.b]) {
      expect(gv(x)).toMatchObject({ phase: 'playing', unconfirmed: false, levels: [2] });
      expect(x.controller.state.history).toHaveLength(1);
    }
    expect(r.b.controller.state.history).toEqual(r.a.controller.state.history);
  });

  it('the control exists in syncing (the peer has not answered), playing and waiting-for-opponent, and in starting after the first START', async () => {
    // syncing: the peer says nothing after the session opened
    const syncing = await startScripted(0, false);
    expect(gv(syncing.a)).toMatchObject({ phase: 'syncing' });
    const connects = syncing.a.online.connects.length;
    await syncing.clock.advance(2_500); // past the 2,000 ms between two attempts
    syncing.a.games.rebuild();
    await syncing.clock.advance(100);
    expect(syncing.a.online.connects.length).toBe(connects + 1);
    // playing
    const playing = await startScripted(0);
    const pc = playing.a.online.connects.length;
    await playing.clock.advance(2_500);
    playing.a.games.rebuild();
    await playing.clock.advance(100);
    expect(playing.a.online.connects.length).toBe(pc + 1);
    // waiting-for-opponent: the session is gone and the peer is not found
    const waiting = await startScripted(0);
    waiting.a.online.peerReachable = false;
    waiting.link.initiator.set({ kind: 'closed', reason: 'lost' });
    await waiting.clock.advance(3_000);
    expect(gv(waiting.a)).toMatchObject({ phase: 'waiting-for-opponent' });
    waiting.a.online.peerReachable = true;
    const wc = waiting.a.online.connects.length;
    waiting.a.games.rebuild();
    await waiting.clock.advance(2_500); // the automatic attempt of the drop was less than 2,000 ms ago: the click waits for that time
    expect(waiting.a.online.connects.length).toBe(wc + 1);
    // starting after the first START: the session does not open; a click within 2,000 ms of the attempt waits for the floor and then makes the next one
    const r = await makeRig();
    r.a.online.autoOpen = false;
    await r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] });
    await settle();
    await r.b.games.answer(r.b.peer, true);
    await r.clock.advance(100);
    expect(gv(r.a)).toMatchObject({ phase: 'starting' });
    const sc = r.a.online.connects.length;
    r.a.games.rebuild();
    await r.clock.advance(2_500);
    expect(r.a.online.connects.length).toBe(sc + 1);
    expect(gv(r.a)).toMatchObject({ phase: 'starting' });
  });

  it('before the first START nothing happens: a challenge, and a guest that has accepted but heard no START', async () => {
    const r = await makeRig();
    await r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] });
    await settle();
    r.a.games.rebuild(); // only a challenge
    expect(r.a.online.connects).toHaveLength(0);
    r.a.online.peerReachable = false; // the host cannot reach the guest: no START comes
    await r.b.games.answer(r.b.peer, true);
    await r.clock.advance(100);
    expect(gv(r.b)).toMatchObject({ phase: 'starting' });
    r.b.games.rebuild();
    await r.clock.advance(100);
    expect(sentOfType(r.b, 'retry')).toHaveLength(0);
  });

  it('a rebuild ends no game and writes nothing', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const key = [...r.a.store.games.keys()][0]!;
    const puts = r.a.store.puts.length;
    r.a.games.rebuild();
    await r.clock.advance(3_000);
    expect(r.a.store.puts.length).toBe(puts);
    expect(gv(r.a)).toMatchObject({ phase: 'playing' });
    expect(r.a.store.games.get(key)!.status).toBe('running');
  });
});

describe('the retry bounds (criterion 44)', () => {
  it('10 clicks of "Rebuild connection" within 60,000 ms give at most 4 room.open over the whole window; a click over the budget sets rebuildAt, a further click adds nothing', async () => {
    const r = await makeRig();
    const times: number[] = [];
    const connect = r.a.online.connect.bind(r.a.online);
    r.a.online.connect = async (...args: Parameters<typeof connect>) => {
      times.push(r.clock.now());
      return connect(...args);
    };
    await startGame(r, 0);
    expect(times).toHaveLength(1);
    const t0 = times[0]!;
    for (let i = 0; i < 10; i++) {
      r.a.games.rebuild();
      await r.clock.advance(3_000);
    }
    // the first game start and three rebuilds took the four slots; the fourth click waits until the first one is 60,000 ms old
    expect(times).toHaveLength(4);
    expect(gv(r.a)!.rebuildAt).toBe(t0 + 60_000);
    r.a.games.rebuild();
    await r.clock.advance(100);
    expect(times).toHaveLength(4);
    await r.clock.advance(60_000);
    expect(times).toHaveLength(5);
    expect(times[4]).toBe(t0 + 60_000);
    expect(gv(r.a)).toMatchObject({ phase: 'playing', rebuildAt: null });
    for (let i = 0; i + 4 < times.length; i++) expect(times[i + 4]! - times[i]!).toBeGreaterThanOrEqual(60_000);
  });

  it('a guest honours a START over its budget when a slot is free, and does not drop it', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const gameId = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    const b0 = r.b.online.expects.length; // the first START spent one slot
    for (let i = 0; i < 6; i++) {
      await r.clock.advance(2_500);
      inject(r.b, { type: 'start', gameId, sessionId: new Uint8Array(16).fill(0x30 + i) });
      await r.clock.advance(10);
    }
    expect(r.b.online.expects.length - b0).toBe(3); // the budget of 4 holds the first START; three more fit
    await r.clock.advance(60_000);
    expect(r.b.online.expects.length - b0).toBeGreaterThanOrEqual(4); // the pending START is honoured later
  });

  it('10 received copies within 5,000 ms on one session are answered; the 11th ends the game with desync, protocol', async () => {
    const s = await startScripted(1);
    const move = s.a.controller.state.legal[0]!;
    await s.send({ type: 'move', ply: 0, move, help: 0 });
    for (let i = 0; i < 10; i++) await s.send({ type: 'move', ply: 0, move, help: 0 });
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    expect(acks(s).filter((n) => n === 1)).toHaveLength(11);
    await s.send({ type: 'move', ply: 0, move, help: 0 });
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
    expect(rejects(s)).toEqual(['protocol']);
  });

  it('the 11th copy exactly 5,000 ms after the first is outside the window; at 4,999 ms it is inside', async () => {
    const run = async (gap: number): Promise<GameView | null> => {
      const s = await startScripted(1);
      const move = s.a.controller.state.legal[0]!;
      await s.send({ type: 'move', ply: 0, move, help: 0 });
      await s.send({ type: 'move', ply: 0, move, help: 0 }); // copy 1, at t
      await s.clock.advance(gap - 10);
      for (let i = 0; i < 9; i++) await s.send({ type: 'move', ply: 0, move, help: 0 }); // copies 2 to 10
      await s.clock.advance(10);
      await s.send({ type: 'move', ply: 0, move, help: 0 }); // copy 11, `gap` ms after copy 1
      return gv(s.a);
    };
    expect(await run(5_000)).toMatchObject({ phase: 'playing' });
    expect(await run(4_999)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });

  it('a HELLO again counts as a HELP too: 10 HELP and one HELLO within 5,000 ms end the game', async () => {
    const s = await startScripted(0);
    for (let i = 0; i < 10; i++) await s.send({ type: 'help', help: 1 });
    await s.send(peerHello(s.gameId, 0));
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });

  it('a HELLO again counts as a copy also before the SYNC: 10 copies are answered, the 11th ends the game', async () => {
    const s = await startScripted(0, false);
    await s.send(peerHello(s.gameId, 0)); // the first HELLO
    for (let i = 0; i < 10; i++) await s.send(peerHello(s.gameId, 0));
    expect(gv(s.a)).toMatchObject({ phase: 'syncing' });
    await s.send(peerHello(s.gameId, 0));
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });

  it('copies of SYNC, ACK and HELLO count in the same window', async () => {
    const s = await startScripted(0);
    for (let i = 0; i < 4; i++) await s.send({ type: 'sync', moves: [], levels: [] });
    for (let i = 0; i < 3; i++) await s.send({ type: 'ack', n: 0 });
    for (let i = 0; i < 3; i++) await s.send(peerHello(s.gameId, 0));
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    await s.send({ type: 'ack', n: 0 });
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });

  it('the grace after an interruption lasts until 5,000 ms: at 4,999 ms the arrivals are not counted yet, at 5,000 ms they are', async () => {
    const run = async (after: number): Promise<GameView | null> => {
      const s = await startScripted(1);
      const move = s.a.controller.state.legal[0]!;
      await s.send({ type: 'move', ply: 0, move, help: 0 });
      s.link.initiator.set({ kind: 'interrupted' });
      s.link.responder.set({ kind: 'interrupted' });
      s.link.initiator.set({ kind: 'open', path: 'direct' });
      s.link.responder.set({ kind: 'open', path: 'direct' });
      await s.clock.advance(after);
      for (let i = 0; i < 11; i++) await s.send({ type: 'move', ply: 0, move, help: 0 });
      return gv(s.a);
    };
    expect(await run(4_999)).toMatchObject({ phase: 'playing' });
    expect(await run(5_000)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });

  it('arrivals during the interruption itself are not counted either: the transport reports open only after an async path lookup, so a held burst can come first (open question 17)', async () => {
    const s = await startScripted(1);
    const move = s.a.controller.state.legal[0]!;
    await s.send({ type: 'move', ply: 0, move, help: 0 });
    s.link.initiator.set({ kind: 'interrupted' });
    s.link.responder.set({ kind: 'interrupted' });
    // the burst, before `open` is reported; a send after the game ended throws, and the assertion below then names the phase
    for (let i = 0; i < 25; i++) await s.send({ type: 'move', ply: 0, move, help: 0 }).catch(() => undefined);
    for (let i = 0; i < 25; i++) await s.send({ type: 'help', help: 1 }).catch(() => undefined);
    expect(gv(s.a)).toMatchObject({ phase: 'playing', interrupted: true });
    s.link.initiator.set({ kind: 'open', path: 'direct' });
    s.link.responder.set({ kind: 'open', path: 'direct' });
    await s.clock.advance(5_001); // the grace is over; the bound holds again, and the burst left no stamps behind
    for (let i = 0; i < 10; i++) await s.send({ type: 'move', ply: 0, move, help: 0 });
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    await s.send({ type: 'move', ply: 0, move, help: 0 });
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });

  it('during the interruption the queue of waiting messages is wider than 8 too', async () => {
    const s = await startScripted(1);
    s.link.initiator.set({ kind: 'interrupted' });
    s.link.responder.set({ kind: 'interrupted' });
    for (let i = 0; i < 20; i++) void s.link.responder.send(Uint8Array.from([1, 8, 1])); // 20 HELP at once, none handled yet
    await settle();
    expect(gv(s.a)).toMatchObject({ phase: 'playing', interrupted: true });
  });

  it('in the grace the queue of waiting messages is wider than 8; outside it, the ninth waiting message ends the game', async () => {
    const burst = async (grace: boolean): Promise<GameView | null> => {
      const s = await startScripted(1);
      if (grace) {
        s.link.initiator.set({ kind: 'interrupted' });
        s.link.responder.set({ kind: 'interrupted' });
        s.link.initiator.set({ kind: 'open', path: 'direct' });
        s.link.responder.set({ kind: 'open', path: 'direct' });
      }
      for (let i = 0; i < 20; i++) void s.link.responder.send(Uint8Array.from([1, 8, 1])); // 20 HELP at once, none handled yet
      await settle();
      return gv(s.a);
    };
    expect(await burst(true)).toMatchObject({ phase: 'playing' });
    expect(await burst(false)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });

  it('right after an interruption ends, arrivals are not counted for 5,000 ms (open question 17, delegated: the second fix); after that the bound holds again', async () => {
    const s = await startScripted(1);
    const move = s.a.controller.state.legal[0]!;
    await s.send({ type: 'move', ply: 0, move, help: 0 });
    s.link.initiator.set({ kind: 'interrupted' });
    s.link.responder.set({ kind: 'interrupted' });
    await s.clock.advance(30_000);
    s.link.initiator.set({ kind: 'open', path: 'direct' });
    s.link.responder.set({ kind: 'open', path: 'direct' });
    for (let i = 0; i < 25; i++) await s.send({ type: 'move', ply: 0, move, help: 0 }); // what the restart held, delivered together
    for (let i = 0; i < 25; i++) await s.send({ type: 'help', help: 1 });
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    await s.clock.advance(5_001);
    for (let i = 0; i < 10; i++) await s.send({ type: 'move', ply: 0, move, help: 0 });
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    await s.send({ type: 'move', ply: 0, move, help: 0 });
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });
});

describe('the confirmed ply and the common position (criterion 46)', () => {
  /** A hosts seat 1 and holds 12 moves; the peer is seat 0 and moved at the plies 0, 2, ..., 10: its last own move is the 11th. */
  async function twelve(lastAck: boolean): Promise<Scripted> {
    const s = await startScripted(1);
    await playPlies(s, 12, lastAck);
    expect(s.a.controller.state.history).toHaveLength(12);
    return s;
  }
  const desync = async (s: Scripted): Promise<void> => {
    await s.send({ type: 'reject', ply: 12, code: 'illegal-move' });
  };

  it('the peer\'s last accepted ACK says 12: c = 12', async () => {
    const s = await twelve(true);
    await desync(s);
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', commonPly: 12 });
  });

  it('without that ACK, c = 11', async () => {
    const s = await twelve(false);
    await desync(s);
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', commonPly: 11 });
  });

  it('an END history that differs from the 6th move on leaves c at 11', async () => {
    const s = await twelve(false);
    await desync(s);
    const h = s.a.controller.state.history;
    const differing = [...h.slice(0, 5), makeMove(1, 2), ...h.slice(6)];
    inject(s.a, { type: 'end', gameId: s.gameId, kind: 'desync', by: 0, moves: differing, levels: differing.map(() => 0) });
    await settle();
    expect(gv(s.a)).toMatchObject({ commonPly: 11 });
  });

  it('an END history of 14 moves that extends this side\'s 12 gives c = 12; it changes no stored record', async () => {
    const s = await twelve(false);
    await desync(s);
    const key = [...s.a.store.games.keys()][0]!;
    const stored = structuredClone(s.a.store.games.get(key)!);
    const h = s.a.controller.state.history;
    const longer = [...h, makeMove(3, 4), makeMove(5, 6)];
    inject(s.a, { type: 'end', gameId: s.gameId, kind: 'desync', by: 0, moves: longer, levels: longer.map(() => 0) });
    await settle();
    expect(gv(s.a)).toMatchObject({ commonPly: 12 });
    expect(s.a.store.games.get(key)).toEqual(stored);
  });

  it('the SYNC that settled a session raises the confirmed ply by its common prefix (source 3)', async () => {
    // A hosts seat 0 and holds [m0]; after a rebuild the peer's SYNC holds the same move: c >= 1 although no ACK was accepted for it
    const s = await startScripted(0);
    await s.a.games.playLocal(firstLegal(s.a));
    await settle();
    s.link.initiator.set({ kind: 'closed', reason: 'lost' });
    await s.nextLink();
    await s.send(peerHello(s.gameId, 0));
    await s.send({ type: 'sync', moves: [s.a.controller.state.history[0]!], levels: [0] });
    await s.send({ type: 'reject', ply: 1, code: 'protocol' });
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', commonPly: 1 });
  });

  it('commonPly is null for every other reason', async () => {
    const s = await startScripted(0);
    await s.send({ type: 'resign', ply: 0 });
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'opponent-resigned', commonPly: null, cause: null });
  });
});

describe('the restart after a desync (criterion 47)', () => {
  it('after a received REJECT illegal move, cause is illegal-move, by is the peer\'s seat; after an END desync, cause is null', async () => {
    const s = await startScripted(0);
    await s.send({ type: 'reject', ply: 0, code: 'illegal-move' });
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'peer-reported', cause: 'illegal-move', by: 1 });
    const t = await startScripted(0);
    inject(t.a, { type: 'end', gameId: t.gameId, kind: 'desync', by: 1, moves: [], levels: [] });
    await settle();
    expect(gv(t.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'peer-reported', cause: null, by: 1 });
  });

  it('a violation that A finds itself: cause is the REJECT code that it sent, by is its own seat', async () => {
    const s = await startScripted(0);
    await s.send({ type: 'move', ply: 0, move: 1, help: 0 }); // not the peer's turn
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'not-your-turn', cause: 'not-your-turn', by: 0 });
  });

  it('the offer is the position at c or at the own length; null while the game runs and after another end', async () => {
    const s = await startScripted(1);
    expect(s.a.games.restartOffer('common')).toBeNull();
    await playPlies(s, 6, false); // A holds 6 moves, the last one unconfirmed: c = 5 (the peer's last own move is the 5th)
    await s.send({ type: 'reject', ply: 6, code: 'conflict' });
    const history = [...s.a.controller.state.history];
    const common = s.a.games.restartOffer('common')!;
    const mine = s.a.games.restartOffer('mine')!;
    expect(common).toMatchObject({ ply: 5, start: history.slice(0, 5), contactId: s.a.peer, hostSeat: 1 });
    expect(mine).toMatchObject({ ply: 6, start: history, hostSeat: 1 });
    expect(common.address.startsWith(`#g=v1.${encodeMoves(history.slice(0, 5))}`)).toBe(true); // moves and variant, nothing else (R4)
    expect(common.address).not.toMatch(/help|level|seat/i);
    const resigned = await startScripted(0);
    await resigned.send({ type: 'resign', ply: 0 });
    expect(resigned.a.games.restartOffer('common')).toBeNull();
  });

  it('a challenge from the offer has a new game ID and kind continued with the start H[0..c); the old record stays over with desync, unchanged', async () => {
    const s = await startScripted(1);
    await playPlies(s, 6, false);
    await s.send({ type: 'reject', ply: 6, code: 'conflict' });
    const oldId = [...s.a.store.games.keys()][0]!;
    const before = structuredClone(s.a.store.games.get(oldId)!);
    const offer = s.a.games.restartOffer('common')!;
    expect(await s.a.games.challenge(offer.contactId, { variant: offer.variant, hostSeat: offer.hostSeat, start: offer.start })).toBe('sent');
    await settle();
    const sigs = sentOfType(s.a, 'challenge') as { gameId: Uint8Array; start: number[] }[];
    const sig = sigs.at(-1)!;
    expect(Buffer.from(sig.gameId).toString('base64url')).not.toBe(oldId);
    expect(sig.start).toEqual(offer.start);
    expect(gv(s.a)).toMatchObject({ phase: 'challenging', kind: 'continued', startPly: 5 });
    expect(s.a.store.games.get(oldId)).toEqual(before);
    expect(before).toMatchObject({ status: 'over', end: { reason: 'desync' } });
  });

  it('at c = 0 the challenge is a new game', async () => {
    const s = await startScripted(0);
    await s.send({ type: 'reject', ply: 0, code: 'conflict' });
    const offer = s.a.games.restartOffer('common')!;
    expect(offer).toMatchObject({ ply: 0, start: [] });
    expect(await s.a.games.challenge(offer.contactId, { variant: offer.variant, hostSeat: offer.hostSeat, start: offer.start })).toBe('sent');
    expect(gv(s.a)).toMatchObject({ phase: 'challenging', kind: 'new', startPly: 0 });
  });
});

