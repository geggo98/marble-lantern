/**
 * Ending, reconnect and resume (spec "Ending a game", "Sessions and reconnect", "Reload, other tabs and suspended games";
 * criteria 21 to 29). Expected values come from the tables of the spec.
 */
import { describe, expect, it } from 'vitest';
import { hexOf, settle } from './testing/fakes';
import { CLOSED4, firstLegal, peerHello, zeros, inject, makeRig, makeSide, phaseOf, sentOfType, startGame, startScripted, twoSeats } from './testing/rig';
import type { Rig, Side } from './testing/rig';
import type { GameView } from './types';

const gv = (s: Side): GameView | null => s.games.view().game;
const lastLink = (s: Side) => s.online.links.at(-1)!;

describe('ending a game (criterion 21)', () => {
  it('resign: RESIGN on the session, END resigned; here over/resigned with the outcome, the peer over/opponent-resigned', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.resign();
    await r.clock.advance(10);
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'resigned', detail: null });
    expect(r.a.controller.state.outcome).toEqual({ kind: 'resigned', side: 0 });
    expect(sentOfType(r.a, 'end')).toMatchObject([{ kind: 'resigned' }]);
    expect(gv(r.b)).toMatchObject({ phase: 'over', reason: 'opponent-resigned' });
    expect(r.b.controller.state.outcome).toEqual({ kind: 'resigned', side: 0 });
    expect(r.a.online.needHeld).toBe(0);
    expect(r.b.online.needHeld).toBe(0);
    expect(lastLink(r.a).initiator.closeCalls).toEqual(['normal']);
    expect([...r.a.store.games.values()][0]).toMatchObject({ status: 'over', end: { reason: 'resigned' } });
    expect([...r.b.store.games.values()][0]).toMatchObject({ status: 'over', end: { reason: 'opponent-resigned' } });
  });

  it('leave: LEAVE and close(player-left), END left; here over/left with stopped, the peer over/opponent-left', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.leave();
    await r.clock.advance(10);
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'left' });
    expect(r.a.controller.state.outcome).toEqual({ kind: 'stopped' });
    expect(lastLink(r.a).initiator.closeCalls).toEqual(['player-left']);
    expect(lastLink(r.a).initiator.sent.map((b) => b[1])).toContain(0x06);
    expect(sentOfType(r.a, 'end')).toMatchObject([{ kind: 'left' }]);
    expect(gv(r.b)).toMatchObject({ phase: 'over', reason: 'opponent-left' });
    expect(r.b.controller.state.outcome).toEqual({ kind: 'stopped' });
  });

  it('a failing store ends the game as local-error with LEAVE and END left', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    r.a.store.failPuts = true;
    await r.a.games.playLocal(firstLegal(r.a)).catch(() => undefined);
    await r.clock.advance(10);
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'local-error' });
    expect(sentOfType(r.a, 'end')).toMatchObject([{ kind: 'left' }]);
    expect(gv(r.b)).toMatchObject({ phase: 'over', reason: 'opponent-left' });
  });

  it('leave() resolves within 1,000 ms also when sendAppSignal never resolves: not before, at 1,000 ms', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    r.a.online.hangSignals = true;
    let done = false;
    void r.a.games.leave().then(() => (done = true));
    await r.clock.advance(999);
    expect(done).toBe(false);
    await r.clock.advance(1);
    expect(done).toBe(true);
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'left' });
  });

  it('leave() during challenging or starting sends CANCEL withdrawn and ends as not-started/cancelled', async () => {
    const r = await makeRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: [] });
    await settle();
    await r.a.games.leave();
    expect(sentOfType(r.a, 'cancel')).toMatchObject([{ reason: 'withdrawn' }]);
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'cancelled' });
    const r2 = await makeRig();
    r2.a.online.peerReachable = false;
    await r2.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r2.a.peer, 0), start: [] }).catch(() => undefined);
    // a guest in starting
    const r3 = await makeRig();
    await r3.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r3.a.peer, 0), start: [] });
    await settle();
    r3.a.online.peerReachable = false;
    await r3.b.games.answer(r3.b.peer, true);
    await settle();
    expect(phaseOf(r3.b)).toBe('starting');
    await r3.b.games.leave();
    expect(sentOfType(r3.b, 'cancel')).toMatchObject([{ reason: 'withdrawn' }]);
    expect(gv(r3.b)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'cancelled' });
  });

  it('resign and leave reject or do nothing outside a game', async () => {
    const r = await makeRig();
    await expect(r.a.games.resign()).rejects.toThrow();
    await r.a.games.leave();
    expect(r.a.online.sent).toHaveLength(0);
  });

  it('a contact that is deleted during the game ends it as left with LEAVE; an identity reset does too', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    r.a.store.contactIds = [];
    r.a.store.fire('contacts');
    await r.clock.advance(10);
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'left' });
    expect(lastLink(r.a).initiator.sent.map((b) => b[1])).toContain(0x06);
    const r2 = await makeRig();
    await startGame(r2, 0);
    r2.b.store.fire('identity');
    await r2.clock.advance(10);
    expect(gv(r2.b)).toMatchObject({ phase: 'over', reason: 'left' });
  });
});

