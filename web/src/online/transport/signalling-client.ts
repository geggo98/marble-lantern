/**
 * The signalling client: one WebSocket to the Worker of the P3 spec, wire protocol version 2.
 *
 * Origin: docs/plans/2026-12-08-online-transport.spec.md, "Signalling client" (lifecycle, needs, subscriptions, mailbox requests,
 * pacing, error replies, close codes, ping); the P3 spec, "Wire protocol, version 2" and "Rules for the client" (C1 to C4).
 * Rationale: the client holds every rule that the service cannot check: it paces its billed frames below the service's buckets,
 * sends one mailbox request at a time, never reconnects on its own after 4000, and stops after ten attempts without a hello.
 * Limits: one connection per instance; the leader and follower tabs, the MailboxPort and the session logic sit above it.
 * Written without a log of any kind: a failure becomes a state or a reply, never a message.
 */
import { LIMITS, MAX_ID, RELAY_MODES, TURN_TTL_SECONDS, b64urlByteLength, b64urlDecode, b64urlEncode, isB16, isB32, SLOTS, type ClientMessage, type IceServer, type RelayMode } from '../../../../signal/src/protocol.ts';
import type { Clock, Slot } from '../contract.ts';
import { checkIceServers } from './ice-servers.ts';
import type { WebSocketLike } from './ports.ts';
import type { ConnectionState } from './states.ts';

export type NeedKind = 'presence' | 'lobby' | 'game' | 'pairing' | 'mailbox';
export type Reply =
  | { kind: 'ok' }
  | { kind: 'mailbox'; slots: Record<Slot, Uint8Array | null> }
  | { kind: 'turn'; iceServers: IceServer[] }
  | { kind: 'room'; ms: number; bytes: number }
  | { kind: 'error'; code: string; retryAfter?: number }
  | { kind: 'closed' }
  | { kind: 'timeout' };
export interface ClientEvents {
  state(s: ConnectionState): void;
  /** The connection is claimed and can carry requests; `stun` is the list of its `hello`. */
  claimed(stun: IceServer[]): void;
  presence(on: string[], off: string[]): void;
  relay(token: string, blob: Uint8Array): void;
  /** Tokens that the server refused with `token_full` after the split. */
  tokensFull(tokens: string[]): void;
  /** `too_many_tokens`: the client stops subscribing on this connection. */
  subscribeFault(): void;
  /** An `app` frame of the WebSocket relay (spec "WebSocket relay"). */
  app(token: string, blob: Uint8Array): void;
  /** An `error` without an `id`: the answer to an `app` frame (`not_subscribed`, `no_room`, `no_peer`, `rate_limited`). `token` is the room token of that frame; absent from an older service. */
  appError(code: string, token?: string): void;
}
export interface ClientDeps {
  url: string;
  sockets: (url: string) => WebSocketLike;
  clock: Clock;
  /** `connectionId(installSecret, day)` of the crypto module. */
  connectionId: (day: number) => Promise<Uint8Array>;
  /** Uniform in [0, 1): the jitter of the backoff. Not a protocol value, so `crypto.getRandomValues` is allowed (spec "Constraints"). */
  random?: () => number;
  events?: Partial<ClientEvents>;
  /**
   * Re-reads the consent before every socket (transport spec, "Consent gate": each step that opens a connection re-reads it). `false`: no socket is
   * opened; the owner has shut the client down or will. Absent: no check.
   */
  consent?: () => Promise<boolean>;
}
export type RequestBody =
  | { t: 'relay'; token: string; blob: string }
  | { t: 'turn'; token: string }
  | { t: 'room.open'; token: string }
  | { t: 'app'; token: string; blob: string }
  | { t: 'mailbox.get'; inviteId: string }
  | { t: 'mailbox.delete'; inviteId: string; cap: string }
  | ({ t: 'mailbox.write'; inviteId: string; blob: string } & ({ slot: 'offer' | 'answer'; verifier: string } | { slot: 'confirm' | 'sasOkB' | 'sasOkA'; cap: string }));

export const HELLO_TIMEOUT_MS = 10_000;
export const REPLY_TIMEOUT_MS = 15_000;
export const PING_INTERVAL_MS = 25_000;
export const PONG_TIMEOUT_MS = 10_000;
export const IDLE_CLOSE_MS = 30_000;
export const MAX_ATTEMPTS = 10;
/** The connect delay that `hello` may announce (P3 spec, "Connect delay"; owner decision D10). */
export const MIN_WAIT_MS = 3_000;
export const MAX_WAIT_MS = 60_000;
/** The WebSocket relay waits while the signalling socket buffers more than this (spec "WebSocket relay", bullet "Backpressure"). */
export const APP_BUFFER_HIGH = 1_048_576;
export const STABLE_MS = 60_000;
export const BACKOFF_MS = [1000, 2000, 4000, 8000, 16_000, 32_000, 60_000] as const;
export const LONG_DELAY_MS = 60_000;
export const NUDGE_SPACING_MS = 10_000;
/** Rule K4: a request that waits for a connection during a backoff wait is resolved after at most 20 s. */
export const WAIT_REQUEST_MS = 20_000;
/**
 * How long a request of a live session waits for the connection to come back: the hello timeout, the longest connect delay (60 s), the claim reply and the
 * first subscription pass, about 90 s (transport spec "Close codes and reconnect", row 4004; review finding of 2026-12-10).
 */
