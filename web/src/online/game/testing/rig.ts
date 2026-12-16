/**
 * The rig of the runner tests: two sides, each with the app's `GameController` on the fake engine, a `MemoryStore`, a `FakeOnline` and an
 * instance of P5, over one fake clock. Do not import it from production code.
 */
import { vi } from 'vitest';
import { WorkerEngine } from '../../../engines/client';
import type { Engine } from '../../../engines/engine';
import { FAKE_INFO, FakeEngineCore, FakeWorker } from '../../../engines/testing/fake-engine';
import { GameController } from '../../../game/game';
import type { Variant } from '../../../game/variant';
import { encodeMessage, encodeSignal, parseMessage, parseSignal } from '../codec';
import { createOnlineGames } from '../index';
import type { OnlineGames } from '../index';
import type { Ids } from '../ids';
import type { AppSignal, GameMessage, LevelCode, OnlineVariant, Seat, SeatChoice, StoredLevel } from '../types';
import { FakeClock, FakeOnline, MemoryStore, pairOnline, settle } from './fakes';
import type { Link } from './fakes';

export const CLOSED4: OnlineVariant = { jump: 'adjacent', rows: 4, camps: 'closed' };

/** The seats of a game of two that this side hosts at `hostSeat` against the contact `peer` (spec, "Phases and the view for three": `challenge({ variant, seats, start })`). */
export const twoSeats = (peer: string, hostSeat: 0 | 1): SeatChoice[] => (hostSeat === 0 ? [{ kind: 'me' }, { kind: 'contact', contactId: peer }] : [{ kind: 'contact', contactId: peer }, { kind: 'me' }]);

/** The seats of a game of three with the AI that this side hosts at `hostSeat`, the contact `peer` on `guestSeat` and the AI on the third seat. */
export function aiSeats(peer: string, hostSeat: Seat, guestSeat: Seat, strength = 2): SeatChoice[] {
  return [0, 1, 2].map((i): SeatChoice => (i === hostSeat ? { kind: 'me' } : i === guestSeat ? { kind: 'contact', contactId: peer } : { kind: 'ai', strength }));
}

export async function makeController(): Promise<{ controller: GameController; engine: WorkerEngine }> {
  const core = new FakeEngineCore(7);
  const engine = new WorkerEngine({ info: FAKE_INFO, assets: { engine: [], manifest: '', tableGz: '' }, createWorker: () => new FakeWorker(core, {}) });
  await engine.init();
  return { controller: new GameController({ engine: engine as Engine, nodes: [100, 100] }), engine };
}

/** Deterministic ids: game IDs 0x10 + seed, channel IDs 0xC0 + seed, session IDs 0x50 + seed with a counter in the last byte. */
export function seqIds(seed: number): Ids & { sessionIds: Uint8Array[]; gameIds: Uint8Array[]; channelIds: Uint8Array[] } {
  let g = 0;
  let c = 0;
  let s = 0;
  const sessionIds: Uint8Array[] = [];
  const gameIds: Uint8Array[] = [];
  const channelIds: Uint8Array[] = [];
  const make = (base: number, n: number): Uint8Array => Uint8Array.from({ length: 16 }, (_, i) => (i === 15 ? n : i === 0 ? base + seed : (base + seed + i * 7) & 255));
  return {
    sessionIds,
    gameIds,
    channelIds,
    newGameId: () => (gameIds[gameIds.length] = make(0x10, ++g)),
    newChannelId: () => (channelIds[channelIds.length] = make(0xc0, ++c)),
    newSessionId: () => (sessionIds[sessionIds.length] = make(0x50, ++s)),
  };
}

export interface Side {
  label: 'A' | 'B';
  online: FakeOnline;
  store: MemoryStore;
  controller: GameController;
  engine: WorkerEngine;
  games: OnlineGames;
  ids: ReturnType<typeof seqIds>;
  ensureVariant: ReturnType<typeof vi.fn<(v: Variant) => Promise<boolean>>>;
  checkPosition: ReturnType<typeof vi.fn<(v: Variant, moves: readonly number[]) => Promise<'playable' | 'illegal' | 'finished'>>>;
  chooseMove: ReturnType<typeof vi.fn<(v: Variant, history: readonly number[], strength: number) => Promise<number>>>;
  /** The contact ID under which this side knows the other. */
  peer: string;
  views: ReturnType<OnlineGames['view']>[];
}