describe('how a session ends (criteria 22 and 26)', () => {
  it('lost never gives over: both sides wait with auto and cause lost', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    r.a.online.peerReachable = false; // the host's attempts find nobody
    lastLink(r.a).drop();
    await settle();
    expect(gv(r.a)).toMatchObject({ phase: 'waiting-for-opponent', cause: 'lost', auto: true, relayBusy: null });
    expect(gv(r.b)).toMatchObject({ phase: 'waiting-for-opponent', cause: 'lost', auto: true });
    expect(sentOfType(r.a, 'end')).toHaveLength(0);
    expect(sentOfType(r.b, 'end')).toHaveLength(0);
  });

  it('a close record player-left gives opponent-left', async () => {
    const s = await startScripted(0);
    await s.link.responder.close('player-left');
    await settle();
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'opponent-left' });
  });

  it.each([
    ['closed', { kind: 'closed', reason: 'record-limit' }, 'lost', true, null],
    ['closed', { kind: 'closed', reason: 'lifetime' }, 'lost', true, null],
    ['closed', { kind: 'closed', reason: 'normal' }, 'lost', true, null],
    ['closed', { kind: 'closed', reason: 'glare' }, 'lost', true, null],
    ['failed', { kind: 'failed', cause: 'timeout' }, 'lost', true, null],
    ['failed', { kind: 'failed', cause: 'no-path' }, 'lost', true, null],
    ['failed', { kind: 'failed', cause: 'relay-limit' }, 'relay-limit', false, null],
    ['failed', { kind: 'failed', cause: 'traffic' }, 'traffic', false, null],
    ['failed', { kind: 'failed', cause: 'hidden' }, 'hidden', false, null],
    ['failed', { kind: 'failed', cause: 'relay-unavailable', relayLine: 'B' }, 'lost', false, 'B'],
  ] as const)('%s %j: waiting-for-opponent, cause %s, auto %s, relayBusy %s', async (_k, state, cause, auto, relayBusy) => {
    const s = await startScripted(0);
    s.link.initiator.set(state as never);
    await settle();
    expect(gv(s.a)).toMatchObject({ phase: 'waiting-for-opponent', cause, auto, relayBusy });
  });

  it('relay-limit and traffic start no attempt within 10 minutes of fake time; "Reconnect" then starts one', async () => {
    for (const cause of ['relay-limit', 'traffic'] as const) {
      const s = await startScripted(0);
      const probes = s.a.online.probes.length;
      s.link.initiator.set({ kind: 'failed', cause });
      await s.clock.advance(600_000);
      expect(s.a.online.probes).toHaveLength(probes);
      expect(s.a.online.connects).toHaveLength(1);
      s.a.games.reconnect();
      await settle();
      expect(s.a.online.probes).toHaveLength(probes + 1);
    }
  });

  it('a hidden contact starts no attempt either', async () => {
    const s = await startScripted(0);
    const probes = s.a.online.probes.length;
    s.link.initiator.set({ kind: 'failed', cause: 'hidden' });
    await s.clock.advance(120_000);
    expect(s.a.online.probes).toHaveLength(probes);
  });
});

