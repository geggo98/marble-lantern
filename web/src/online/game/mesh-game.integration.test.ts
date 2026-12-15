/**
 * Criterion 30 of docs/plans/2026-12-14-online-help-and-three-players.spec.md ("Integration: three P5 instances over three P4 instances play a game of three to an outcome;
 * the three histories, levels and outcomes are equal"), and criterion 29 at the integration layer for one drop of every session, at the layer of its "Testing strategy": three
 * P5 instances (`createOnlineGames`) over three REAL P4 instances (`createOnline`, with real WebCrypto sealing) on P4's fake signalling server and fake peer connections
 * (`transport/testing/`). The app's `GameController` of each side runs on the fake engine; each side plays the first legal move of its position when its seat is on turn.
 *
 * Oracle (no expected value comes from the code under test):
 *   - the spec, "Moves and ACKs with two peers" and "Ending a three-player game": every move goes to both co-players, a board outcome ends the game for all three with END
 *     `finished`, and every side reaches `over` with reason `board`; a game of three has the turn order seat 0, 1, 2, ... (from the rules of the game);
 *   - the rules of the game: a game of three players on 4 rows ends at the latest at `moveLimit` plies (300; `src/game/variant.ts`), whatever the engine;
 *   - the spec, "A player drops" and "Sessions and reconnect": after a drop the sessions are rebuilt, the SYNC settles the state, and a game with a drop ends exactly like one without;
 *   - the Dafny model docs/verification/online-mesh: `P1_Settled` and `P2_Validity` (every move is the move of its seat's owner, a game without help carries the level 0).
 *   - the spec, "A player drops" (the table), Part E ("Resume") and criterion 29 (with the link to guest B lost, the host and guest A play until B's seat is on turn; both views are
 *     `waiting-for-opponent` for B only; after B's resume all three histories are equal; with the host gone, the guests play until the host's seat is on turn): a dropped player is a
 *     page that died, so its P4 instance stops and its connections end, and it comes back as a new page on its stored state: a new P4 instance and a new P5 instance that resumes the
 *     stored game. Dafny model, `Crash` of Mesh.dfy: a side that crashes keeps its stored history and `pendingHelp`.
 * Contribution: none of the unit-tested branches; the file shows that three runners and three sessions agree on the wire: the framing of MOVE, ACK and END through the real
 * session, the held move and the SYNC window under real ordering, and the end of all three sides with the same outcome.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { moveLimit } from '../../game/variant';
import { generateIdentity } from '../crypto/identity.ts';
import type { Identity } from '../crypto/identity.ts';
import { createOnline } from '../transport/index.ts';
import type { OnlineCore } from '../transport/index.ts';
import { FakeNet } from '../transport/testing/fake-peer.ts';
import type { FakePeer } from '../transport/testing/fake-peer.ts';
import { until } from '../transport/testing/fake-clock.ts';
import { FakeBrowser } from '../transport/testing/fake-tabs.ts';
import { DEFAULT_SETTINGS, FakeStore } from '../transport/testing/fake-store.ts';
import { b64, world } from '../transport/testing/helpers.ts';
import { IDENTITY_A, IDENTITY_B, contactOf } from '../transport/testing/node.ts';
import { MemoryStore } from './testing/fakes.ts';
import { encodeMoves as encodeMovesOf } from '../../app/game-url';
import { CLOSED4, firstLegal, makeSide } from './testing/rig.ts';
import type { Side } from './testing/rig.ts';
import type { GameView, SeatChoice } from './types.ts';

const URL = 'wss://signal.example.test/v2/ws';
/** The third installation has a fresh identity (the production generator); the contact IDs are the base64url of the fingerprints. */
const ids = { A: b64(IDENTITY_A.fp), B: b64(IDENTITY_B.fp), C: '' };

interface Trio {
  w: ReturnType<typeof world>;
  net: FakeNet;
  sides: [Side, Side, Side];
  cores: OnlineCore[];
  /** What survives a page: the stores of P4 and of P5 of each side. */
  fstores: FakeStore[];
  mems: MemoryStore[];
  /** The side whose P4 instance created each peer connection. */
  owner: Map<FakePeer, number>;
  peersOf(i: number): FakeNet['peers'];
  drive(done: () => boolean, limit?: number): Promise<void>;
}

