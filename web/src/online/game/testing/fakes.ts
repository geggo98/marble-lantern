/**
 * Fakes for the tests of P5, written from the specs they stand for and never from the code under test:
 *   - `FakeOnline` and `FakeSession` from the P4 spec, "Public API" (the calls that P5 uses) and its message channel
 *     (`PeerSession.send`, `onMessage`, `onState`, `close`);
 *   - `MemoryStore` from the P5 spec, "Storage" (the forward-only rule, the bounds), with the contact data that glare needs;
 *   - `FakeClock` after the `Clock` contract.
 * Do not import it from production code.
 */
import { decodeMoves } from '../../../app/game-url';
import type { Clock } from '../../contract.ts';
import type { ConnectionState, GameStorePort, OnlineGameRecord, SessionState } from '../types.ts';

const NINETY_DAYS = 7_776_000_000; // P5 spec, "Retention of saved games"

export const hexOf = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** Lets the microtask queue and the macrotask queue run. */
export async function settle(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setImmediate(r));
}

export class FakeClock implements Clock {
  #now: number;
  #seq = 0;
  #timers = new Map<number, { at: number; run: () => void }>();
  constructor(start = 1_796_000_000_000) {
    this.#now = start;
  }
  now(): number {
    return this.#now;
  }
  setTimer(ms: number, run: () => void): () => void {
    const id = this.#seq++;
    this.#timers.set(id, { at: this.#now + Math.max(0, ms), run });
    return () => void this.#timers.delete(id);
  }
  get pending(): number {
    return this.#timers.size;
  }
  /** Moves time forward and runs the due timers in order; promises settle between them. */
  async advance(ms: number): Promise<void> {
    const target = this.#now + ms;
    for (;;) {
      await settle();
      let best: [number, { at: number; run: () => void }] | undefined;
      for (const e of this.#timers) if (e[1].at <= target && (best === undefined || e[1].at < best[1].at || (e[1].at === best[1].at && e[0] < best[0]))) best = e;
      if (!best) break;
      this.#timers.delete(best[0]);
      this.#now = Math.max(this.#now, best[1].at);
      best[1].run();
    }
    this.#now = target;
    await settle();
  }
}

// ---- sessions ----

type StateListener = (s: SessionState) => void;

/** One end of a fake session: the message channel of a P4 `PeerSession`. */
export class FakeSession {
  state_: SessionState = { kind: 'signalling' };
  readonly sent: Uint8Array[] = [];
  readonly closeCalls: string[] = [];
  peer!: FakeSession;
  /** Whether the transport built this session relay-only (`PeerSession.relayOnly`). */
  relayOnly = false;
  /** While set, `send` resolves only after it: P4's `send` waits for `seal` (async crypto) and the wire; the record is handed over in call order at once. */
  sendGate: Promise<void> | null = null;
  /** While set, what this end sends is recorded in `sent` and kept here instead of reaching the peer: `deliverWithheld` hands it over later, in order. */
  withheld: Uint8Array[] | null = null;
  /** While true, what this end sends is recorded in `sent` and never reaches the peer (the records vanish on the wire). */
  lose = false;
  #stateListeners = new Set<StateListener>();
  #messageListeners = new Set<(b: Uint8Array) => void>();
  constructor(
    readonly contactId: string,
    readonly role: 'initiator' | 'responder',
    readonly sessionId: Uint8Array,
  ) {}
  state(): SessionState {
    return this.state_;
  }
  onState(l: StateListener): () => void {
    this.#stateListeners.add(l);
    return () => this.#stateListeners.delete(l);
  }
  onMessage(l: (b: Uint8Array) => void): () => void {
    this.#messageListeners.add(l);
    return () => this.#messageListeners.delete(l);
  }
  get isLive(): boolean {
    return this.state_.kind !== 'closed' && this.state_.kind !== 'failed';
  }
  async send(body: Uint8Array): Promise<void> {
    if (this.state_.kind !== 'open' && this.state_.kind !== 'interrupted') throw new Error('session not open');
    if (body.length > 16_365) throw new Error('too large');
    this.sent.push(Uint8Array.from(body));
    const to = this.peer;
    if (this.lose) return;
    if (this.withheld) {
      this.withheld.push(Uint8Array.from(body));
      return;
    }
    queueMicrotask(() => {
      if (to.state_.kind === 'open' || to.state_.kind === 'interrupted') for (const l of [...to.#messageListeners]) l(Uint8Array.from(body));
    });
    if (this.sendGate) await this.sendGate;
  }
  /** Hands the withheld records to the peer, in order, and stops withholding. */
  deliverWithheld(): void {
    const held = this.withheld ?? [];
    this.withheld = null;
    const to = this.peer;
    for (const body of held) {
      queueMicrotask(() => {
        if (to.state_.kind === 'open' || to.state_.kind === 'interrupted') for (const l of [...to.#messageListeners]) l(Uint8Array.from(body));
      });
    }
  }
  async close(reason: 'normal' | 'player-left'): Promise<void> {
    this.closeCalls.push(reason);
    if (!this.isLive) return;
    this.set({ kind: 'closed', reason });
    const to = this.peer;
    queueMicrotask(() => to.isLive && to.set({ kind: 'closed', reason }));
  }
  set(s: SessionState): void {
    this.state_ = s;
    for (const l of [...this.#stateListeners]) l(s);
  }
  /** The peer sends bytes as if from a hostile app. */
  inject(body: Uint8Array): void {
    this.peer.send(body).catch(() => undefined);
  }
}

export interface Link {
  initiator: FakeSession;
  responder: FakeSession;
  /** Both ends drop with `lost`, as when a transport closes without a close record. */
  drop(): void;
  fail(cause: Extract<SessionState, { kind: 'failed' }>['cause'], relayLine?: 'A' | 'B' | 'C' | 'D' | 'E' | 'F', restartAt?: number): void;
  open(path?: 'direct' | 'relay' | 'ws'): void;
}

export interface AppSignalRecord { to: string; type: number; sessionId: Uint8Array; payload: string; at: number }

type Incoming = { type: number; sessionId: Uint8Array; sentAt: number; payload: string };

export class FakeOnline {
  connection: ConnectionState = { kind: 'online' };
  peerReachable = true; // the peer answers a probe and takes signals
  autoOpen = true; // sessions open by themselves after `connect`
  expectAll = false; // a scripted peer without a P5 instance takes every offer
  hidden = false; // this side hides its IP address: its sessions are relay-only, except with `directOnce` (`relayOnlyFor` of transport/index.ts)
  hangSignals = false; // sendAppSignal never resolves
  /** `sendAppSignal` hands the blob to the peer at once and resolves `sent` this many ms (of the fake clock) later. */
  sendDelayMs = 0;
  /** Sessions that this side starts with `connect` resolve their `send` only after it (see `FakeSession.sendGate`). */
  sendGate: Promise<void> | null = null;
  readonly sent: AppSignalRecord[] = [];
  readonly log: string[] = []; // 'probe', 'signal:0x10', 'expect', 'connect', in call order
  readonly probes: number[] = [];
  readonly expects: { contactId: string; sessionId: Uint8Array; acceptedAt: number; directOnce: boolean | undefined }[] = [];
  readonly connects: { contactId: string; sessionId: Uint8Array; directOnce: boolean | undefined }[] = [];
  readonly links: Link[] = [];
  retryNowCalls = 0;
  needHeld = 0;
  needReleased = 0;
  peerNode!: FakeOnline;
  /** The contact ID under which THIS side knows the other side. */
  peerId = 'peer';
  /** The contact ID under which the OTHER side knows this side. */
  selfIdAtPeer = 'self';
  #stateListeners = new Set<(s: never) => void>();
  #appListeners = new Set<(contactId: string, m: Incoming) => void>();
  #incomingListeners = new Set<(s: never) => void>();
  constructor(readonly clock: Clock) {}

  state(): { connection: ConnectionState; contacts: Record<string, never>; sessions: [] } {
    return { connection: this.connection, contacts: {}, sessions: [] };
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
        this.needReleased++;
      }
    };
  }
  async probe(): Promise<'online' | 'offline'> {
    this.log.push('probe');
    this.probes.push(this.clock.now());
    return this.peerReachable && this.peerNode.connection.kind === 'online' ? 'online' : 'offline';
  }
  async sendAppSignal(contactId: string, type: number, sessionId: Uint8Array, payload: string): Promise<'sent' | 'offline' | 'hidden' | 'not-connected'> {
    this.log.push(`signal:0x${type.toString(16)}`);
    this.sent.push({ to: contactId, type, sessionId: Uint8Array.from(sessionId), payload, at: this.clock.now() });
    if (this.hangSignals) return new Promise(() => undefined);
    if (this.connection.kind !== 'online') return 'not-connected';
    if (!this.peerReachable || this.peerNode.connection.kind !== 'online') return 'offline';
    queueMicrotask(() => this.peerNode.deliver(this.selfIdAtPeer, { type, sessionId: Uint8Array.from(sessionId), sentAt: this.clock.now(), payload }));
    if (this.sendDelayMs > 0) await new Promise<void>((resolve) => this.clock.setTimer(this.sendDelayMs, resolve));
    return 'sent';
  }
  onAppSignal(l: (contactId: string, m: Incoming) => void): () => void {
    this.#appListeners.add(l);
    return () => this.#appListeners.delete(l);
  }
  deliver(contactId: string, m: Incoming): void {
    for (const l of [...this.#appListeners]) l(contactId, m);
  }
  expectOffer(contactId: string, sessionId: Uint8Array, acceptedAt: number, opts?: { directOnce?: boolean }): void {
    this.log.push('expect');
    this.expects.push({ contactId, sessionId: Uint8Array.from(sessionId), acceptedAt, directOnce: opts?.directOnce });
  }
  allowReconnect(): void {
    throw new Error('P5 never calls allowReconnect');
  }
  async connect(contactId: string, sessionId: Uint8Array, opts?: { directOnce?: boolean }): Promise<FakeSession> {
    this.log.push('connect');
    this.connects.push({ contactId, sessionId: Uint8Array.from(sessionId), directOnce: opts?.directOnce });
    const initiator = new FakeSession(contactId, 'initiator', sessionId);
    const responder = new FakeSession(this.selfIdAtPeer, 'responder', sessionId);
    initiator.sendGate = this.sendGate;
    initiator.relayOnly = !opts?.directOnce && this.hidden;
    responder.relayOnly = this.peerNode.hidden && !this.peerNode.expects.find((e) => hexOf(e.sessionId) === hexOf(sessionId))?.directOnce;
    initiator.peer = responder;
    responder.peer = initiator;
    const link: Link = {
      initiator,
      responder,
      drop: () => {
        initiator.isLive && initiator.set({ kind: 'closed', reason: 'lost' });
        responder.isLive && responder.set({ kind: 'closed', reason: 'lost' });
      },
      fail: (cause, relayLine, restartAt) => {
        const s: SessionState = relayLine ? { kind: 'failed', cause, relayLine, ...(restartAt === undefined ? {} : { restartAt }) } : { kind: 'failed', cause };
        initiator.isLive && initiator.set(s);
        responder.isLive && responder.set(s);
      },
      open: (path = 'direct') => {
        if (initiator.isLive) initiator.set({ kind: 'open', path });
        if (responder.isLive) responder.set({ kind: 'open', path });
      },
    };
    this.links.push(link);
    const expected = this.peerNode.expectAll || this.peerNode.expects.some((e) => hexOf(e.sessionId) === hexOf(sessionId) && e.contactId === this.selfIdAtPeer);
    if (!expected || !this.peerReachable) {
      queueMicrotask(() => link.fail('no-path'));
      return initiator;
    }
    queueMicrotask(() => {
      for (const l of [...this.peerNode.#incomingListeners]) l(responder as never);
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
  retryNow(): void {
    this.retryNowCalls++;
  }
  /** Calls that touch the network, for the tests of the quiet phases (reload, follower). */
  get networkCalls(): number {
    return this.sent.length + this.probes.length + this.connects.length + this.expects.length;
  }
}

export function pairOnline(clock: Clock, ids = { aSeesB: 'contact-b', bSeesA: 'contact-a' }): { a: FakeOnline; b: FakeOnline } {
  const a = new FakeOnline(clock);
  const b = new FakeOnline(clock);
  a.peerNode = b;
  b.peerNode = a;
  a.peerId = ids.aSeesB;
  a.selfIdAtPeer = ids.bSeesA;
  b.peerId = ids.bSeesA;
  b.selfIdAtPeer = ids.aSeesB;
  return { a, b };
}

// ---- store ----

/** The n levels of a stored `help` text: base64url of 2-bit levels, first level in the top bits (P6 spec, "Game messages" and "Storage of the levels"). */
const levelsOf = (text: string, n: number): number[] => {
  const bytes = Buffer.from(text, 'base64url');
  return Array.from({ length: n }, (_, i) => ((bytes[i >> 2] ?? 0) >> (6 - 2 * (i & 3))) & 3);
};

export class MemoryStore implements GameStorePort {
  readonly games = new Map<string, OnlineGameRecord>();
  readonly puts: OnlineGameRecord[] = [];
  failPuts = false;
  /** While set, `putGame` waits for it before it stores. */
  gate: Promise<void> | null = null;
  fp: Uint8Array;
  contactIds: { id: string; fp: Uint8Array; name: string }[];
  /** The next `putGame` calls answer `quota` this many times. */
  quotaPuts = 0;
  readonly sweeps: number[] = [];
  #changeListeners = new Set<(w: string) => void>();
  constructor(ownFp: Uint8Array, contacts: { id: string; fp: Uint8Array; name?: string }[]) {
    this.fp = ownFp;
    this.contactIds = contacts.map((c) => ({ ...c, name: c.name ?? `Contact ${c.id}` }));
  }
  async identity(): Promise<{ fp: Uint8Array }> {
    return { fp: this.fp };
  }
  async contacts(): Promise<{ id: string; fp: Uint8Array; name: string }[]> {
    return [...this.contactIds];
  }
  onChange(l: (w: never) => void): () => void {
    this.#changeListeners.add(l as (w: string) => void);
    return () => this.#changeListeners.delete(l as (w: string) => void);
  }
  fire(what: string): void {
    for (const l of [...this.#changeListeners]) l(what);
  }
  async getGame(id: string): Promise<OnlineGameRecord | null> {
    const g = this.games.get(id);
    return g ? structuredClone(g) : null;
  }
  async listGames(): Promise<OnlineGameRecord[]> {
    return [...this.games.values()].sort((x, y) => y.updatedAt - x.updatedAt).map((g) => structuredClone(g));
  }
  /** The forward-only rule of the spec, "Storage". */
  async putGame(record: OnlineGameRecord): Promise<'stored' | 'refused' | 'quota'> {
    if (this.gate) await this.gate;
    if (this.failPuts) throw new Error('disk full');
    if (this.quotaPuts > 0) {
      this.quotaPuts--;
      // P5 spec, "Retention of saved games": a write that ends a game and hits the quota twice deletes the running record
      if (record.status === 'over') this.games.delete(record.id);
      return 'quota';
    }
    const stored = this.games.get(record.id);
    const running = [...this.games.values()].some((g) => g.status === 'running' && g.id !== record.id);
    if (!stored) {
      if (running && record.status === 'running') return 'refused';
    } else {
      if (stored.status === 'over') return 'refused';
      // the game itself is the same (spec, "Storage for three players": forward only): player count, host seat, and each seat's kind, strength and contact (a contact may go, a label may change)
      const sameSeat = (a: OnlineGameRecord['seats'][number], b: OnlineGameRecord['seats'][number]): boolean =>
        a.kind === 'contact' ? b.kind === 'contact' && (b.contactId === a.contactId || b.contactId === null) : a.kind === 'ai' ? b.kind === 'ai' && b.strength === a.strength : b.kind === 'local';
      if (stored.players !== record.players || stored.hostSeat !== record.hostSeat || !stored.seats.every((x, i) => sameSeat(x, record.seats[i]!))) return 'refused';
      const a = decodeMoves(stored.moves, 375);
      const b = decodeMoves(record.moves, 375);
      if (b.length < a.length || a.some((m, i) => b[i] !== m)) return 'refused';
      // the levels are forward only too (P6 spec, "Storage of the levels"): every stored level stays
      const la = levelsOf(stored.help, a.length);
      const lb = levelsOf(record.help, b.length);
      if (la.some((l, i) => lb[i] !== l)) return 'refused';
    }
    this.games.set(record.id, structuredClone(record));
    this.puts.push(structuredClone(record));
    return 'stored';
  }
  async deleteGame(id: string): Promise<void> {
    if (this.games.get(id)?.status === 'running') return;
    this.games.delete(id);
  }
  async deleteAllGames(): Promise<void> {
    for (const [id, g] of [...this.games]) if (g.status === 'over') this.games.delete(id);
  }
  /** Time and count only; the store's own tests cover the pressure rule. */
  async sweepGames(now: number): Promise<number> {
    this.sweeps.push(now);
    let n = 0;
    for (const [id, g] of [...this.games]) {
      if (g.status === 'over' && now - g.end!.at >= NINETY_DAYS) {
        this.games.delete(id);
        n++;
      }
    }
    return n;
  }
}