describe('automatic attempts after lost (criterion 23, 24)', () => {
  it('the guest calls neither connect nor probe; the host attempts at once and then every 15,000 ms up to 600,000 ms, probe before START before connect', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const t0 = r.clock.now();
    const base = r.a.online.probes.length;
    const since = (): number[] => r.a.online.probes.slice(base).map((t) => t - t0);
    r.a.online.peerReachable = false; // every probe finds nobody, so the attempts can be counted
    lastLink(r.a).drop();
    await settle();
    expect(since()).toEqual([0]);
    await r.clock.advance(14_999);
    expect(since()).toEqual([0]);
    await r.clock.advance(1);
    expect(since()).toEqual([0, 15_000]);
    await r.clock.advance(599_999 - 15_000);
    expect(gv(r.a)).toMatchObject({ phase: 'waiting-for-opponent', auto: true });
    expect(since()).toHaveLength(40);
    await r.clock.advance(1);
    expect(gv(r.a)).toMatchObject({ auto: false });
    await r.clock.advance(60_000);
    expect(since()).toHaveLength(40);
    expect(r.b.online.probes).toHaveLength(0);
    expect(r.b.online.connects).toHaveLength(0); // the guest never connects
    expect(r.b.online.sent.filter((x) => x.type === 0x14)).toHaveLength(0);
    // "Reconnect" starts one at once
    r.a.games.reconnect();
    await settle();
    expect(since()).toHaveLength(41);
  });

  it('every START carries a new session ID, unlike the game ID and the channel ID; every session is new', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    for (let i = 0; i < 3; i++) {
      lastLink(r.a).drop();
      await r.clock.advance(2_500);
    }
    const starts = sentOfType(r.a, 'start') as { gameId: Uint8Array; sessionId: Uint8Array }[];
    expect(starts).toHaveLength(4);
    const seen = new Set(starts.map((s) => hexOf(s.sessionId)));
    expect(seen.size).toBe(4);
    const gameId = hexOf(starts[0]!.gameId);
    expect(seen.has(gameId)).toBe(false);
    for (const id of r.a.ids.channelIds) expect(seen.has(hexOf(id))).toBe(false);
    expect(new Set(r.a.online.links.map((l) => l.initiator)).size).toBe(4);
    expect(gv(r.a)).toMatchObject({ phase: 'playing' });
    expect(gv(r.b)).toMatchObject({ phase: 'playing' });
  });

  it('a RETRY of the guest starts an attempt at once; at most one RETRY in 10,000 ms is honoured', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const gameId = (sentOfType(r.a, 'start')[0] as { gameId: Uint8Array }).gameId;
    r.a.online.peerReachable = false;
    lastLink(r.a).drop();
    await r.clock.advance(2_000);
    const base = r.a.online.probes.length;
    inject(r.a, { type: 'retry', gameId });
    await settle();
    expect(r.a.online.probes.length).toBe(base + 1);
    await r.clock.advance(2_500);
    inject(r.a, { type: 'retry', gameId });
    await settle();
    expect(r.a.online.probes.length).toBe(base + 1);
    await r.clock.advance(7_499);
    inject(r.a, { type: 'retry', gameId });
    await settle();
    expect(r.a.online.probes.length).toBe(base + 1);
    await r.clock.advance(1);
    inject(r.a, { type: 'retry', gameId });
    await settle();
    expect(r.a.online.probes.length).toBe(base + 2);
  });

  it('the guest honours a START of its game at most once in 2,000 ms', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    r.a.online.peerReachable = false; // A's own attempts stay silent
    lastLink(r.a).drop();
    await settle();
    const base = r.b.online.expects.length;
    const gameId = (sentOfType(r.a, 'start')[0] as { gameId: Uint8Array }).gameId;
    const sid = (n: number): Uint8Array => new Uint8Array(16).fill(n);
    inject(r.b, { type: 'start', gameId, sessionId: sid(1) });
    await settle();
    inject(r.b, { type: 'start', gameId, sessionId: sid(2) });
    await settle();
    expect(r.b.online.expects.length - base).toBe(1);
    await r.clock.advance(1_999);
    inject(r.b, { type: 'start', gameId, sessionId: sid(3) });
    await settle();
    expect(r.b.online.expects.length - base).toBe(1);
    await r.clock.advance(1);
    inject(r.b, { type: 'start', gameId, sessionId: sid(4) });
    await settle();
    expect(r.b.online.expects.length - base).toBe(2);
    expect(r.b.online.expects.at(-1)!.acceptedAt).toBe(r.clock.now());
  });

  it('a START of an unknown game is ignored', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const base = r.b.online.expects.length;
    inject(r.b, { type: 'start', gameId: new Uint8Array(16).fill(9), sessionId: new Uint8Array(16).fill(1) });
    await settle();
    expect(r.b.online.expects.length).toBe(base);
  });
});

describe('"Reconnect" of the host: at most one attempt in 2,000 ms', () => {
  it('a second click 1,999 ms after the first starts nothing, one at 2,000 ms does', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    r.a.online.peerReachable = false;
    lastLink(r.a).fail('relay-limit'); // no automatic attempts: only clicks count
    await settle();
    const base = r.a.online.probes.length;
    r.a.games.reconnect();
    await settle();
    expect(r.a.online.probes.length).toBe(base + 1);
    await r.clock.advance(1_999);
    r.a.games.reconnect();
    await settle();
    expect(r.a.online.probes.length).toBe(base + 1);
    await r.clock.advance(1);
    r.a.games.reconnect();
    await settle();
    expect(r.a.online.probes.length).toBe(base + 2);
  });
  it('"Reconnect" calls retryNow while the signalling connection is waiting, unreachable or ended, and not while it is online', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    r.a.games.reconnect();
    expect(r.a.online.retryNowCalls).toBe(0);
    for (const connection of [{ kind: 'waiting', cause: 'network', retryAt: 0 }, { kind: 'unreachable' }, { kind: 'ended', cause: 'idle' }] as const) {
      r.a.online.setConnection(connection);
      lastLink(r.a).drop();
      r.a.games.reconnect();
      await r.clock.advance(2_500);
    }
    expect(r.a.online.retryNowCalls).toBe(3);
  });
});