export const SESSION_WAIT_MS = 90_000;
export const MAX_CLIENT_FRAME = 32_768;
export const MAX_SERVER_FRAME = 131_072;
export const BUCKET_CAPACITY = 10;
const MAX_SUBSCRIBE_FRAMES = 16;
const PING_TEXT = '{"t":"ping"}';
const NEEDS_TOKEN: ReadonlySet<string> = new Set(['relay', 'turn', 'room.open', 'app']);
const DAY_MS = 86_400_000;
const ENC = new TextEncoder();

interface Item {
  body: RequestBody | { t: 'subscribe' | 'unsubscribe'; tokens: string[] };
  resolve: (r: Reply) => void;
  key?: string;
  mailbox: boolean;
  /** Called when the frame of this item leaves the device (not when it is queued). */
  onSent?: () => void;
  /** Pending requests that the client sends itself (subscriptions) are not rejected as RangeError but throw to the caller. */
  reject?: (e: unknown) => void;
}
interface Pending {
  item: Item | null;
  resolve: (r: Reply) => void;
  cancel: () => void;
  mailbox: boolean;
}

const isBlob = (b: unknown): b is string => typeof b === 'string' && (b64urlByteLength(b) ?? 0) > 0 && (b64urlByteLength(b) ?? 0) <= LIMITS.blob;
const isId = (v: unknown): v is number | undefined => v === undefined || (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_ID);

export class SignallingClient {
  readonly #d: ClientDeps;
  readonly #rand: () => number;
  #state: ConnectionState = { kind: 'idle' };
  #lastStateJson = '';
  #off = false;
  #needSeq = 0;
  readonly #needs = new Map<number, NeedKind>();
  #sock: WebSocketLike | null = null;
  #gen = 0;
  #phase: 'none' | 'hello' | 'delayed' | 'claiming' | 'online' = 'none';
  #relay: RelayMode = 'ws'; // owner decision R1 (ADR 0008): the committed mode, until a hello says otherwise
  #readyWaiters: ((ok: boolean) => void)[] = [];
  #stun: IceServer[] = [];
  #helloAt = 0;
  #connTimers = new Set<() => void>();
  #cancelBackoff: (() => void) | null = null;
  #cancelIdle: (() => void) | null = null;
  #cancelPong: (() => void) | null = null;
  #cancelPing: (() => void) | null = null;
  #cancelPump: (() => void) | null = null;
  #dormant = false;
  #attempt = 0; // attempts in this series, shown in `connecting`
  #noHello = 0; // attempts in a row that ended before a valid hello
  #backoffIdx = 0;
  #minDelay = 0;
  #floorAt = 0; // the time before which no reconnect may start after a close that demands a minimum delay
  #lastNudge = -Infinity;
  #nextId = 0;
  readonly #pending = new Map<number, Pending>();
  #q1: Item[] = [];
  #q2: Item[] = [];
  #mbQueue: Item[] = [];
  #mbInFlight = false;
  #bucket = BUCKET_CAPACITY * 1000;
  #bucketAt = 0;
  #pausedUntil = 0;
  #desired: string[] = [];
  readonly #held = new Set<string>();
  readonly #full = new Set<string>();
  #halted = false;
  #syncing = false;
  /** The first subscription pass of this connection is over: frames that need a held token (relay, turn, room.open, app) leave only now. */
  #subscribed = false;
  #checking = false; // the consent check of a connect is running

  constructor(deps: ClientDeps) {
    this.#d = deps;
    this.#rand = deps.random ?? (() => globalThis.crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32);
  }

  state(): ConnectionState {
    return this.#state;
  }
  stun(): IceServer[] {
    return this.#stun;
  }
  /** The relay mode of the `hello` of this connection (`ws` until a hello has arrived, owner decision R1). */
  relayMode(): RelayMode {
    return this.#relay;
  }
  /** Bytes that the socket has queued and not sent; 0 without a socket. */
  bufferedAmount(): number {
    return this.#sock?.bufferedAmount ?? 0;
  }

  // ------------------------------------------------------------------------------------------------ needs and demand