export const FP_A = Uint8Array.from({ length: 32 }, () => 1);
export const FP_B = Uint8Array.from({ length: 32 }, () => 2);

export async function makeSide(label: 'A' | 'B', online: FakeOnline, store: MemoryStore, clock: FakeClock, seed: number, controllerAndEngine?: { controller: GameController; engine: WorkerEngine }, threePeople = true): Promise<Side> {
  const { controller, engine } = controllerAndEngine ?? (await makeController());
  const ensureVariant = vi.fn<(v: Variant) => Promise<boolean>>(async () => true);
  const checkPosition = vi.fn<(v: Variant, moves: readonly number[]) => Promise<'playable' | 'illegal' | 'finished'>>(async () => 'playable');
  const ids = seqIds(seed);
  // the AI of a game that this side hosts: the first legal move of the position (the rules come from the engine, as for every other call)
  const chooseMove = vi.fn<(v: Variant, history: readonly number[], strength: number) => Promise<number>>(async (v, history) => (await engine.legalMoves(history, v))[0]!);
  const games = await createOnlineGames({ online: online as never, store: store as never, controller, ensureVariant, checkPosition, chooseMove, clock, ids, estimate: null, threePeople });
  const side: Side = { label, online, store, controller, engine, games, ids, ensureVariant, checkPosition, chooseMove, peer: online.peerId, views: [] };
  games.subscribe((v) => side.views.push(v));
  return side;
}

export interface Rig {
  clock: FakeClock;
  a: Side;
  b: Side;
}

export async function makeRig(): Promise<Rig> {
  const clock = new FakeClock();
  const { a: onA, b: onB } = pairOnline(clock);
  const storeA = new MemoryStore(FP_A, [{ id: onA.peerId, fp: FP_B }]);
  const storeB = new MemoryStore(FP_B, [{ id: onB.peerId, fp: FP_A }]);
  const a = await makeSide('A', onA, storeA, clock, 1);
  const b = await makeSide('B', onB, storeB, clock, 2);
  return { clock, a, b };
}

/** A challenges B, B accepts, the first session opens and both sides sync: both reach `playing`. */
export async function startGame(r: Rig, hostSeat: 0 | 1 = 0, variant: OnlineVariant = CLOSED4, start: readonly number[] = []): Promise<void> {
  expect_(await r.a.games.challenge({ variant, seats: twoSeats(r.a.peer, hostSeat), start })).toBe('sent');
  await settle();
  await r.b.games.answer(r.b.peer, true);
  await r.clock.advance(2_500); // past the 2,000 ms between two attempts
}

function expect_(v: unknown): { toBe(x: unknown): void } {
  return { toBe: (x) => { if (v !== x) throw new Error(`challenge returned ${String(v)}, not ${String(x)}`); } };
}

/**
 * A hosts a game of three with the AI and B is the guest: A challenges B at `hostSeat`, B on `guestSeat` and the AI on the remaining seat; B accepts and both sync.
 * Both reach `playing` when the first session has opened.
 */
export async function startAiGame(r: Rig, hostSeat: Seat, guestSeat: Seat, strength = 2, start: readonly number[] = []): Promise<void> {
  expect_(await r.a.games.challenge({ variant: CLOSED4, seats: aiSeats(r.a.peer, hostSeat, guestSeat, strength), start })).toBe('sent');
  await settle();
  await r.b.games.answer(r.b.peer, true);
  await r.clock.advance(2_500);
}

export const phaseOf = (s: Side): string | null => s.games.view().game?.phase ?? null;

/** A legal move of the seat on turn. */
export const firstLegal = (s: Side): number => s.controller.state.legal[0]!;


/** The levels of a history with no help: 3 "not recorded" for the first `startPly` moves, 0 for the others. */
export const zeros = (moves: readonly number[], startPly = 0): StoredLevel[] => moves.map((_, i): StoredLevel => (i < startPly ? 3 : 0));

/** The HELLO of the guest of a game of three with the AI that A hosts: the guest's seat, the host's seat and the AI seat (spec, "Game messages"). */
export const aiHello = (gameId: Uint8Array, hostSeat: Seat, guestSeat: Seat, variant: OnlineVariant = CLOSED4, help: LevelCode = 0): GameMessage => ({
  type: 'hello', gameId, players: 3, seat: guestSeat, hostSeat, aiSeat: 3 - hostSeat - guestSeat, variant, help,
});