describe('resume merges the histories (criteria 15 and 25)', () => {
  it('the host\'s MOVE that was lost at the drop reaches the guest through SYNC; both boards are equal afterwards', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    r.a.online.peerReachable = false; // no new session before the check
    // the guest's end closes silently first, so that the MOVE is lost
    lastLink(r.a).responder.set({ kind: 'closed', reason: 'lost' });
    const move = firstLegal(r.a);
    await r.a.games.playLocal(move);
    lastLink(r.a).initiator.set({ kind: 'closed', reason: 'lost' });
    await r.clock.advance(100);
    expect(r.b.controller.state.history).toEqual([]);
    expect(r.a.controller.state.history).toEqual([move]);
    r.a.online.peerReachable = true;
    await r.clock.advance(16_000);
    expect(gv(r.a)).toMatchObject({ phase: 'playing' });
    expect(gv(r.b)).toMatchObject({ phase: 'playing' });
    expect(r.b.controller.state.history).toEqual([move]);
    expect(r.a.controller.state.owner).toEqual(r.b.controller.state.owner);
  });

  it('a move that the local player made while waiting reaches the peer through SYNC', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const m0 = firstLegal(r.a);
    await r.a.games.playLocal(m0);
    await r.clock.advance(10);
    r.a.online.peerReachable = false; // the host cannot start a session yet
    lastLink(r.a).drop();
    await settle();
    expect(gv(r.b)).toMatchObject({ phase: 'waiting-for-opponent' });
    const m1 = firstLegal(r.b);
    await r.b.games.playLocal(m1); // B's seat is on turn; nothing is sent
    expect(r.b.online.sent.filter((x) => x.type === 0x16)).toHaveLength(0);
    expect(r.b.controller.state.history).toEqual([m0, m1]);
    r.a.online.peerReachable = true;
    await r.clock.advance(16_000);
    expect(gv(r.a)).toMatchObject({ phase: 'playing' });
    expect(r.a.controller.state.history).toEqual([m0, m1]);
    expect(gv(r.b)).toMatchObject({ phase: 'playing' });
  });

  describe('every row of the merge table with a scripted peer', () => {
    async function afterMove(): Promise<Awaited<ReturnType<typeof startScripted>>> {
      const s = await startScripted(0);
      await s.a.games.playLocal(firstLegal(s.a));
      await settle();
      await s.send({ type: 'ack', n: 1 });
      return s;
    }
    async function resync(s: Awaited<ReturnType<typeof startScripted>>, peerMoves: number[]): Promise<void> {
      s.link.initiator.set({ kind: 'closed', reason: 'lost' });
      await s.nextLink();
      await s.send(peerHello(s.gameId, 0, CLOSED4));
      await s.send({ type: 'sync', moves: peerMoves, levels: zeros(peerMoves) });
    }
    it('equal histories: ACK with n, then playing', async () => {
      const s = await afterMove();
      const h = [...s.a.controller.state.history];
      await resync(s, h);
      expect(s.received().at(-1)).toEqual({ type: 'ack', n: 1 });
      await s.send({ type: 'ack', n: 1 });
      expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    });
    it('the peer is one remote move ahead: applied, ACK n = 2', async () => {
      const s = await afterMove();
      const ext = s.a.controller.state.legal[0]!;
      const h = [...s.a.controller.state.history, ext];
      await resync(s, h);
      expect(s.a.controller.state.history).toEqual(h);
      expect(s.received().at(-1)).toEqual({ type: 'ack', n: 2 });
    });
    it('this side is one move ahead: nothing applied, ACK with the longer length', async () => {
      const s = await afterMove();
      await resync(s, []);
      expect(s.a.controller.state.history).toHaveLength(1);
      expect(s.received().at(-1)).toEqual({ type: 'ack', n: 1 });
      expect(gv(s.a)).toMatchObject({ phase: 'syncing' });
    });
    it('the peer\'s extension holds a move of the local seat: REJECT conflict, desync/conflict', async () => {
      const s = await startScripted(0);
      await resync(s, [s.a.controller.state.legal[0]!]); // the local seat is on turn at ply 0
      expect(s.received().at(-1)).toEqual({ type: 'reject', ply: 0, code: 'conflict' });
      expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'conflict' });
      expect(s.a.controller.state.history).toEqual([]);
    });
    it('the peer changes an earlier move: REJECT conflict', async () => {
      const s = await afterMove();
      const first = s.a.controller.state.history[0]!;
      // another legal first move of the local seat, computed on a second controller that stands at the start
      const other = firstOtherFirstMove(first);
      await resync(s, [other]);
      expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'conflict' });
      expect(s.a.controller.state.history).toEqual([first]);
    });
    it('an illegal extension: REJECT conflict', async () => {
      const s = await afterMove();
      await resync(s, [...s.a.controller.state.history, 0 | (120 << 8)]);
      expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'conflict' });
      expect(s.a.controller.state.history).toHaveLength(1);
    });
    it('n above moveLimit (201 on 4 rows): REJECT protocol; at 200 the merge still decides', async () => {
      const s = await afterMove();
      s.link.initiator.set({ kind: 'closed', reason: 'lost' });
      await s.nextLink();
      await s.send(peerHello(s.gameId, 0, CLOSED4));
      await s.sendRaw(Uint8Array.from([1, 2, 0, 201, ...new Array(Math.ceil((14 * 201) / 8) + Math.ceil(201 / 4)).fill(0)]));
      expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
      const t = await afterMove();
      t.link.initiator.set({ kind: 'closed', reason: 'lost' });
      await t.nextLink();
      await t.send(peerHello(t.gameId, 0, CLOSED4));
      await t.sendRaw(Uint8Array.from([1, 2, 0, 200, ...new Array(Math.ceil((14 * 200) / 8) + Math.ceil(200 / 4)).fill(0)]));
      expect(gv(t.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'conflict' }); // all-zero moves are no extension of the history
    });
  });
});

