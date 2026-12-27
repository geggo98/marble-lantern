/**
 * Fakes and a rig for the tests of a game of three people: three sides, each with the app's `GameController` on the fake engine, a `MemoryStore`, a `MeshOnline`
 * and an instance of P5, over one fake clock. Written from the P4 spec, "Public API" and "Sessions at a time" (one session per contact, three in total), never from
 * the code under test. Do not import it from production code.
 */
import { vi } from 'vitest';
import type { WorkerEngine } from '../../../engines/client';
import type { GameController } from '../../../game/game';
import type { Variant } from '../../../game/variant';
import { encodeMessage, encodeSignal, parseMessage, parseSignal } from '../codec';
import { createOnlineGames } from '../index';
import type { OnlineGames } from '../index';
import { contactIdOfFingerprint } from '../mesh';
import type { AppSignal, ConnectionState, GameMessage, OnlineVariant, Seat, SeatChoice, SendOutcome } from '../types';
import { FakeClock, FakeSession, MemoryStore, hexOf, settle } from './fakes';
import type { Link } from './fakes';
import { CLOSED4, makeController, seqIds } from './rig';

export type Name = 'A' | 'B' | 'C';
const NAMES: readonly Name[] = ['A', 'B', 'C'];
/** The identity fingerprint of each side; the contact ID of a side is its base64url, the same on every side that knows it. `D` is a contact that plays no game. */
export const FP: Record<Name | 'D', Uint8Array> = { A: new Uint8Array(32).fill(1), B: new Uint8Array(32).fill(2), C: new Uint8Array(32).fill(3), D: new Uint8Array(32).fill(4) };
export const ID: Record<Name | 'D', string> = { A: contactIdOfFingerprint(FP.A), B: contactIdOfFingerprint(FP.B), C: contactIdOfFingerprint(FP.C), D: contactIdOfFingerprint(FP.D) };

export interface MeshLink extends Link {
  /** The side that called `connect`, and the side that expected the offer. */
  from: Name;
  to: Name;
}

/** One side's P4 instance, with a contact for each other side. */
export class MeshOnline {
  connection: ConnectionState = { kind: 'online' };
  /** The other sides can reach this one (probe, app signals, sessions). */
  reachable = true;
  autoOpen = true;
  readonly sent: { to: Name; type: number; sessionId: Uint8Array; payload: string; at: number }[] = [];
  readonly probes: { to: Name; at: number }[] = [];
  readonly expects: { from: Name; sessionId: Uint8Array; acceptedAt: number; directOnce: boolean | undefined; relayOnly: boolean }[] = [];
  readonly connects: { to: Name; sessionId: Uint8Array; at: number; directOnce: boolean | undefined; relayOnly: boolean }[] = [];
  /**
   * The contacts whose per-contact setting `ipChoice` is `hidden` on this side. It mirrors `relayOnlyFor` of `transport/index.ts`:
   * `relayOnly = !once && (settings.hideIp || contact.ipChoice === 'hidden')`. A session with such a contact is relay-only unless `directOnce` is set for it.
   */
  readonly hiddenFrom = new Set<Name>();
  /** Every `connect` that was refused, with the reason that the real P4 gives. */
  readonly refused: { to: Name; reason: string }[] = [];
  readonly links: MeshLink[] = [];
  /** The sessions of this side's end, live or not. */
  readonly sessions: FakeSession[] = [];
  /** The app signals that this side received, in order. */
  readonly received: { from: Name | 'D'; type: number }[] = [];
  /** App signal types that this side's service takes and never delivers. */
  readonly dropTypes = new Set<number>();
  retryNowCalls = 0;
  needHeld = 0;
  #stateListeners = new Set<(s: never) => void>();
  #appListeners = new Set<(contactId: string, m: { type: number; sessionId: Uint8Array; sentAt: number; payload: string }) => void>();
  #incomingListeners = new Set<(s: never) => void>();
  constructor(readonly clock: FakeClock, readonly name: Name, readonly net: MeshNet) {}

