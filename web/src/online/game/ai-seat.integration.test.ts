/**
 * Criterion 20 of docs/plans/2026-12-14-online-help-and-three-players.spec.md ("Integration: two P5 instances, a game of three with the AI seat, play to an
 * outcome; both histories and levels are equal"), at the integration layer of its "Testing strategy": two P5 instances (`createOnlineGames`) over two REAL P4
 * instances (`createOnline`, with real WebCrypto sealing) on P4's fake signalling server and fake peer connections (`transport/testing/`). The app's
 * `GameController` runs on the fake engine; the AI seat is the host's `chooseMove` (the first legal move of the position, from the engine).
 *
 * Oracle (no expected value comes from the code under test):
 *   - the spec's "Part C: the AI seat" and "Game messages": the AI's moves are played by the host's app, and every AI ply carries the level `ai` (2), every other
 *     ply of a game without help the level 0; both sides hold the same history and the same levels;
 *   - the P5 spec (2026-12-10-online-game.spec.md), "Sessions and reconnect": after a drop the session is rebuilt and the SYNC settles the histories, so a game
 *     with one dropped and resumed session ends exactly like one without;
 *   - the rules of the game: a game of three players on 4 rows ends at the latest after `moveLimit` plies (300; `src/game/variant.ts`), whatever the engine;
 *   - the Dafny model `docs/verification/online-mesh` (README, table of proved properties): `P1_Settled` (`SessionTheorems.dfy`: two ends that both play, with nothing in
 *     flight, hold the same history; without a mesh they are equal) and `P2_Validity` (`MeshTheorems.dfy`: the moves of the AI seat were made by the host and carry `ai`)
 *     are what the assertions on histories and levels restate.
 *     The turn order (seat 0, 1, 2, ...) comes from the rules of the game, not from the code: the plies of the AI seat are `i % 3 === aiSeat`.
 * Contribution: none of the unit-tested branches; the file shows that the runner (P5) and the session (P4) agree on the wire: the framing of the messages through
 * the real session, the ACK queue with the AI's moves, the SYNC after a rebuilt session, and the END of both sides.
 */
import { describe, expect, it, afterEach } from 'vitest';
import { moveLimit } from '../../game/variant';
import { createOnline } from '../transport/index.ts';
import type { OnlineCore } from '../transport/index.ts';
import { FakeNet } from '../transport/testing/fake-peer.ts';
import { until } from '../transport/testing/fake-clock.ts';
import { FakeBrowser } from '../transport/testing/fake-tabs.ts';
import { DEFAULT_SETTINGS, FakeStore } from '../transport/testing/fake-store.ts';
import { b64, world } from '../transport/testing/helpers.ts';
import { IDENTITY_A, IDENTITY_B, contactOf } from '../transport/testing/node.ts';
import { MemoryStore } from './testing/fakes.ts';
import { CLOSED4, aiSeats, firstLegal, makeSide } from './testing/rig.ts';
import type { Side } from './testing/rig.ts';
import type { GameView } from './types.ts';

const URL = 'wss://signal.example.test/v2/ws';
const idA = b64(IDENTITY_A.fp);
const idB = b64(IDENTITY_B.fp);

interface Pair {
  w: ReturnType<typeof world>;
  net: FakeNet;
  a: Side;
  b: Side;
  onA: OnlineCore;
  onB: OnlineCore;
  /** Advances the fake time in steps of 100 ms, lets the crypto settle and opens every pair of peer connections that is linked, until `done`. */
  drive(done: () => boolean, limit?: number): Promise<void>;
}

const open: Pair[] = [];
afterEach(() => {
  for (const p of open.splice(0)) {
    p.a.games.shutdown();
    p.b.games.shutdown();
    p.onA.shutdown();
    p.onB.shutdown();
  }
});