/** The first move of the default start position that is not `exclude`, from an independent controller. */
import { tinyLegalMoves } from '../../engines/testing/tiny-moves';
import { initialOwners } from '../../game/board-state';
import { DEFAULT_VARIANT } from '../../game/variant';
function firstOtherFirstMove(exclude: number): number {
  return tinyLegalMoves(initialOwners(DEFAULT_VARIANT), 0, DEFAULT_VARIANT).find((m) => m !== exclude)!;
}

describe('the 15 s sync window', () => {
  it('a session that does not finish HELLO, SYNC and ACK in 15,000 ms is closed; the game stays starting (14,999 ms: still syncing)', async () => {
    const s = await startScripted(0, false);
    const first = s.link;
    s.a.online.peerReachable = false; // no new session after the close
    expect(gv(s.a)).toMatchObject({ phase: 'syncing' });
    await s.clock.advance(14_949); // 50 ms of the start are gone
    expect(gv(s.a)).toMatchObject({ phase: 'syncing' });
    expect(first.initiator.closeCalls).toEqual([]);
    await s.clock.advance(1);
    expect(first.initiator.closeCalls).toEqual(['normal']);
    expect(gv(s.a)).toMatchObject({ phase: 'starting' }); // the peer's first HELLO has not passed yet
  });
  it('after the first HELLO passed the same timeout gives waiting-for-opponent', async () => {
    const s = await startScripted(0, false);
    const first = s.link;
    s.a.online.peerReachable = false;
    await s.send(peerHello(s.gameId, 0, CLOSED4));
    await s.clock.advance(15_000);
    expect(first.initiator.closeCalls).toEqual(['normal']);
    expect(gv(s.a)).toMatchObject({ phase: 'waiting-for-opponent', cause: 'lost' });
  });
});

describe('END as a reply and as news (criterion 28)', () => {
  async function overGame(): Promise<{ r: Rig; gameId: Uint8Array }> {
    const r = await makeRig();
    await startGame(r, 0);
    const gameId = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    return { r, gameId };
  }
  it('a side whose stored game is over answers START and RETRY with one END per 10,000 ms; the peer merges and reaches the reason', async () => {
    const { r, gameId } = await overGame();
    // the host cannot reach the guest: its END never arrives
    r.a.online.peerReachable = false;
    lastLink(r.a).drop();
    await settle();
    await r.a.games.resign();
    await settle();
    expect(gv(r.b)).toMatchObject({ phase: 'waiting-for-opponent' });
    r.a.online.peerReachable = true;
    const before = sentOfType(r.a, 'end').length;
    inject(r.a, { type: 'retry', gameId });
    await settle();
    inject(r.a, { type: 'retry', gameId });
    await settle();
    expect(sentOfType(r.a, 'end').length - before).toBe(1);
    expect(gv(r.b)).toMatchObject({ phase: 'over', reason: 'opponent-resigned' });
    await r.clock.advance(10_000);
    inject(r.a, { type: 'start', gameId, sessionId: new Uint8Array(16).fill(1) });
    await settle();
    expect(sentOfType(r.a, 'end').length - before).toBe(2);
  });
  it('the END carries the history and the kind of the stored reason; opponent-* gets no reply', async () => {
    const { r, gameId } = await overGame();
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(10);
    await r.a.games.leave();
    await r.clock.advance(10);
    inject(r.a, { type: 'retry', gameId });
    await settle();
    const ends = sentOfType(r.a, 'end') as { kind: string; moves: number[] }[];
    expect(ends.at(-1)).toMatchObject({ kind: 'left', moves: r.a.controller.state.history });
    // B ended by opponent-left: no reply to a RETRY
    const before = sentOfType(r.b, 'end').length;
    inject(r.b, { type: 'retry', gameId });
    await settle();
    expect(sentOfType(r.b, 'end').length).toBe(before);
  });
  it('END finished that the board does not confirm ends the receiver with desync/rules', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const gameId = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    lastLink(r.a).drop();
    await settle();
    r.a.online.peerReachable = false;
    inject(r.b, { type: 'end', gameId, kind: 'finished', by: 0xff, moves: [], levels: zeros([]) });
    await settle();
    expect(gv(r.b)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'rules' });
  });
  it('END with a history that conflicts with the local one ends with desync/conflict; for a game in starting it is a cancel', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const gameId = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(10);
    inject(r.b, { type: 'end', gameId, kind: 'resigned', by: 1, moves: [firstOtherFirstMove(r.a.controller.state.history[0]!)], levels: [0] });
    await settle();
    expect(gv(r.b)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'conflict' });
    const q = await makeRig();
    await q.a.games.challenge({ variant: CLOSED4, seats: twoSeats(q.a.peer, 0), start: [] });
    await settle();
    q.a.online.peerReachable = false;
    await q.b.games.answer(q.b.peer, true);
    await settle();
    inject(q.b, { type: 'end', gameId: (sentOfType(q.a, 'challenge')[0] as { gameId: Uint8Array }).gameId, kind: 'left', by: 1, moves: [], levels: [] });
    await settle();
    expect(gv(q.b)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'opponent-cancelled' });
  });
  it('an END for a suspended or unknown game is ignored', async () => {
    const r = await makeRig();
    inject(r.a, { type: 'end', gameId: new Uint8Array(16).fill(4), kind: 'left', by: 1, moves: [], levels: zeros([]) });
    await settle();
    expect(gv(r.a)).toBeNull();
    expect(r.a.online.sent).toHaveLength(0);
  });
});