  acquire(kind: NeedKind): () => void {
    if (this.#off) return () => undefined;
    const id = this.#needSeq++;
    this.#needs.set(id, kind);
    this.#evaluate(); // never leaves `unreachable`: only `retryNow()` does (spec "Close codes and reconnect"; criterion 50)
    return () => {
      if (this.#needs.delete(id)) this.#evaluate();
    };
  }

  /** The token set that the owner wants held. The client diffs it against the held set. */
  setDesiredTokens(tokens: string[]): void {
    if (this.#off) return;
    this.#desired = [...new Set(tokens)];
    for (const t of [...this.#full]) if (!this.#desired.includes(t)) this.#full.delete(t);
    this.#evaluate();
    void this.#sync();
  }

  /**
   * The user's "Reconnect" (spec "Close codes and reconnect"). In `unreachable` and `ended` it starts attempt 1 of the backoff. In `waiting` it
   * shortens the wait to 1 s, at most once per 10 s and never below the 60 s after 1003, 1008 or 1009 (the rule of `nudge`).
   */
  retryNow(): void {
    if (this.#off || this.#needs.size === 0) return;
    const k = this.#state.kind;
    if (k === 'unreachable' || k === 'ended') this.#restartSeries();
    else if (k === 'waiting') this.nudge();
  }

  /**
   * A live session must send a signalling blob (a `0x06`, a `0x08`, a `turn` or a `room.open`): after close 4004 the client then connects on
   * its own with attempt 1 (P3 rule C6; spec "Close codes and reconnect"). After 4002, 4003 and 4005 it does nothing.
   */
  wake(): void {
    const s = this.#state;
    if (!this.#off && s.kind === 'ended' && s.cause === 'idle') this.#restartSeries();
  }

  /** Resolves `true` when the connection is online and its subscriptions have been sent, `false` after `ms` or when the client is shut down. */
  ready(ms: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      if (this.#off) return resolve(false);
      if (this.#phase === 'online' && !this.#syncing) return resolve(true);
      let cancel: () => void = () => undefined;
      const w = (ok: boolean): void => {
        cancel();
        resolve(ok);
      };
      cancel = this.#d.clock.setTimer(ms, () => {
        const i = this.#readyWaiters.indexOf(w);
        if (i >= 0) this.#readyWaiters.splice(i, 1);
        resolve(false);
      });
      this.#readyWaiters.push(w);
    });
  }
  #notifyReady(): void {
    if (this.#phase !== 'online' || this.#syncing) return;
    for (const w of this.#readyWaiters.splice(0)) w(true);
  }

  /**
   * The installation secret changed (reset of the online identity): the connection that claimed the old connection ID is closed and the held and
   * desired tokens are dropped, so that nothing the service sees links the new identity to the old ID. A new connection claims the new ID before the
   * owner sets the new token set (ADR 0007, Controls, row "Reset online identity").
   */
  renewClaim(): void {
    if (this.#off) return;
    this.#desired = [];
    if (this.#sock || this.#phase !== 'none') {
      this.#cancelIdle?.();
      this.#cancelIdle = null;
      this.#goIdle();
    }
    this.#evaluate();
  }

  /** After close 4000: the user moved the online mode to this tab (`takeOver`). */
  resume(): void {
    if (this.#off || this.#state.kind !== 'replaced') return;
    this.#restartSeries();
  }

  /** A browser `online` event or a page that became visible: shortens a running wait to 1 s, at most once per 10 s. */
  nudge(): void {
    const s = this.#state;
    const now = this.#d.clock.now();
    const target = Math.max(now + 1000, this.#floorAt); // the first delay after 1003, 1008 and 1009 is at least 60 s, nudge or not
    if (this.#off || s.kind !== 'waiting' || s.retryAt <= target || now - this.#lastNudge < NUDGE_SPACING_MS) return;
    this.#lastNudge = now;
    this.#cancelBackoff?.();
    this.#set({ kind: 'waiting', cause: s.cause, retryAt: target });
    this.#cancelBackoff = this.#d.clock.setTimer(target - now, () => this.#onBackoff());
  }

  shutdown(): void {
    if (this.#off) return;
    this.#off = true;
    this.#teardown('closed');
    if (this.#sock) this.#closeSocket(1000);
    this.#cancelBackoff?.();
    this.#cancelBackoff = null;
    this.#cancelIdle?.();
    this.#cancelIdle = null;
    this.#needs.clear();
    for (const w of this.#readyWaiters.splice(0)) w(false);
    this.#set({ kind: 'off' });
  }

  #hasDemand(): boolean {
    return this.#desired.length > 0 || this.#held.size > 0 || this.#mbQueue.length + this.#q1.length + this.#q2.length > 0;
  }

  /** Decides whether to connect, stay or go idle after a change of needs or demand. */
  #evaluate(): void {
    if (this.#off) return;
    const needs = this.#needs.size > 0;
    const s = this.#state.kind;
    if (s === 'idle') {
      if (needs && (!this.#dormant || this.#hasDemand())) this.#connect(true);
      if (!needs) this.#dormant = false;
      return;
    }
    if (s === 'online') {
      if (!needs && !this.#hasDemand()) {
        this.#cancelIdle ??= this.#d.clock.setTimer(IDLE_CLOSE_MS, () => this.#onIdleTimer());
      } else {
        this.#cancelIdle?.();
        this.#cancelIdle = null;
      }
    }
  }

  #onIdleTimer(): void {
    this.#cancelIdle = null;
    if (this.#off || this.#state.kind !== 'online' || this.#needs.size > 0 || this.#hasDemand()) return;
    this.#goIdle();
  }

  #goIdle(): void {
    this.#ownClose(1000);
    this.#cancelBackoff?.();
    this.#cancelBackoff = null;
    this.#set({ kind: 'idle' });
  }

  #restartSeries(): void {
    this.#cancelBackoff?.();
    this.#cancelBackoff = null;
    this.#noHello = 0;
    this.#backoffIdx = 0;
    this.#minDelay = 0;
    this.#dormant = false;
    this.#set({ kind: 'idle' });
    this.#connect(true);
  }

  // ------------------------------------------------------------------------------------------------ connection

  #set(s: ConnectionState): void {
    const j = JSON.stringify(s);
    this.#state = s;
    if (j === this.#lastStateJson) return;
    this.#lastStateJson = j;
    this.#d.events?.state?.(s);
  }

  #timer(ms: number, run: () => void): void {
    let cancel: () => void = () => undefined;
    cancel = this.#d.clock.setTimer(ms, () => {
      this.#connTimers.delete(cancel);
      run();
    });
    this.#connTimers.add(cancel);
  }

  #connect(fresh: boolean): void {
    if (this.#off || this.#sock || this.#checking) return;
    if (fresh) this.#attempt = this.#noHello;
    this.#attempt++;
    this.#set({ kind: 'connecting', attempt: this.#attempt });
    const gen = ++this.#gen;
    this.#phase = 'hello';
    this.#bucket = BUCKET_CAPACITY * 1000;
    this.#bucketAt = this.#d.clock.now();
    this.#pausedUntil = 0;
    this.#nextId = 0;
    const check = this.#d.consent;
    if (!check) return this.#open(gen);
    this.#checking = true;
    void check().then(
      (ok) => ok,
      () => false, // a check that cannot answer gives no consent
    ).then((ok) => {
      this.#checking = false;
      if (!ok || this.#off || gen !== this.#gen) return; // no consent: the owner shuts the client down; no socket is opened
      this.#open(gen);
    });
  }

  #open(gen: number): void {
    let sock: WebSocketLike;
    try {
      sock = this.#d.sockets(this.#d.url);
    } catch {
      this.#phase = 'none';
      this.#afterClose({ cause: 'network', reachedHello: false });
      return;
    }
    this.#sock = sock;
    sock.onmessage = (ev) => this.#onMessage(gen, ev.data);
    sock.onclose = (ev) => this.#onServerClose(gen, ev.code);
    sock.onerror = () => undefined; // a `close` event follows; the cause is reported there
    this.#timer(HELLO_TIMEOUT_MS, () => this.#failOwn(gen, 'network'));
  }

  #failOwn(gen: number, cause: 'network' | 'protocol'): void {
    if (gen !== this.#gen || !this.#sock) return;
    const reached = this.#phase === 'delayed' || this.#phase === 'claiming' || this.#phase === 'online' ? this.#helloValid : false;
    this.#ownClose(1000);
    this.#afterClose({ cause, reachedHello: reached, timedOut: false });
  }
  #helloValid = false;

  /** Closes the socket from our side: late events of it are ignored from now on. */
  #closeSocket(code: number): void {
    const sock = this.#sock;
    this.#sock = null;
    this.#gen++;
    if (sock) {
      sock.onmessage = null;
      sock.onclose = null;
      sock.onerror = null;
      try {
        sock.close(code);
      } catch {
        // a socket that cannot close is already gone
      }
    }
  }

  #ownClose(code: number): void {
    this.#closeSocket(code);
    this.#teardown('closed');
  }

  #onServerClose(gen: number, code: number): void {
    if (gen !== this.#gen) return;
    this.#sock = null;
    this.#gen++;
    const reached = this.#helloValid;
    this.#teardown('closed');
    switch (code) {
      case 1003:
      case 1009:
        return this.#afterClose({ cause: 'protocol', reachedHello: reached, minDelay: LONG_DELAY_MS });
      case 1008:
        return this.#afterClose({ cause: 'rate-limited', reachedHello: reached, minDelay: LONG_DELAY_MS });
      case 4000:
        return this.#afterClose({ cause: 'network', reachedHello: reached, terminal: 'replaced' });
      case 4001:
        return this.#afterClose({ cause: 'network', reachedHello: reached, terminal: 'dormant' });
      case 4002:
        return this.#afterClose({ cause: 'network', reachedHello: reached, terminal: 'ended', endCause: 'delay' });
      case 4003:
        return this.#afterClose({ cause: 'network', reachedHello: reached, terminal: 'ended', endCause: 'traffic' });
      case 4004:
        return this.#afterClose({ cause: 'network', reachedHello: reached, terminal: 'ended', endCause: 'idle' });
      case 4005:
        return this.#afterClose({ cause: 'network', reachedHello: reached, terminal: 'ended', endCause: 'relay-limit' });
      default:
        return this.#afterClose({ cause: 'network', reachedHello: reached });
    }
  }

  /** Cancels connection timers and resolves everything that is in flight. */
  #teardown(as: 'closed'): void {
    for (const c of this.#connTimers) c();
    this.#connTimers.clear();
    this.#cancelPong?.();
    this.#cancelPong = null;
    this.#cancelPing?.();
    this.#cancelPing = null;
    this.#cancelPump?.();
    this.#cancelPump = null;
    this.#phase = 'none';
    const pend = [...this.#pending.values()];
    this.#pending.clear();
    for (const p of pend) {
      p.cancel();
      p.resolve({ kind: as });
    }
    for (const q of [this.#q1, this.#q2, this.#mbQueue]) {
      for (const it of q.splice(0)) it.resolve({ kind: as });
    }
    this.#mbInFlight = false;
    this.#subscribed = false;
    this.#held.clear();
    this.#full.clear();
    this.#halted = false;
  }

  #afterClose(info: { cause: 'network' | 'protocol' | 'rate-limited'; reachedHello: boolean; minDelay?: number; terminal?: 'replaced' | 'dormant' | 'ended'; endCause?: 'delay' | 'traffic' | 'idle' | 'relay-limit'; timedOut?: boolean }): void {
    const now = this.#d.clock.now();
    const wasStable = info.reachedHello && now - this.#helloAt >= STABLE_MS;
    this.#helloValid = false;
    this.#cancelIdle?.();
    this.#cancelIdle = null;
    if (this.#off) return;
    if (wasStable) this.#backoffIdx = 0;
    this.#noHello = info.reachedHello ? 0 : this.#noHello + 1;
    if (info.terminal === 'replaced') return this.#set({ kind: 'replaced' });
    if (info.terminal === 'ended') return this.#set({ kind: 'ended', cause: info.endCause! });
    if (info.terminal === 'dormant') {
      this.#dormant = true;
      this.#set({ kind: 'idle' });
      this.#evaluate();
      return;
    }
    if (this.#noHello >= MAX_ATTEMPTS) return this.#set({ kind: 'unreachable' });
    const base = BACKOFF_MS[Math.min(this.#backoffIdx, BACKOFF_MS.length - 1)]!;
    this.#backoffIdx++;
    const factor = 0.8 + 0.4 * this.#rand();
    const delay = Math.max(Math.round(base * factor * 1000) / 1000, info.minDelay ?? 0);
    this.#floorAt = now + (info.minDelay ?? 0);
    this.#set({ kind: 'waiting', cause: info.cause, retryAt: now + delay });
    this.#cancelBackoff?.();
    this.#cancelBackoff = this.#d.clock.setTimer(delay, () => this.#onBackoff());
  }

  #onBackoff(): void {
    this.#cancelBackoff = null;
    if (this.#off) return;
    if (this.#needs.size === 0 && !this.#hasDemandAfterClose()) {
      // rule K4: no need, no connection: what waited in the queues resolves now and is never sent on a later connection
      for (const q of [this.#q1, this.#q2, this.#mbQueue]) for (const it of q.splice(0)) it.resolve({ kind: 'closed' });
      this.#set({ kind: 'idle' });
      return;
    }
    this.#connect(false);
  }
  #hasDemandAfterClose(): boolean {
    return this.#desired.length > 0;
  }

  // ------------------------------------------------------------------------------------------------ incoming frames

  #onMessage(gen: number, data: unknown): void {
    if (gen !== this.#gen) return;
    if (typeof data !== 'string' || data.length > MAX_SERVER_FRAME) return this.#failOwn(gen, 'protocol');
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch {
      return this.#failOwn(gen, 'protocol');
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || typeof (raw as { t?: unknown }).t !== 'string') return this.#failOwn(gen, 'protocol');
    const m = raw as Record<string, unknown> & { t: string };
    if (this.#phase === 'hello') {
      if (m.t !== 'hello' || m.v !== 2 || typeof m.limits !== 'object' || m.limits === null) return this.#failOwn(gen, 'protocol');
      const stun = checkIceServers(m.stun, 'hello'); // the rule for ICE servers: pinned hosts, one entry, no credential
      const relay = RELAY_MODES.find((r) => r === m.relay);
      const wait = m.wait;
      if (stun === null || relay === undefined || typeof wait !== 'number' || !Number.isInteger(wait) || wait < MIN_WAIT_MS || wait > MAX_WAIT_MS) return this.#failOwn(gen, 'protocol');
      this.#onHello(gen, stun, relay, wait);
      return;
    }
    switch (m.t) {
      case 'hello':
        return this.#failOwn(gen, 'protocol');
      case 'ok':
        if (!isId(m.id)) return this.#failOwn(gen, 'protocol');
        return this.#reply(m.id, { kind: 'ok' });
      case 'pong':
        this.#cancelPong?.();
        this.#cancelPong = null;
        return;
      case 'presence': {
        const ok = (a: unknown): a is string[] => Array.isArray(a) && a.every(isB16);
        if (!ok(m.on) || !ok(m.off)) return this.#failOwn(gen, 'protocol');
        this.#d.events?.presence?.(m.on, m.off);
        return;
      }
      case 'relay': {
        if (!isB16(m.token) || !isBlob(m.blob)) return this.#failOwn(gen, 'protocol');
        this.#d.events?.relay?.(m.token, b64urlDecode(m.blob)!);
        return;
      }
      case 'mailbox': {
        const slots = m.slots as Record<string, unknown> | undefined;
        if (!isId(m.id) || !isB32(m.inviteId) || typeof slots !== 'object' || slots === null) return this.#failOwn(gen, 'protocol');
        const out = {} as Record<Slot, Uint8Array | null>;
        for (const s of SLOTS) {
          const v = slots[s];
          if (v === null) out[s] = null;
          else if (isBlob(v)) out[s] = b64urlDecode(v);
          else return this.#failOwn(gen, 'protocol');
        }
        return this.#reply(m.id, { kind: 'mailbox', slots: out });
      }
      case 'turn':
        if (!isId(m.id) || !Array.isArray(m.iceServers) || typeof m.ttl !== 'number' || m.ttl !== TURN_TTL_SECONDS) return this.#failOwn(gen, 'protocol');
        {
          const servers = checkIceServers(m.iceServers, 'turn');
          // a list that breaks the rule counts as a failed `turn` (line D), not as a protocol fault of the connection
          return this.#reply(m.id, servers === null ? { kind: 'error', code: 'ice_servers_refused' } : { kind: 'turn', iceServers: servers });
        }
      case 'room': {
        const ok = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;
        if (!isId(m.id) || !isB16(m.token) || !ok(m.ms) || !ok(m.bytes)) return this.#failOwn(gen, 'protocol');
        return this.#reply(m.id, { kind: 'room', ms: m.ms, bytes: m.bytes });
      }
      case 'app':
        if (!isB16(m.token) || !isBlob(m.blob)) return this.#failOwn(gen, 'protocol');
        this.#d.events?.app?.(m.token, b64urlDecode(m.blob)!);
        return;
      case 'error': {
        if (!isId(m.id) || typeof m.code !== 'string') return this.#failOwn(gen, 'protocol');
        if (m.token !== undefined && !isB16(m.token)) return this.#failOwn(gen, 'protocol');
        if (m.code === 'rate_limited' && m.retryAfter !== undefined && !(Number.isInteger(m.retryAfter) && (m.retryAfter as number) >= 1 && (m.retryAfter as number) <= 60)) return this.#failOwn(gen, 'protocol');
        if (m.id === undefined) {
          // the service answers an `app` frame without an id; a refused frame is dropped, and rate_limited pauses the billed frames like any other (rule C2)
          if (m.code === 'rate_limited') this.#pausedUntil = Math.max(this.#pausedUntil, this.#d.clock.now() + ((m.retryAfter as number | undefined) ?? 1) * 1000);
          this.#d.events?.appError?.(m.code, m.token as string | undefined);
          return;
        }
        const retryAfter = typeof m.retryAfter === 'number' && m.retryAfter >= 0 ? m.retryAfter : undefined;
        if (m.code === 'rate_limited') this.#pausedUntil = Math.max(this.#pausedUntil, this.#d.clock.now() + (retryAfter ?? 1) * 1000);
        this.#reply(m.id, { kind: 'error', code: m.code, ...(retryAfter === undefined ? {} : { retryAfter }) });
        if (m.code === 'not_claimed') this.#failOwn(gen, 'network');
        return;
      }
      default:
        return; // unknown `t`: ignored (P3 spec, "Transport", row "Unknown fields")
    }
  }

  #onHello(gen: number, stun: IceServer[], relay: RelayMode, wait: number): void {
    this.#helloValid = true;
    this.#helloAt = this.#d.clock.now();
    this.#stun = stun;
    this.#relay = relay;
    for (const c of this.#connTimers) c();
    this.#connTimers.clear();
    this.#phase = 'delayed';
    this.#schedulePing(gen);
    // the connect delay (D10): no billed frame before `readyAt`; requests that arrive meanwhile wait in the queues; the exact ping may go out
    const readyAt = this.#helloAt + wait;
    this.#set({ kind: 'delayed', attempt: this.#attempt, readyAt });
    this.#timer(wait, () => this.#startClaim(gen));
  }

  #startClaim(gen: number): void {
    if (gen !== this.#gen || this.#phase !== 'delayed') return;
    this.#phase = 'claiming';
    const day = Math.floor(this.#d.clock.now() / DAY_MS);
    void this.#d.connectionId(day).then(
      (id) => {
        if (gen !== this.#gen || this.#phase !== 'claiming') return;
        this.#sendClaim(gen, b64urlEncode(id));
      },
      () => this.#failOwn(gen, 'network'),
    );
    this.#timer(REPLY_TIMEOUT_MS, () => this.#failOwn(gen, 'network')); // claim without reply
  }

  #sendClaim(gen: number, connId: string): void {
    this.#spend();
    const id = this.#nextId++;
    this.#sock?.send(JSON.stringify({ t: 'claim', id, connId } satisfies ClientMessage));
    this.#pending.set(id, {
      item: null,
      mailbox: false,
      cancel: () => undefined,
      resolve: (r) => {
        if (gen !== this.#gen) return;
        if (r.kind === 'ok') this.#onClaimed(gen);
        else if (r.kind === 'error') this.#failOwn(gen, 'network');
      },
    });
  }

  #onClaimed(gen: number): void {
    for (const c of this.#connTimers) c(); // the claim timer
    this.#connTimers.clear();
    this.#phase = 'online';
    this.#schedulePing(gen);
    this.#set({ kind: 'online' });
    this.#d.events?.claimed?.(this.#stun);
    this.#evaluate();
    void this.#sync();
    this.#pump();
  }

  #schedulePing(gen: number): void {
    if (this.#cancelPing) return; // one self-renewing timer for the whole life of the connection
    const tick = (): void => {
      this.#cancelPing = null;
      if (gen !== this.#gen || !this.#sock) return;
      try {
        this.#sock.send(PING_TEXT); // the exact string takes no token of the bucket
      } catch {
        return;
      }
      this.#cancelPong?.();
      this.#cancelPong = this.#d.clock.setTimer(PONG_TIMEOUT_MS, () => {
        this.#cancelPong = null;
        this.#failOwn(gen, 'network');
      });
      this.#cancelPing = this.#d.clock.setTimer(PING_INTERVAL_MS, tick);
    };
    this.#cancelPing = this.#d.clock.setTimer(PING_INTERVAL_MS, tick);
  }

  // ------------------------------------------------------------------------------------------------ requests and pacing

  #reply(id: number | undefined, r: Reply): void {
    if (id === undefined) return;
    const p = this.#pending.get(id);
    if (!p) return;
    this.#pending.delete(id);
    p.cancel();
    if (p.mailbox) {
      this.#mbInFlight = false;
    }
    p.resolve(r);
    this.#pump();
  }

  /** Public request: a relay, a TURN request or a mailbox request. */
  request(body: RequestBody, opts?: { session?: boolean }): Promise<Reply> {
    return new Promise<Reply>((resolve, reject) => {
      if (opts?.session) this.wake(); // a live session needs this blob: after 4004 the client connects on its own (P3 rule C6)
      const s = this.#state.kind;
      if (this.#off || s === 'replaced' || s === 'unreachable' || s === 'ended' || s === 'off') return resolve({ kind: 'closed' });
      if (s === 'idle' && this.#needs.size === 0) return resolve({ kind: 'closed' });
      const mailbox = body.t.startsWith('mailbox.');
      const item: Item = { body, resolve, mailbox, reject };
      const queue = mailbox ? this.#mbQueue : this.#q1;
      if (s === 'waiting') {
        // rule K4: a request waits for the connection at most 20 s, a request of a live session at most 90 s; a later connection never carries it after that
        const cancel = this.#d.clock.setTimer(opts?.session ? SESSION_WAIT_MS : WAIT_REQUEST_MS, () => {
          const i = queue.indexOf(item);
          if (i >= 0) queue.splice(i, 1)[0]!.resolve({ kind: 'closed' });
        });
        const inner = item.resolve;
        item.resolve = (r) => (cancel(), inner(r));
      }
      queue.push(item);
      if (s === 'idle') this.#evaluate();
      else this.#pump();
    });
  }

  /** Presence ping or pong: waits in the second queue; a newer item with the same key replaces an older one. */
  sendPresence(key: string, token: string, blob: Uint8Array, onSent?: () => void): Promise<Reply> {
    return new Promise<Reply>((resolve, reject) => {
      const s = this.#state.kind;
      if (this.#off || s === 'idle' || s === 'replaced' || s === 'unreachable' || s === 'ended' || s === 'off') return resolve({ kind: 'closed' });
      const item: Item = { body: { t: 'relay', token, blob: b64urlEncode(blob) }, resolve, mailbox: false, key, reject, onSent };
      const i = this.#q2.findIndex((x) => x.key === key);
      if (i >= 0) this.#q2.splice(i, 1, item)[0]!.resolve({ kind: 'closed' });
      else this.#q2.push(item);
      this.#pump();
    });
  }

  /**
   * One `app` frame of the WebSocket relay: waits in the first queue like every billed frame, takes a token of the bucket and has no reply.
   * Resolves `ok` when the frame has left the device, `closed` when the connection closed first. While the socket buffers more than
   * 1,048,576 bytes it waits (spec "WebSocket relay", bullet "Backpressure").
   */
  async sendApp(token: string, blob: Uint8Array): Promise<Reply> {
    while (this.bufferedAmount() > APP_BUFFER_HIGH) {
      await new Promise<void>((res) => void this.#d.clock.setTimer(50, res));
      if (this.#off) return { kind: 'closed' };
    }
    return new Promise<Reply>((resolve, reject) => {
      const s = this.#state.kind;
      if (this.#off || s === 'idle' || s === 'replaced' || s === 'unreachable' || s === 'ended' || s === 'off' || s === 'waiting') return resolve({ kind: 'closed' });
      this.#q1.push({ body: { t: 'app', token, blob: b64urlEncode(blob) }, resolve, mailbox: false, reject });
      this.#pump();
    });
  }

  #refill(): void {
    const now = this.#d.clock.now();
    this.#bucket = Math.min(BUCKET_CAPACITY * 1000, this.#bucket + (now - this.#bucketAt));
    this.#bucketAt = now;
  }
  #spend(): void {
    this.#refill();
    this.#bucket -= 1000;
  }

  #pump(): void {
    if (this.#phase !== 'online' || !this.#sock) return;
    for (;;) {
      if (!this.#mbInFlight && this.#mbQueue.length > 0) {
        this.#mbInFlight = true;
        this.#q1.push(this.#mbQueue.shift()!);
      }
      // a frame that needs a held token waits for the first subscription pass: after a reconnect no token is held yet
      const held = (it: Item): boolean => !this.#subscribed && NEEDS_TOKEN.has(it.body.t);
      const i1 = this.#q1.findIndex((it) => !held(it));
      const from = i1 >= 0 ? this.#q1 : this.#subscribed ? this.#q2 : null;
      const item = from === null ? undefined : from[i1 >= 0 ? i1 : 0];
      if (!item || from === null) return;
      const now = this.#d.clock.now();
      let wait = 0;
      if (now < this.#pausedUntil) wait = this.#pausedUntil - now;
      else {
        this.#refill();
        if (this.#bucket < 1000) wait = 1000 - this.#bucket;
      }
      if (wait > 0) {
        this.#cancelPump?.();
        this.#cancelPump = this.#d.clock.setTimer(wait, () => {
          this.#cancelPump = null;
          this.#pump();
        });
        return;
      }
      from.splice(i1 >= 0 ? i1 : 0, 1);
      const isApp = item.body.t === 'app';
      const text = JSON.stringify(isApp ? item.body : { ...item.body, id: this.#nextId });
      if (ENC.encode(text).length > MAX_CLIENT_FRAME) {
        if (item.mailbox) this.#mbInFlight = false;
        item.reject?.(new RangeError('signalling frame longer than 32,768 bytes'));
        continue;
      }
      if (isApp) {
        // an `app` frame has no id and no reply (P3 spec, row `app`): it is done when it has left
        this.#bucket -= 1000;
        try {
          this.#sock.send(text);
        } catch {
          return this.#failOwn(this.#gen, 'network');
        }
        item.resolve({ kind: 'ok' });
        continue;
      }
      const id = this.#nextId++;
      this.#bucket -= 1000;
      const gen = this.#gen;
      this.#pending.set(id, {
        item,
        mailbox: item.mailbox,
        resolve: item.resolve,
        cancel: this.#d.clock.setTimer(REPLY_TIMEOUT_MS, () => this.#onReplyTimeout(gen, id)),
      });
      try {
        this.#sock.send(text);
      } catch {
        return this.#failOwn(gen, 'network');
      }
      item.onSent?.();
    }
  }

  #onReplyTimeout(gen: number, id: number): void {
    if (gen !== this.#gen) return;
    const p = this.#pending.get(id);
    if (!p) return;
    this.#pending.delete(id);
    if (p.mailbox) this.#mbInFlight = false;
    p.resolve({ kind: 'timeout' });
    this.#failOwn(gen, 'network');
  }

  // ------------------------------------------------------------------------------------------------ subscriptions

  async #req(body: { t: 'subscribe' | 'unsubscribe'; tokens: string[] }, gen: number): Promise<Reply> {
    return new Promise<Reply>((resolve) => {
      if (gen !== this.#gen || this.#phase !== 'online') return resolve({ kind: 'closed' });
      this.#q1.push({ body, resolve, mailbox: false });
      this.#pump();
    });
  }

  async #sync(): Promise<void> {
    try {
      await this.#syncOnce();
    } finally {
      if (this.#phase === 'online' && !this.#syncing && !this.#subscribed) {
        this.#subscribed = true;
        this.#pump(); // what waited for the first subscription pass leaves now
      }
      this.#notifyReady();
    }
  }

  async #syncOnce(): Promise<void> {
    if (this.#syncing || this.#phase !== 'online' || this.#halted) return;
    this.#syncing = true;
    const gen = this.#gen;
    try {
      for (;;) {
        if (gen !== this.#gen || this.#halted) return;
        const target = this.#desired.filter((t) => !this.#full.has(t));
        const drop = [...this.#held].filter((t) => !target.includes(t));
        const add = target.filter((t) => !this.#held.has(t));
        if (drop.length === 0 && add.length === 0) return;
        for (let i = 0; i < drop.length; i += LIMITS.tokens) {
          const chunk = drop.slice(i, i + LIMITS.tokens);
          const r = await this.#req({ t: 'unsubscribe', tokens: chunk }, gen);
          if (r.kind !== 'ok') return;
          for (const t of chunk) this.#held.delete(t);
        }
        const budget = { frames: 0 };
        for (let i = 0; i < add.length; i += LIMITS.tokens) {
          if (gen !== this.#gen) return;
          const progressed = await this.#subscribe(add.slice(i, i + LIMITS.tokens), budget, gen);
          if (!progressed) break;
        }
        // tokens that the budget left unresolved stay out until the next change
        const unresolved = this.#desired.filter((t) => !this.#held.has(t) && !this.#full.has(t));
        if (budget.frames >= MAX_SUBSCRIBE_FRAMES && unresolved.length > 0) {
          for (const t of unresolved) this.#full.add(t);
          this.#d.events?.tokensFull?.(unresolved);
        }
        if (this.#state.kind !== 'online') return;
        if (this.#desired.filter((t) => !this.#full.has(t) && !this.#held.has(t)).length === 0 && [...this.#held].every((t) => this.#desired.includes(t))) return;
        if (add.length > 0 && add.every((t) => !this.#held.has(t) && !this.#full.has(t))) return; // nothing helped: wait for the next change
      }
    } finally {
      this.#syncing = false;
    }
    void gen;
  }

  /** Subscribes `tokens`; after `token_full` it splits the set in halves. Returns false when the sync must stop. */
  async #subscribe(tokens: string[], budget: { frames: number }, gen: number): Promise<boolean> {
    if (tokens.length === 0) return true;
    if (budget.frames >= MAX_SUBSCRIBE_FRAMES) return false;
    budget.frames++;
    const r = await this.#req({ t: 'subscribe', tokens }, gen);
    if (gen !== this.#gen) return false;
    if (r.kind === 'ok') {
      for (const t of tokens) this.#held.add(t);
      return true;
    }
    if (r.kind === 'error' && r.code === 'token_full') {
      if (tokens.length === 1) {
        this.#full.add(tokens[0]!);
        this.#d.events?.tokensFull?.([tokens[0]!]);
        return true;
      }
      const mid = Math.ceil(tokens.length / 2);
      const a = await this.#subscribe(tokens.slice(0, mid), budget, gen);
      const b = await this.#subscribe(tokens.slice(mid), budget, gen);
      return a && b;
    }
    if (r.kind === 'error' && r.code === 'too_many_tokens') {
      this.#halted = true;
      this.#d.events?.subscribeFault?.();
    }
    return false;
  }
}