/** Two installations that know each other, both online, each with a P5 instance on its P4 instance. */
async function pair(): Promise<Pair> {
  const w = world();
  const net = new FakeNet(w.clock);
  const storeA = new FakeStore(IDENTITY_A);
  const storeB = new FakeStore(IDENTITY_B);
  storeA.contactList = [contactOf(IDENTITY_B)];
  storeB.contactList = [contactOf(IDENTITY_A)];
  storeA.settingsValue = { ...DEFAULT_SETTINGS };
  storeB.settingsValue = { ...DEFAULT_SETTINGS };
  const make = (store: FakeStore): Promise<OnlineCore> => createOnline({ store, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: net.peers, tabs: new FakeBrowser().tab() });
  const onA = await make(storeA);
  const onB = await make(storeB);
  const memA = new MemoryStore(IDENTITY_A.fp, [{ id: idB, fp: IDENTITY_B.fp }]);
  const memB = new MemoryStore(IDENTITY_B.fp, [{ id: idA, fp: IDENTITY_A.fp }]);
  const a = await makeSide('A', onA as never, memA, w.clock as never, 1);
  const b = await makeSide('B', onB as never, memB, w.clock as never, 2);
  a.peer = idB;
  b.peer = idA;
  const established = new Set<number>();
  const drive = async (done: () => boolean, limit = 400): Promise<void> => {
    for (let i = 0; i < limit && !done(); i++) {
      await w.clock.advance(100);
      for (let k = 0; k < 4; k++) await new Promise<void>((r) => setImmediate(r)); // the real WebCrypto of the sessions runs outside the fake clock
      for (const pc of net.pcs) {
        const other = net.partnerOf(pc);
        if (!established.has(pc.id) && other && pc.channel && other.channel && pc.channel.readyState === 'connecting' && pc.remoteDescriptions.length > 0 && other.remoteDescriptions.length > 0) {
          established.add(pc.id);
          established.add(other.id);
          await net.establish(pc);
        }
      }
    }
  };
  const p: Pair = { w, net, a, b, onA, onB, drive };
  open.push(p);
  await w.clock.advance(3001);
  await until('both online', () => onA.state().contacts[idB] === 'online' && onB.state().contacts[idA] === 'online', 15_000);
  return p;
}

const gv = (s: Side): GameView | null => s.games.view().game;
const phase = (s: Side): string | null => gv(s)?.phase ?? null;

/** A hosts the game of three (host seat 0, guest B on seat 1, AI on seat 2); B accepts; both reach `playing`. */
async function startGame(p: Pair): Promise<void> {
  expect(await p.a.games.challenge({ variant: CLOSED4, seats: aiSeats(idB, 0, 1, 2), start: [] })).toBe('sent');
  await p.drive(() => p.b.games.view().incoming.length === 1);
  expect(p.b.games.view().incoming).toHaveLength(1);
  await p.b.games.answer(idA, true);
  await p.drive(() => phase(p.a) === 'playing' && phase(p.b) === 'playing');
  expect([phase(p.a), phase(p.b)]).toEqual(['playing', 'playing']);
}

/** Each side plays the first legal move whenever its own seat is on turn; the AI's moves come from the host. Stops at an outcome or after `maxSteps` moves. */
async function playOn(p: Pair, until_: () => boolean, maxSteps: number): Promise<void> {
  for (let i = 0; i < maxSteps && !until_(); i++) {
    const hostTurn = phase(p.a) === 'playing' && (gv(p.a) as { turn: unknown }).turn === 'local';
    const guestTurn = phase(p.b) === 'playing' && (gv(p.b) as { turn: unknown }).turn === 'local';
    if (hostTurn) await p.a.games.playLocal(firstLegal(p.a));
    else if (guestTurn) await p.b.games.playLocal(firstLegal(p.b));
    const before = p.a.controller.state.history.length;
    await p.drive(() => p.a.controller.state.history.length > before || until_(), 60);
  }
}

const ended = (p: Pair): boolean => phase(p.a) === 'over' && phase(p.b) === 'over';

function expectEqualSides(p: Pair): void {
  const ha = p.a.controller.state.history;
  const hb = p.b.controller.state.history;
  expect(hb).toEqual(ha);
  expect(gv(p.b)!.levels).toEqual(gv(p.a)!.levels);
  expect(p.b.controller.state.outcome).toEqual(p.a.controller.state.outcome);
  const levels = gv(p.a)!.levels;
  expect(levels).toHaveLength(ha.length);
  // the AI is on seat 2 and moves at plies 2, 5, 8, ... with the level ai (2); every other ply of a game without help has the level 0
  expect(levels.map((l, i) => (i % 3 === 2 ? l === 2 : l === 0)).filter((ok) => !ok)).toEqual([]);
}