describe('reload and suspended games (criterion 27, owner decision D8)', () => {
  async function reloaded(role: 'host' | 'guest'): Promise<{ r: Rig; fresh: Side; old: Side; gameId: Uint8Array }> {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(10);
    const old = role === 'host' ? r.a : r.b;
    const gameId = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    old.games.shutdown();
    lastLink(r.a).drop();
    const fresh = await makeSide(old.label, old.online, old.store, r.clock, 9);
    return { r, fresh, old, gameId };
  }
  it('a new instance lists the running game as suspended and does nothing for it in 10 minutes, also when START, RETRY and END arrive', async () => {
    for (const role of ['host', 'guest'] as const) {
      const { r, fresh, old, gameId } = await reloaded(role);
      const peerSide = role === 'host' ? r.b : r.a;
      const base = old.online.networkCalls;
      expect(fresh.games.view().suspended).toMatchObject([{ contactId: old.peer, gameId: expect.any(String) }]);
      expect(fresh.games.view().game).toBeNull();
      inject(fresh, { type: 'start', gameId, sessionId: new Uint8Array(16).fill(5) });
      inject(fresh, { type: 'retry', gameId });
      inject(fresh, { type: 'end', gameId, kind: 'resigned', by: 1, moves: [], levels: zeros([]) });
      await r.clock.advance(600_000);
      expect(old.online.networkCalls).toBe(base);
      expect(fresh.online.needHeld).toBe(0);
      expect(fresh.games.view().suspended).toHaveLength(1);
      void peerSide;
    }
  });
  it('a running record whose contact is gone (`contactId` null) is no suspended game: resume() rejects, nothing is loaded, and it is not listed (spec "Storage": "Keep the games" ends a running game)', async () => {
    const { fresh } = await reloaded('host');
    const rec = [...fresh.store.games.values()][0]!;
    fresh.store.games.set(rec.id, { ...rec, seats: [rec.seats[0]!, { kind: 'contact', contactId: null, label: 'Ada' }], contactIds: [] });
    await expect(fresh.games.resume(rec.id)).rejects.toThrow('no suspended game');
    expect(fresh.games.view().game).toBeNull();
  });
  it('"End game" on a suspended game of the guest (seat 1) sends END left with the guest\'s own seat as `by`, and the record ends as left', async () => {
    const { r, fresh } = await reloaded('guest');
    const rec = [...fresh.store.games.values()][0]!;
    await fresh.games.leave(rec.id);
    await settle();
    expect(sentOfType(fresh, 'end')).toMatchObject([{ kind: 'left', by: 1 }]);
    expect([...fresh.store.games.values()][0]).toMatchObject({ status: 'over', end: { reason: 'left' } });
    void r;
  });
  it('resume() loads the stored history; the host makes one attempt, the guest sends RETRY', async () => {
    const host = await reloaded('host');
    const key = [...host.fresh.store.games.keys()][0]!;
    host.fresh.online.peerReachable = true;
    const base = host.fresh.online.probes.length;
    await host.fresh.games.resume(key);
    await settle();
    expect(host.fresh.controller.state.history).toEqual(host.r.a.controller.state.history);
    expect(host.fresh.controller.state.seats).toEqual(['human', 'remote']);
    expect(host.fresh.online.probes.length).toBe(base + 1);
    expect(host.fresh.online.needHeld).toBe(1);
    expect(sentOfType(host.fresh, 'start').length).toBeGreaterThanOrEqual(1);
    const guest = await reloaded('guest');
    const gkey = [...guest.fresh.store.games.keys()][0]!;
    await guest.fresh.games.resume(gkey);
    await settle();
    expect(guest.fresh.controller.state.history).toEqual(guest.r.b.controller.state.history);
    expect(sentOfType(guest.fresh, 'retry')).toHaveLength(1);
    expect(guest.fresh.online.probes).toHaveLength(0);
    expect(guest.fresh.online.connects).toHaveLength(0);
  });
  it('a resumed game reaches playing again with the peer', async () => {
    const { r, fresh, old } = await reloaded('host');
    await fresh.games.resume([...fresh.store.games.keys()][0]!);
    await r.clock.advance(1_000);
    expect(gv(fresh)).toMatchObject({ phase: 'playing' });
    expect(gv(old === r.a ? r.b : r.a)).toMatchObject({ phase: 'playing' });
  });
  it('an illegal stored history ends the resumed game as local-error', async () => {
    const { fresh } = await reloaded('host');
    const key = [...fresh.store.games.keys()][0]!;
    fresh.store.games.get(key)!.moves = 'AAAA';
    await fresh.games.resume(key).catch(() => undefined);
    expect(fresh.games.view().game).toMatchObject({ phase: 'over', reason: 'local-error' });
  });
  it('leave(gameId) ends a suspended game as left, and tells the peer by END', async () => {
    const { fresh } = await reloaded('host');
    const key = [...fresh.store.games.keys()][0]!;
    await fresh.games.leave(key);
    expect(fresh.store.games.get(key)).toMatchObject({ status: 'over', end: { reason: 'left' } });
    expect(sentOfType(fresh, 'end')).toMatchObject([{ kind: 'left' }]);
    expect(fresh.games.view().suspended).toHaveLength(0);
  });
  it('a challenge or an answer ends a suspended game as left first (rule 6)', async () => {
    const { fresh } = await reloaded('host');
    const key = [...fresh.store.games.keys()][0]!;
    fresh.online.peerReachable = true;
    expect(await fresh.games.challenge({ variant: CLOSED4, seats: twoSeats(fresh.peer, 0), start: [] })).toBe('sent');
    expect(fresh.store.games.get(key)).toMatchObject({ status: 'over', end: { reason: 'left' } });
  });
});