const open: Trio[] = [];
afterEach(() => {
  for (const t of open.splice(0)) {
    for (const s of t.sides) s.games.shutdown();
    for (const c of t.cores) c.shutdown();
  }
});

/** Three installations that are contacts of each other, all online, each with a P5 instance on its P4 instance. */
async function trio(): Promise<Trio> {
  const w = world();
  const net = new FakeNet(w.clock);
  const identityC: Identity = await generateIdentity();
  ids.C = b64(identityC.fp);
  const identities = { A: IDENTITY_A, B: IDENTITY_B, C: identityC };
  const names = ['A', 'B', 'C'] as const;
  const cores: OnlineCore[] = [];
  const sides: Side[] = [];
  const fstores: FakeStore[] = [];
  const mems: MemoryStore[] = [];
  const owner = new Map<FakePeer, number>();
  const peersOf = (i: number): FakeNet['peers'] => (config) => {
    const pc = net.peers(config);
    owner.set(pc, i);
    return pc;
  };
  for (const [i, n] of names.entries()) {
    const store = new FakeStore(identities[n]);
    store.contactList = names.filter((m) => m !== n).map((m) => contactOf(identities[m]));
    store.settingsValue = { ...DEFAULT_SETTINGS };
    fstores.push(store);
    const core = await createOnline({ store, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: peersOf(i), tabs: new FakeBrowser().tab() });
    cores.push(core);
    const mem = new MemoryStore(identities[n].fp, names.filter((m) => m !== n).map((m) => ({ id: ids[m], fp: identities[m].fp })));
    mems.push(mem);
    sides.push(await makeSide((i === 0 ? 'A' : 'B') as 'A' | 'B', core as never, mem, w.clock as never, i + 1));
  }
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
  const t: Trio = { w, net, sides: sides as [Side, Side, Side], cores, fstores, mems, owner, peersOf, drive };
  open.push(t);
  await w.clock.advance(3001);
  await until('all online', () => cores.every((c, i) => names.filter((m) => m !== names[i]).every((m) => c.state().contacts[ids[m]] === 'online')), 20_000);
  return t;
}

const gv = (s: Side): GameView | null => s.games.view().game;
const phase = (s: Side): string | null => gv(s)?.phase ?? null;

const seats = (): SeatChoice[] => [{ kind: 'me' }, { kind: 'contact', contactId: ids.B }, { kind: 'contact', contactId: ids.C }];

/** A hosts (seat 0), B sits on seat 1 and C on seat 2; both accept; all three reach `playing`. */
async function startGame(t: Trio): Promise<void> {
  const [a, b, c] = t.sides;
  expect(await a.games.challenge({ variant: CLOSED4, seats: seats(), start: [] })).toBe('sent');
  await t.drive(() => b.games.view().incoming.length === 1 && c.games.view().incoming.length === 1);
  await b.games.answer(ids.A, true);
  await c.games.answer(ids.A, true);
  await t.drive(() => t.sides.every((s) => phase(s) === 'playing'), 1_200);
  expect(t.sides.map(phase)).toEqual(['playing', 'playing', 'playing']);
}

const ended = (t: Trio): boolean => t.sides.every((s) => phase(s) === 'over');
const turnOf = (s: Side): boolean => (phase(s) === 'playing' || phase(s) === 'waiting-for-opponent') && (gv(s) as { turn?: unknown }).turn === 'local';

/** Each side plays the first legal move of its position whenever its seat is on turn. Stops at an outcome or after `maxSteps` moves. */
async function playOn(t: Trio, stop: () => boolean, maxSteps: number): Promise<void> {
  for (let i = 0; i < maxSteps && !stop(); i++) {
    const mover = t.sides.find((s) => phase(s) === 'playing' && turnOf(s));
    if (!mover) {
      await t.drive(() => t.sides.some((s) => phase(s) === 'playing' && turnOf(s)) || stop(), 40);
      continue;
    }
    const before = mover.controller.state.history.length;
    await mover.games.playLocal(firstLegal(mover));
    await t.drive(() => t.sides.every((s) => s.controller.state.history.length > before) || stop(), 60);
  }
}