  state(): { connection: ConnectionState } {
    return { connection: this.connection };
  }
  subscribe(l: (s: never) => void): () => void {
    this.#stateListeners.add(l);
    return () => this.#stateListeners.delete(l);
  }
  setConnection(c: ConnectionState): void {
    this.connection = c;
    for (const l of [...this.#stateListeners]) l(this.state() as never);
  }
  need(): () => void {
    this.needHeld++;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.needHeld--;
      }
    };
  }
  /** The side that a contact ID of this side names. */
  nameOf(contactId: string): Name {
    const n = NAMES.find((x) => ID[x] === contactId && x !== this.name);
    if (!n) throw new Error(`unknown contact ${contactId}`);
    return n;
  }
  /** While set, `probe` waits for it: an attempt that runs. */
  probeGate: Promise<void> | null = null;
  async probe(contactId: string): Promise<'online' | 'offline'> {
    const to = this.nameOf(contactId);
    this.probes.push({ to, at: this.clock.now() });
    if (this.probeGate) await this.probeGate;
    const peer = this.net.node(to);
    return peer.reachable && peer.connection.kind === 'online' ? 'online' : 'offline';
  }
  async sendAppSignal(contactId: string, type: number, sessionId: Uint8Array, payload: string): Promise<SendOutcome> {
    const to = this.nameOf(contactId);
    this.sent.push({ to, type, sessionId: Uint8Array.from(sessionId), payload, at: this.clock.now() });
    if (this.connection.kind !== 'online') return 'not-connected';
    const peer = this.net.node(to);
    if (!peer.reachable || peer.connection.kind !== 'online') return 'offline';
    // a signal of a dropped type is handed to the service and never arrives
    if (!this.dropTypes.has(type)) queueMicrotask(() => peer.deliver(this.name, { type, sessionId: Uint8Array.from(sessionId), sentAt: this.clock.now(), payload }));
    return 'sent';
  }
  onAppSignal(l: (contactId: string, m: { type: number; sessionId: Uint8Array; sentAt: number; payload: string }) => void): () => void {
    this.#appListeners.add(l);
    return () => this.#appListeners.delete(l);
  }
  /** An app signal arrives from `from`. */
  deliver(from: Name | 'D', m: { type: number; sessionId: Uint8Array; sentAt: number; payload: string }): void {
    this.received.push({ from, type: m.type });
    for (const l of [...this.#appListeners]) l(ID[from], m);
  }
  expectOffer(contactId: string, sessionId: Uint8Array, acceptedAt: number, opts?: { directOnce?: boolean }): void {
    this.expects.push({ from: this.nameOf(contactId), sessionId: Uint8Array.from(sessionId), acceptedAt, directOnce: opts?.directOnce, relayOnly: this.#relayOnly(contactId, opts?.directOnce) });
  }
  #relayOnly(contactId: string, once: boolean | undefined): boolean {
    return !once && this.hiddenFrom.has(this.nameOf(contactId));
  }
  get liveSessions(): number {
    return this.sessions.filter((s) => s.isLive).length;
  }
  async connect(contactId: string, sessionId: Uint8Array, opts?: { directOnce?: boolean }): Promise<FakeSession> {
    const to = this.nameOf(contactId);
    // the P4 bounds (spec, "Sessions at a time"): one session per contact and three in total
    if (this.sessions.some((s) => s.isLive && s.contactId === contactId) || this.liveSessions >= 3) {
      this.refused.push({ to, reason: 'too many sessions' });
      throw new RangeError('too many sessions');
    }
    this.connects.push({ to, sessionId: Uint8Array.from(sessionId), at: this.clock.now(), directOnce: opts?.directOnce, relayOnly: this.#relayOnly(contactId, opts?.directOnce) });
    const peer = this.net.node(to);
    const initiator = new FakeSession(contactId, 'initiator', sessionId);
    const responder = new FakeSession(ID[this.name], 'responder', sessionId);
    initiator.peer = responder;
    responder.peer = initiator;
    initiator.relayOnly = this.#relayOnly(contactId, opts?.directOnce);
    responder.relayOnly = peer.#relayOnly(ID[this.name], peer.expects.find((e) => e.from === this.name && hexOf(e.sessionId) === hexOf(sessionId))?.directOnce);
    this.sessions.push(initiator);
    const link: MeshLink = {
      from: this.name, to, initiator, responder,
      drop: () => {
        initiator.isLive && initiator.set({ kind: 'closed', reason: 'lost' });
        responder.isLive && responder.set({ kind: 'closed', reason: 'lost' });
      },
      fail: (cause, relayLine) => {
        const s = relayLine ? ({ kind: 'failed', cause, relayLine } as const) : ({ kind: 'failed', cause } as const);
        initiator.isLive && initiator.set(s);
        responder.isLive && responder.set(s);
      },
      open: (path = 'direct') => {
        if (initiator.isLive) initiator.set({ kind: 'open', path });
        if (responder.isLive) responder.set({ kind: 'open', path });
      },
    };
    this.links.push(link);
    this.net.links.push(link);
    this.net.onLink?.(link);
    const expected = peer.expects.some((e) => e.from === this.name && hexOf(e.sessionId) === hexOf(sessionId));
    if (!expected || !peer.reachable || peer.liveSessions >= 3 || this.net.blocked.has([this.name, to].sort().join(''))) {
      queueMicrotask(() => link.fail('no-path'));
      return initiator;
    }
    peer.sessions.push(responder);
    queueMicrotask(() => {
      for (const l of [...peer.#incomingListeners]) l(responder as never);
      initiator.set({ kind: 'handshake' });
      responder.set({ kind: 'handshake' });
      if (this.autoOpen) queueMicrotask(() => link.open());
    });
    return initiator;
  }
  onIncomingSession(l: (s: never) => void): () => void {
    this.#incomingListeners.add(l);
    return () => this.#incomingListeners.delete(l);
  }
  /** A session arrives at this side as P4 hands over a responder session: to every listener of `onIncomingSession`. */
  offerIncoming(s: FakeSession): void {
    for (const l of [...this.#incomingListeners]) l(s as never);
  }
  retryNow(): void {
    this.retryNowCalls++;
  }
}

export class MeshNet {
  readonly links: MeshLink[] = [];
  /** Pairs of sides (`BC`) whose sessions never get a path: `connect` between them fails with `no-path`. */
  readonly blocked = new Set<string>();
  readonly nodes = new Map<Name, MeshOnline>();
  /** Called with each new link before its sessions open: a test can make a session lose or withhold what an end sends. */
  onLink: ((l: MeshLink) => void) | null = null;
  node(name: Name): MeshOnline {
    return this.nodes.get(name)!;
  }
}

export interface MeshSide {
  name: Name;
  online: MeshOnline;
  store: MemoryStore;
  controller: GameController;
  engine: WorkerEngine;
  games: OnlineGames;
  ids: ReturnType<typeof seqIds>;
  ensureVariant: ReturnType<typeof vi.fn<(v: Variant) => Promise<boolean>>>;
  checkPosition: ReturnType<typeof vi.fn<(v: Variant, moves: readonly number[]) => Promise<'playable' | 'illegal' | 'finished'>>>;
  views: ReturnType<OnlineGames['view']>[];
  /** The contact ID under which this side knows another. */
  id(of: Name | 'D'): string;
}

export interface MeshRig {
  clock: FakeClock;
  net: MeshNet;
  a: MeshSide;
  b: MeshSide;
  c: MeshSide;
  /** The capability that every side of the rig was made with. */
  threePeople: boolean;
}

/** A P5 instance with its own controller and engine on a P4 instance and a store. */
async function attachSide(name: Name, online: MeshOnline, store: MemoryStore, clock: FakeClock, seed: number, threePeople = true): Promise<MeshSide> {
  const { controller, engine } = await makeController();
  const ensureVariant = vi.fn<(v: Variant) => Promise<boolean>>(async () => true);
  const checkPosition = vi.fn<(v: Variant, moves: readonly number[]) => Promise<'playable' | 'illegal' | 'finished'>>(async () => 'playable');
  const ids = seqIds(seed);
  const chooseMove = vi.fn<(v: Variant, history: readonly number[], strength: number) => Promise<number>>(async (v, history) => (await engine.legalMoves(history, v))[0]!);
  const games = await createOnlineGames({ online: online as never, store: store as never, controller, ensureVariant, checkPosition, chooseMove, clock, ids, estimate: null, threePeople });
  const side: MeshSide = { name, online, store, controller, engine, games, ids, ensureVariant, checkPosition, views: [], id: (of) => ID[of] };
  games.subscribe((v) => side.views.push(v));
  return side;
}

async function makeMeshSide(name: Name, net: MeshNet, clock: FakeClock, seed: number, knows: Name[], threePeople: boolean): Promise<MeshSide> {
  const online = new MeshOnline(clock, name, net);
  net.nodes.set(name, online);
  const store = new MemoryStore(FP[name], [...knows.map((k) => ({ id: ID[k], fp: FP[k], name: `Contact ${k}` })), { id: ID.D, fp: FP.D, name: 'Contact D' }]);
  return attachSide(name, online, store, clock, seed, threePeople);
}

/**
 * The page of a side is closed and opened again: its P5 instance stops (the sessions end as when a browser dies), and a new instance with a new controller and engine starts on the
 * same P4 instance and the same store, which is all that survives a reload. The rig holds the new side from then on.
 */
export async function restartSide(r: MeshRig, name: Name, seed = 9): Promise<MeshSide> {
  const key = name.toLowerCase() as 'a' | 'b' | 'c';
  const old = r[key];
  for (const l of [...r.net.links]) if ((l.from === name || l.to === name) && (l.initiator.isLive || l.responder.isLive)) l.drop();
  old.games.shutdown();
  const fresh = await attachSide(name, old.online, old.store, r.clock, seed, r.threePeople);
  r[key] = fresh;
  return fresh;
}

/**
 * Three sides that are contacts of each other, over one fake clock. `threePeople` is the runner capability of that name (on for every side by default, as the tests of the
 * mesh need it; `false` makes every side decline an incoming game of three people as this build of the UI does).
 */
export async function makeMeshRig(opts: { threePeople?: boolean } = {}): Promise<MeshRig> {
  const threePeople = opts.threePeople ?? true;
  const clock = new FakeClock();
  const net = new MeshNet();
  const a = await makeMeshSide('A', net, clock, 1, ['B', 'C'], threePeople);
  const b = await makeMeshSide('B', net, clock, 2, ['A', 'C'], threePeople);
  const c = await makeMeshSide('C', net, clock, 3, ['A', 'B'], threePeople);
  return { clock, net, a, b, c, threePeople };
}

/** The seats of a game of three people that `host` hosts at `hostSeat`, with `first` on the lower and `second` on the higher of the other two seats. */
export function threeSeats(first: string, second: string, hostSeat: Seat): SeatChoice[] {
  const rest = [first, second];
  return [0, 1, 2].map((i): SeatChoice => (i === hostSeat ? { kind: 'me' } : { kind: 'contact', contactId: rest.shift()! }));
}

export interface Started {
  gameId: Uint8Array;
}

/** A hosts the game at seat 0, B sits on seat 1 and C on seat 2. Both guests accept; with `settleStart` the links open and the game starts. */
export async function startMeshGame(r: MeshRig, opts: { hostSeat?: Seat; variant?: OnlineVariant; accept?: boolean; start?: readonly number[] } = {}): Promise<Started> {
  const hostSeat = opts.hostSeat ?? 0;
  const out = await r.a.games.challenge({ variant: opts.variant ?? CLOSED4, seats: threeSeats(r.a.id('B'), r.a.id('C'), hostSeat), start: opts.start ?? [] });
  if (out !== 'sent') throw new Error(`challenge returned ${out}`);
  await settle();
  const first = parseSentChallenge(r.a.online.sent[0]!);
  if (opts.accept !== false) {
    await r.b.games.answer(r.b.id('A'), true);
    await r.c.games.answer(r.c.id('A'), true);
    await r.clock.advance(2_500);
  }
  return { gameId: first.gameId };
}

export function parseSentChallenge(rec: { type: number; payload: string }): Extract<AppSignal, { type: 'challenge' }> {
  const p = parseSignal(rec.type, rec.payload);
  if (p.kind !== 'ok' || p.signal.type !== 'challenge') throw new Error('not a challenge');
  return p.signal;
}

/** The app signals that a side sent, parsed again, with the side that they went to. */
export function signalsOf(s: MeshSide): { to: Name; signal: AppSignal }[] {
  return s.online.sent.map((r) => {
    const p = parseSignal(r.type, r.payload);
    if (p.kind !== 'ok') throw new Error(`a signal that the parser refuses: type ${r.type}`);
    return { to: r.to, signal: p.signal };
  });
}
export const signalsToOf = (s: MeshSide, to: Name, type: AppSignal['type']): AppSignal[] => signalsOf(s).filter((x) => x.to === to && x.signal.type === type).map((x) => x.signal);

/** The game messages that a side sent on its sessions, parsed, with the side that they went to. */
export function messagesOf(s: MeshSide, to?: Name): GameMessage[] {
  return s.online.sessions
    .filter((x) => to === undefined || s.online.nameOf(x.contactId) === to)
    .flatMap((x) => x.sent.map((b) => parseMessage(b, 375, 0)!));
}

/** An app signal arrives at `to` as if `from` sent it. */
export function injectSignal(to: MeshSide, from: Name | 'D', sig: AppSignal): void {
  const { type, payload } = encodeSignal(sig);
  to.online.deliver(from, { type, sessionId: new Uint8Array(16), sentAt: to.online.clock.now(), payload });
}

/** The end that `from` holds of the latest session of the pair `from`, `to`. */
export function endOf(r: MeshRig, from: Name, to: Name): FakeSession {
  const l = [...r.net.links].reverse().find((x) => (x.from === from && x.to === to) || (x.from === to && x.to === from))!;
  return l.from === from ? l.initiator : l.responder;
}

/** The link object of the latest session of the pair. */
export function linkOf(r: MeshRig, a: Name, b: Name): MeshLink {
  return [...r.net.links].reverse().find((x) => (x.from === a && x.to === b) || (x.from === b && x.to === a))!;
}

/** The moves of a side's controller. */
export const historyOf = (s: MeshSide): number[] => [...s.controller.state.history];

/**
 * A side that this test plays by hand towards `to`: `from` sends START as the initiator of the link would, and connects. The real P5 instance of `from` is stopped before
 * (`from.games.shutdown()`), so the returned end is the only voice of `from`. Returns the session end that belongs to `from`.
 */
export async function scriptedLink(r: MeshRig, from: Name, to: Name, gameId: Uint8Array): Promise<FakeSession> {
  const sessionId = Uint8Array.from({ length: 16 }, (_, i) => (i === 0 ? 0xee : i === 15 ? r.net.links.length + 1 : 0x77));
  injectSignal(r[to.toLowerCase() as 'a' | 'b' | 'c'], from, { type: 'start', gameId, sessionId });
  await settle();
  const s = await r[from.toLowerCase() as 'a' | 'b' | 'c'].online.connect(ID[to], sessionId);
  await settle();
  return s;
}

/**
 * Makes `who` a side that the test plays by hand and that only answers: its P5 instance is stopped, and every START that reaches it prepares the offer, so that the other
 * side's `connect` gets a session. The sessions that the others open to it show up as the responder ends in `r.net.links` (`endOf(r, who, other)`).
 */
export function scriptedResponder(r: MeshRig, who: Name): void {
  const side = r[who.toLowerCase() as 'a' | 'b' | 'c'];
  side.games.shutdown();
  side.online.onAppSignal((contactId, m) => {
    const p = parseSignal(m.type, m.payload);
    if (p.kind === 'ok' && p.signal.type === 'start') side.online.expectOffer(contactId, p.signal.sessionId, r.clock.now());
  });
}

export { encodeMessage, settle };