describe('play directly this time and try later (criterion 26)', () => {
  it('"Try later" during starting sends CANCEL start-failed and ends as not-started/cancelled; during waiting it turns auto off', async () => {
    const r = await makeRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: [] });
    await settle();
    r.a.online.peerReachable = false;
    await r.b.games.answer(r.b.peer, true);
    await settle();
    expect(phaseOf(r.a)).toBe('starting');
    r.a.games.relayChoice('try-later');
    await settle();
    expect(sentOfType(r.a, 'cancel')).toMatchObject([{ reason: 'start-failed' }]);
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'cancelled' });
    const s = await startScripted(0);
    s.link.initiator.set({ kind: 'failed', cause: 'relay-unavailable', relayLine: 'A' });
    await settle();
    s.a.games.relayChoice('try-later');
    expect(gv(s.a)).toMatchObject({ phase: 'waiting-for-opponent', auto: false, relayBusy: null });
  });
  it('"Play directly this time" on the host connects with directOnce; on the guest it sends RETRY and every later expectOffer has directOnce', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    lastLink(r.a).fail('relay-unavailable', 'A');
    await settle();
    expect(gv(r.a)).toMatchObject({ relayBusy: 'A', auto: false });
    r.a.games.relayChoice('direct-once');
    await r.clock.advance(100);
    expect(r.a.online.connects.at(-1)!.directOnce).toBe(true);
    expect(gv(r.a)).toMatchObject({ phase: 'playing' });
    lastLink(r.a).drop();
    await r.clock.advance(100);
    expect(r.a.online.connects.at(-1)!.directOnce).toBe(true);
    // the guest's side
    const q = await makeRig();
    await startGame(q, 0);
    lastLink(q.a).fail('relay-unavailable', 'A');
    await settle();
    expect(gv(q.b)).toMatchObject({ phase: 'waiting-for-opponent' });
    const retries = sentOfType(q.b, 'retry').length;
    q.b.games.relayChoice('direct-once');
    await q.clock.advance(100);
    expect(sentOfType(q.b, 'retry').length).toBe(retries + 1);
    expect(q.b.online.expects.at(-1)!.directOnce).toBe(true);
  });
});