function expectEqualSides(t: Trio): void {
  const [a, b, c] = t.sides;
  const h = a.controller.state.history;
  expect([...b.controller.state.history]).toEqual([...h]);
  expect([...c.controller.state.history]).toEqual([...h]);
  expect(gv(b)!.levels).toEqual(gv(a)!.levels);
  expect(gv(c)!.levels).toEqual(gv(a)!.levels);
  expect(b.controller.state.outcome).toEqual(a.controller.state.outcome);
  expect(c.controller.state.outcome).toEqual(a.controller.state.outcome);
  expect(gv(a)!.levels).toEqual(h.map(() => 0)); // a game without help: every move carries the level 0
}

describe('criterion 30: three P5 instances over three P4 instances, a game of three played to an outcome', () => {
  it('host and two guests play from the start to a board outcome; histories, levels and outcomes are equal, and all three end as `board`', async () => {
    const t = await trio();
    await startGame(t);
    await playOn(t, () => ended(t), 1_200);
    expect(ended(t)).toBe(true);
    const n = t.sides[0].controller.state.history.length;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(moveLimit(t.sides[0].controller.state.variant));
    expect(t.sides[0].controller.state.outcome).not.toBeNull();
    expectEqualSides(t);
    expect(t.sides.map((s) => (gv(s) as { reason?: string }).reason)).toEqual(['board', 'board', 'board']);
  }, 170_000);

  it('with every session dropped in the middle (criterion 29, integration): the sessions are rebuilt, the SYNCs settle, and the game ends like one without a drop', async () => {
    const t = await trio();
    await startGame(t);
    await playOn(t, () => t.sides[0].controller.state.history.length >= 12 || ended(t), 80);
    const lengthBefore = t.sides[0].controller.state.history.length;
    expect(lengthBefore).toBeGreaterThanOrEqual(12);
    const connectionsBefore = t.net.pcs.length;
    for (const pc of t.net.pcs) pc.channel?.close();
    await t.drive(() => t.sides.every((s) => phase(s) === 'waiting-for-opponent') || t.net.pcs.length > connectionsBefore, 20);
    await t.drive(() => t.net.pcs.length > connectionsBefore && t.sides.every((s) => phase(s) === 'playing'), 1_500);
    expect(t.net.pcs.length).toBeGreaterThan(connectionsBefore);
    expect(t.sides.map(phase)).toEqual(['playing', 'playing', 'playing']);
    expect(t.sides[1].controller.state.history.length).toBe(lengthBefore);
    await playOn(t, () => ended(t), 1_200);
    expect(ended(t)).toBe(true);
    expectEqualSides(t);
  }, 175_000);
});

/** The page of side `i` dies: its P5 and P4 instances stop, and every connection of it ends. What the stores hold stays. */
async function kill(t: Trio, i: number): Promise<void> {
  t.sides[i]!.games.shutdown();
  t.cores[i]!.shutdown();
  for (const pc of t.net.pcs) if (t.owner.get(pc) === i) pc.channel?.close();
}

/** The page of side `i` opens again on its stores: a new P4 instance that goes online, a new P5 instance, and "Resume" of the one stored game that is running. */
async function reopenAndResume(t: Trio, i: number): Promise<void> {
  const names = ['A', 'B', 'C'] as const;
  const core = await createOnline({ store: t.fstores[i]!, signalUrl: URL, clock: t.w.clock, sockets: t.w.server.sockets, peers: t.peersOf(i), tabs: new FakeBrowser().tab() });
  t.cores[i] = core;
  const side = await makeSide((i === 0 ? 'A' : 'B') as 'A' | 'B', core as never, t.mems[i]!, t.w.clock as never, 20 + i);
  t.sides[i] = side;
  await t.drive(() => names.filter((m) => m !== names[i]).every((m) => core.state().contacts[ids[m]] === 'online'), 300); // "Go online"
  const running = (await side.games.listGames()).filter((g) => g.status === 'running');
  expect(running).toHaveLength(1); // the restarted page finds the stored game
  await side.games.resume(running[0]!.id);
}

/** The side on seat `seat` plays its first legal move, and every live side that is not `except` has it on its board. */
async function playSeat(t: Trio, seat: number, live: number[]): Promise<void> {
  const mover = t.sides[seat]!;
  const before = mover.controller.state.history.length;
  await mover.games.playLocal(firstLegal(mover));
  await t.drive(() => live.every((i) => t.sides[i]!.controller.state.history.length > before), 60);
}