/** The HELLO of the host of a game of three with the AI, as a scripted host sends it: its own seat, the AI on the remaining seat. */
export const hostHello = (gameId: Uint8Array, hostSeat: Seat, guestSeat: Seat, variant: OnlineVariant = CLOSED4, help: LevelCode = 0): GameMessage => ({
  type: 'hello', gameId, players: 3, seat: hostSeat, hostSeat, aiSeat: 3 - hostSeat - guestSeat, variant, help,
});

/** The HELLO of the guest of a game that A hosts at `hostSeat`: seat `1 - hostSeat`, no AI seat (spec, "Game messages"). */
export const peerHello = (gameId: Uint8Array, hostSeat: 0 | 1, variant: OnlineVariant = CLOSED4, help: LevelCode = 0): GameMessage => ({
  type: 'hello', gameId, players: 2, seat: (1 - hostSeat) as Seat, hostSeat, aiSeat: 0xff, variant, help,
});

/** A CHALLENGE of two players from a host on `hostSeat` to a receiver on the other seat (spec, "The CHALLENGE"). */
export const challengeSig = (gameId: Uint8Array, variant: OnlineVariant, hostSeat: 0 | 1, start: readonly number[]): Extract<AppSignal, { type: 'challenge' }> => ({
  type: 'challenge', gameId, variant, players: 2, hostSeat, yourSeat: (1 - hostSeat) as Seat, third: { kind: 'none' }, start: [...start],
});

/** An app signal arrives at `to` as if the peer sent it (no check of the sender's state). */
export function inject(to: Side, sig: AppSignal, fromContactId: string = to.peer): void {
  const { type, payload } = encodeSignal(sig);
  to.online.deliver(fromContactId, { type, sessionId: new Uint8Array(16), sentAt: to.online.clock.now(), payload });
}

/** The app signals that `s` sent, parsed again; unparsable ones are a test error. */
export function sentSignals(s: Side): AppSignal[] {
  return s.online.sent.map((r) => {
    const p = parseSignal(r.type, r.payload);
    if (p.kind !== 'ok') throw new Error(`P5 sent a signal that its own parser refuses: type ${r.type}`);
    return p.signal;
  });
}
export const sentOfType = (s: Side, type: AppSignal['type']): AppSignal[] => sentSignals(s).filter((x) => x.type === type);

export { encodeMessage };
export type { GameMessage };

// ---- a scripted peer, for the tests of a hostile contact ----

export interface Scripted {
  clock: FakeClock;
  a: Side;
  b: FakeOnline;
  /** The newest session of A and the peer's end of it. */
  readonly link: Link;
  /** The session ID that A announced last. */
  nextLink(): Promise<Link>;
  gameId: Uint8Array;
  /** Sends a game message as the scripted peer. */
  send(m: GameMessage): Promise<void>;
  sendRaw(bytes: Uint8Array): Promise<void>;
  /** The game messages that A sent on the first session, parsed. */
  received(): GameMessage[];
  /** Sends a game message on a given session of A (see `nextLink`). */
  sendOn(link: Link, m: GameMessage): Promise<void>;
}


/**
 * A (P5 instance) challenges the scripted peer, which ACCEPTs; the first session opens, the peer sends HELLO and an empty SYNC and ACKs A's
 * empty SYNC: A is `playing`. The host seat is A's; the peer plays the other seat.
 */