// `relayOnly` of the view says whether the other player can have received this side's address in this game: true only while every session of the game was relay-only.
// Oracle: ADR 0007, "Controls", row "Hide my IP address from other players" (a hidden address is sent to nobody; "Play directly this time" sends it for that game).
// Contribution: the game view's `relayOnly` across a reconnect, a switch of the setting and `directOnce`.
describe('whether every session of the game was relay-only', () => {
  it('true on the side that hides from the start, also after a reconnect; false on the side that does not hide', async () => {
    const r = await makeRig();
    r.a.online.hidden = true;
    await startGame(r, 0);
    expect(gv(r.a)).toMatchObject({ phase: 'playing', relayOnly: true });
    expect(gv(r.b)).toMatchObject({ phase: 'playing', relayOnly: false });
    lastLink(r.a).drop();
    await r.clock.advance(100);
    expect(gv(r.a)).toMatchObject({ phase: 'playing', relayOnly: true });
  });
  it('hiding switched on after the game started: false, also with the relay-only session of the next reconnect', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    r.a.online.hidden = true;
    lastLink(r.a).drop();
    await r.clock.advance(100);
    expect(lastLink(r.a).initiator.relayOnly, 'the new session is relay-only').toBe(true);
    expect(gv(r.a)).toMatchObject({ phase: 'playing', relayOnly: false });
  });
  it('"Play directly this time": false on the side that chose it', async () => {
    const r = await makeRig();
    r.a.online.hidden = true;
    await startGame(r, 0);
    lastLink(r.a).fail('relay-unavailable', 'A');
    await settle();
    r.a.games.relayChoice('direct-once');
    await r.clock.advance(100);
    expect(gv(r.a)).toMatchObject({ phase: 'playing', relayOnly: false });
  });
});

// Oracle: the same ADR 0007 row. `relayOnly` is kept in memory only, so after a reload nobody knows what the earlier sessions sent: a restored game never claims it.
// Contribution: `resume` of a game of two people (the sentence online.relay.notice.hidden after a reload).
describe('a restored game never says relay-only', () => {
  it.each(['host', 'guest'] as const)('%s: the address went out before the reload, the sessions after it are relay-only', async (role) => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(10);
    const old = role === 'host' ? r.a : r.b;
    old.games.shutdown();
    lastLink(r.a).drop();
    old.online.hidden = true;
    const fresh = await makeSide(old.label, old.online, old.store, r.clock, 9);
    await fresh.games.resume([...fresh.store.games.keys()][0]!);
    await r.clock.advance(30_000);
    if (role === 'host') expect(lastLink(r.a).initiator.relayOnly, 'the new session is relay-only').toBe(true);
    else expect(lastLink(r.a).responder.relayOnly, 'the new session is relay-only').toBe(true);
    expect(gv(fresh)).toMatchObject({ phase: 'playing', relayOnly: false });
  });
});

describe('the follower tab and a lost leadership (criterion 29)', () => {
  it('in a follower tab the instance sends nothing and rejects challenge, answer, playLocal and resume', async () => {
    const r = await makeRig();
    r.a.online.setConnection({ kind: 'follower' });
    await settle();
    expect(r.a.games.view().active).toBe(false);
    await expect(r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: [] })).rejects.toThrow();
    await expect(r.a.games.answer(r.a.peer, true)).rejects.toThrow();
    await expect(r.a.games.playLocal(1)).rejects.toThrow();
    await expect(r.a.games.resume('x')).rejects.toThrow();
    r.a.games.reconnect();
    r.a.games.cancelChallenge();
    await r.a.games.leave();
    expect(r.a.online.networkCalls).toBe(0);
    expect(r.a.online.needHeld).toBe(0);
  });
  it('the former leader\'s loaded game stops; the new leader lists it as suspended', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(10);
    const base = r.a.online.networkCalls;
    r.a.online.setConnection({ kind: 'follower' });
    await settle();
    expect(r.a.games.view()).toMatchObject({ active: false, game: null });
    expect(r.a.online.needHeld).toBe(0);
    await r.clock.advance(600_000);
    expect(r.a.online.networkCalls).toBe(base);
    expect([...r.a.store.games.values()][0]).toMatchObject({ status: 'running' });
    // the tab becomes leader again (or another tab with the same store): the game is listed as suspended
    r.a.online.setConnection({ kind: 'online' });
    await settle();
    expect(r.a.games.view()).toMatchObject({ active: true, game: null, suspended: [{ contactId: r.a.peer }] });
  });
});

describe('shutdown', () => {
  it('stops timers and releases the need; the game is not ended by it', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    r.a.games.shutdown();
    expect(r.a.online.needHeld).toBe(0);
    expect([...r.a.store.games.values()][0]).toMatchObject({ status: 'running' });
  });
});