const linksOf = (s: Side): [number, string][] => (gv(s) as { links: { seat: number; phase: string }[] }).links.map((l) => [l.seat, l.phase]);
const stored = (t: Trio, i: number): string[] => [...t.mems[i]!.games.values()].map((g) => g.moves);

describe('criterion 29: a player drops and returns, three P5 instances over three P4 instances, real stores', () => {
  it('with guest B gone: the host and guest A play until B\'s seat is on turn, both views wait for B only, and after B\'s resume all three histories are equal', async () => {
    const t = await trio();
    await startGame(t);
    const [a, b, c] = t.sides;
    await playSeat(t, 0, [0, 1, 2]);
    await playSeat(t, 1, [0, 1, 2]);
    const bAtDeath = [...b.controller.state.history];
    expect(bAtDeath).toHaveLength(2);
    await kill(t, 1);
    await t.drive(() => [a, c].every((s) => phase(s) === 'waiting-for-opponent'), 200);
    // seat 2 is on turn: C plays; then seat 0: A plays; B's seat (1) is next, so nobody can move
    await playSeat(t, 2, [0, 2]);
    await playSeat(t, 0, [0, 2]);
    const h = [...a.controller.state.history];
    expect(h).toHaveLength(4);
    expect([...c.controller.state.history]).toEqual(h);
    expect([phase(a), phase(c)]).toEqual(['waiting-for-opponent', 'waiting-for-opponent']);
    // the views wait for B only: the host's link to B (seat 1) is down, its link to C plays; for C the link to the host plays and the link to B is down
    expect(linksOf(a)).toEqual([[1, 'down'], [2, 'playing']]);
    expect(linksOf(c)).toEqual([[0, 'playing'], [1, 'down']]);
    await t.drive(() => false, 60); // 6 s: the game does not end by itself, and no AI takes over
    expect([phase(a), phase(c)]).toEqual(['waiting-for-opponent', 'waiting-for-opponent']);
    expect(a.controller.state.history).toHaveLength(4);
    expect(stored(t, 1)).toEqual([encodeMovesOf(bAtDeath)]); // B's store holds the two moves that B saw
    // B's page opens again and resumes
    await reopenAndResume(t, 1);
    await t.drive(() => t.sides.every((s) => phase(s) === 'playing'), 1_500);
    expect(t.sides.map(phase)).toEqual(['playing', 'playing', 'playing']);
    expect(t.sides.map((s) => [...s.controller.state.history])).toEqual([h, h, h]);
    expect(gv(t.sides[1])!.levels).toEqual(gv(a)!.levels);
    // and the game goes on from B's seat
    await playSeat(t, 1, [0, 1, 2]);
    expect(t.sides.map((s) => s.controller.state.history.length)).toEqual([5, 5, 5]);
  }, 170_000);

  it('with the host gone: the guests play until the host\'s seat is on turn and wait for it; after the host\'s resume all three histories are equal', async () => {
    const t = await trio();
    await startGame(t);
    const [a, b, c] = t.sides;
    await playSeat(t, 0, [0, 1, 2]);
    await kill(t, 0);
    await t.drive(() => [b, c].every((s) => phase(s) === 'waiting-for-opponent'), 200);
    await playSeat(t, 1, [1, 2]);
    await playSeat(t, 2, [1, 2]);
    const h = [...b.controller.state.history];
    expect(h).toHaveLength(3);
    expect([...c.controller.state.history]).toEqual(h);
    // the host's seat (0) is on turn: B's link to the host is down and its link to C plays, and the other way round for C
    expect(linksOf(b)).toEqual([[0, 'down'], [2, 'playing']]);
    expect(linksOf(c)).toEqual([[0, 'down'], [1, 'playing']]);
    await t.drive(() => false, 60);
    expect([phase(b), phase(c)]).toEqual(['waiting-for-opponent', 'waiting-for-opponent']);
    expect(stored(t, 0)).toHaveLength(1);
    await reopenAndResume(t, 0);
    await t.drive(() => t.sides.every((s) => phase(s) === 'playing'), 1_500);
    expect(t.sides.map(phase)).toEqual(['playing', 'playing', 'playing']);
    expect(t.sides.map((s) => [...s.controller.state.history])).toEqual([h, h, h]);
    await playSeat(t, 0, [0, 1, 2]);
    expect(t.sides.map((s) => s.controller.state.history.length)).toEqual([4, 4, 4]);
  }, 170_000);
});