export async function startScripted(hostSeat: Seat = 0, handshake = true, ai?: { guestSeat: Seat; strength?: number }): Promise<Scripted> {
  const clock = new FakeClock();
  const { a: onA, b: onB } = pairOnline(clock);
  onB.expectAll = true;
  const storeA = new MemoryStore(FP_A, [{ id: onA.peerId, fp: FP_B }]);
  const a = await makeSide('A', onA, storeA, clock, 1);
  const seats = ai ? aiSeats(a.peer, hostSeat, ai.guestSeat, ai.strength ?? 2) : twoSeats(a.peer, hostSeat as 0 | 1);
  expect_(await a.games.challenge({ variant: CLOSED4, seats, start: [] })).toBe('sent');
  await settle();
  const gameId = (sentSignals(a)[0] as { gameId: Uint8Array }).gameId;
  inject(a, { type: 'accept', gameId });
  await clock.advance(50);
  const script: Scripted = {
    clock, a, b: onB, gameId,
    get link() { return onA.links.at(-1)!; },
    nextLink: async () => {
      const n = onA.links.length;
      for (let i = 0; i < 40 && onA.links.length === n; i++) await clock.advance(1_000);
      await settle();
      return onA.links.at(-1)!;
    },
    send: async (m) => { await script.link.responder.send(encodeMessage(m)); await settle(); },
    sendRaw: async (bytes) => { await script.link.responder.send(bytes); await settle(); },
    received: () => script.link.initiator.sent.map((b) => parseMessage(b, 375, 0)!),
    sendOn: async (link, m) => { await link.responder.send(encodeMessage(m)); await settle(); },
  };
  if (handshake) {
    await script.send(ai ? aiHello(gameId, hostSeat, ai.guestSeat) : peerHello(gameId, hostSeat as 0 | 1, CLOSED4));
    await script.send({ type: 'sync', moves: [], levels: [] });
    await script.send({ type: 'ack', n: 0 });
    await clock.advance(10);
  }
  return script;
}


// ---- a scripted host, for the tests of a guest against a hostile host ----

export interface ScriptedHost {
  clock: FakeClock;
  /** The guest under test. */
  b: Side;
  /** The scripted host's node. */
  a: FakeOnline;
  gameId: Uint8Array;
  readonly link: Link;
  /** Sends a game message as the scripted host, on the newest session. */
  send(m: GameMessage): Promise<void>;
  /** The game messages that the guest sent on the newest session, parsed. */
  received(): GameMessage[];
  /** After a drop: a new session, as the host starts it (START with a new session ID, then `connect`). */
  nextSession(): Promise<void>;
}

/**
 * B is the guest of a game of three with the AI that a scripted host starts: the CHALLENGE (host on `hostSeat`, B on `guestSeat`, the AI on the remaining seat) arrives,
 * B accepts, START arrives and the scripted host connects. With `handshake`, the host sends HELLO and an empty SYNC, and ACKs the guest's empty SYNC: B is `playing`.
 */
export async function startScriptedHost(hostSeat: Seat, guestSeat: Seat, handshake = true, strength = 2): Promise<ScriptedHost> {
  const clock = new FakeClock();
  const { a: onA, b: onB } = pairOnline(clock);
  const storeB = new MemoryStore(FP_B, [{ id: onB.peerId, fp: FP_A }]);
  const b = await makeSide('B', onB, storeB, clock, 2);
  const gameId = Uint8Array.from({ length: 16 }, (_, i) => 0x70 + i);
  const sessionId = Uint8Array.from({ length: 16 }, (_, i) => 0x55 + i);
  inject(b, { type: 'challenge', gameId, variant: CLOSED4, players: 3, hostSeat, yourSeat: guestSeat, third: { kind: 'ai', strength }, start: [] });
  await clock.advance(50);
  await b.games.answer(b.peer, true);
  inject(b, { type: 'start', gameId, sessionId });
  await clock.advance(50);
  await onA.connect(onA.peerId, sessionId);
  await clock.advance(50);
  const script: ScriptedHost = {
    clock, b, a: onA, gameId,
    get link() { return onA.links.at(-1)!; },
    send: async (m) => { await script.link.initiator.send(encodeMessage(m)); await settle(); },
    received: () => script.link.responder.sent.map((x) => parseMessage(x, 375, 0)!),
    nextSession: async () => {
      const sid = Uint8Array.from({ length: 16 }, (_, i) => 0x90 + sessions + i);
      sessions++;
      await clock.advance(2_500); // past the 2,000 ms between two honoured STARTs
      inject(b, { type: 'start', gameId, sessionId: sid });
      await clock.advance(50);
      await onA.connect(onA.peerId, sid);
      await clock.advance(50);
    },
  };
  let sessions = 0;
  if (handshake) {
    await script.send(hostHello(gameId, hostSeat, guestSeat));
    await script.send({ type: 'sync', moves: [], levels: [] });
    await script.send({ type: 'ack', n: 0 });
    await clock.advance(10);
  }
  return script;
}