describe('criterion 20: two P5 instances over two P4 instances, a game of three with the AI seat, played to an outcome', () => {
  it('without a drop: host, guest and the host\'s AI play from the start to an outcome; histories, levels and outcomes are equal on both sides', async () => {
    const p = await pair();
    await startGame(p);
    await playOn(p, () => ended(p), 1_200);
    expect(ended(p)).toBe(true);
    const n = p.a.controller.state.history.length;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(moveLimit(p.a.controller.state.variant)); // an outcome comes at the latest at the move limit
    expect(p.a.controller.state.outcome).not.toBeNull();
    expectEqualSides(p);
    // the AI moved for exactly the plies of its seat
    expect(p.a.chooseMove).toHaveBeenCalledTimes(Math.floor(n / 3));
  }, 120_000);

  /**
   * Plays 30 plies or more up to a point where the guest is on turn, then makes one side's messages vanish, lets the sides move on (`inFlight`), drops the link and
   * checks that the new session settles it. `lost` names whose messages vanish: the guest's (the host misses the guest's move) or the host's (the guest misses the
   * AI's move and the host's own).
   */
  async function dropAndResume(lost: 'guest' | 'host', opts: { holdAiAfterResume?: boolean } = {}): Promise<Pair> {
    const p = await pair();
    await startGame(p);
    const guestOnTurn = (): boolean => phase(p.b) === 'playing' && (gv(p.b) as { turn: unknown }).turn === 'local';
    await playOn(p, () => p.a.controller.state.history.length >= 30 && guestOnTurn(), 200);
    expect(p.a.controller.state.history.length).toBeGreaterThanOrEqual(30);
    expect(guestOnTurn()).toBe(true);
    const sessionsBefore = p.net.pcs.length;
    const lengthBefore = p.a.controller.state.history.length;
    // the host connects, so the first peer connection is its own (the initiator's); the data channel of a side hands its messages to the other
    const hostPc = p.net.pcs[0]!;
    const guestPc = p.net.partnerOf(hostPc)!;
    (lost === 'guest' ? guestPc : hostPc).channel!.deliver = false;
    const guestMove = firstLegal(p.b);
    await p.b.games.playLocal(guestMove);
    if (lost === 'host') {
      // the host has the guest's move, the AI answers it, and the host moves; the guest hears nothing of the two
      await p.drive(() => p.a.controller.state.history.length === lengthBefore + 2, 40);
      await p.a.games.playLocal(firstLegal(p.a));
    }
    await p.drive(() => false, 5);
    const hostExtra = lost === 'guest' ? 0 : 3;
    expect(p.b.controller.state.history).toHaveLength(lengthBefore + 1);
    expect(p.a.controller.state.history).toHaveLength(lengthBefore + hostExtra); // the fault is in place: the two sides differ
    // the session drops: both data channels close (the transport reports `lost`; a drop never gives `over`)
    for (const pc of p.net.pcs) pc.channel?.close();
    // Forced interleaving: on the new session, every message that the host sends once its history holds the AI's answer to the guest's move waits on the wire, so the
    // check below sees the state that CPU load produced by chance: both sides play, the host has stored and sent the AI's ply, the guest has not received it yet.
    const held: Uint8Array[] = [];
    if (opts.holdAiAfterResume) {
      const establish = p.net.establish.bind(p.net);
      p.net.establish = async (pc, path) => {
        const newHostPc = p.net.pcs[sessionsBefore]; // the host connects again, so the first new peer connection is the host's
        if (newHostPc?.channel && (pc === newHostPc || p.net.partnerOf(pc) === newHostPc)) {
          newHostPc.channel.tamper = (data) => {
            if (p.a.controller.state.history.length < lengthBefore + 2) return [data];
            held.push(data);
            return [];
          };
        }
        return establish(pc, path);
      };
    }
    await p.drive(() => phase(p.a) === 'waiting-for-opponent' || p.net.pcs.length > sessionsBefore, 20);
    const wasWaiting = (s: Side): boolean => s.views.some((v) => v.game?.phase === 'waiting-for-opponent' && v.game.cause === 'lost');
    expect([wasWaiting(p.a), wasWaiting(p.b)]).toEqual([true, true]); // "lost never gives over: both sides wait" (P5 spec, "Sessions and reconnect")
    // the host builds a new session by itself (automatic attempts), the SYNC settles, and the game goes on
    await p.drive(() => p.net.pcs.length > sessionsBefore && phase(p.a) === 'playing' && phase(p.b) === 'playing', 600);
    expect(p.net.pcs.length).toBeGreaterThan(sessionsBefore);
    expect([phase(p.a), phase(p.b)]).toEqual(['playing', 'playing']);
    expect(p.a.controller.state.history[lengthBefore]).toBe(guestMove); // the guest's move is in both histories at its ply
    if (opts.holdAiAfterResume) {
      // the AI may not have answered yet when both sides play: wait for its ply (its MOVE is held), so the state below holds on every run
      await p.drive(() => p.a.controller.state.history.length >= lengthBefore + 2 && held.length > 0, 60);
      // the state of the flaky runs: the host is one ply ahead, the AI's, with the level ai; the guest lacks only that ply. The sync window allows it (help spec, Part C)
      expect(held.length).toBeGreaterThan(0);
      expect(p.a.controller.state.history).toHaveLength(lengthBefore + 2);
      expect(gv(p.a)!.levels[lengthBefore + 1]).toBe(2);
      expect(p.b.controller.state.history).toEqual(p.a.controller.state.history.slice(0, lengthBefore + 1));
      const to = p.net.partnerOf(p.net.pcs[sessionsBefore]!)!.channel!;
      p.net.pcs[sessionsBefore]!.channel!.tamper = null;
      for (const m of held.splice(0)) to.onmessage?.({ data: m.buffer.slice(m.byteOffset, m.byteOffset + m.byteLength) });
    }
    // `P1_Settled` claims equal histories for two ends that both play with nothing in flight: wait until the host's last MOVE has arrived (at most 10 s of fake time)
    await p.drive(() => phase(p.a) === 'playing' && phase(p.b) === 'playing' && p.b.controller.state.history.length === p.a.controller.state.history.length, 100);
    expect(p.b.controller.state.history).toEqual(p.a.controller.state.history);
    if (lost === 'host') expect(gv(p.b)!.levels[lengthBefore + 1]).toBe(2); // the guest took the AI's ply from the SYNC with its level, the ply after the guest's own
    expect(gv(p.b)!.levels).toEqual(gv(p.a)!.levels);
    await playOn(p, () => ended(p), 1_200);
    expect(ended(p)).toBe(true);
    expect(p.a.controller.state.history.length).toBeLessThanOrEqual(moveLimit(p.a.controller.state.variant));
    expectEqualSides(p);
    return p;
  }

  it('with one dropped and resumed session in the middle, the guest\'s move lost on the way to the host: the SYNC brings it, both sides end with equal histories and levels', async () => {
    await dropAndResume('guest');
  }, 180_000);

  // Regression pin of 2026-12-21: the test above failed in 4 of 43 runs under CPU load at the check that both histories are equal as soon as both sides play. Cause: after the
  // SYNC settles, the AI seat is on turn, and the host plays it at once; its MOVE was still on the wire when the check ran. Oracle: the help spec, "Part C: the AI seat", and
  // the sync window of "Moves and ACKs with two peers" (no AI move from the own SYNC to the peer's ACK, any time after it), and the Dafny model's `P1_Settled`
  // (`SessionTheorems.dfy`), which claims equal histories only for two ends that both play WITH NOTHING IN FLIGHT. The hold forces that state on every run.
  // Contribution: none of the unit-tested branches; it pins the test's own settling rule.
  it('with one dropped and resumed session, the guest\'s move lost and the AI\'s answer held on the wire after the resume: the AI\'s ply in flight is no divergence; once it arrives, both sides are equal', async () => {
    await dropAndResume('guest', { holdAiAfterResume: true });
  }, 180_000);

  it('with one dropped and resumed session in the middle, the AI\'s move and the host\'s move lost on the way to the guest: the SYNC brings both, with the level ai on the AI\'s ply', async () => {
    await dropAndResume('host');
  }, 180_000);
});
