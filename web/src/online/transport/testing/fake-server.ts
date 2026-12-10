/**
 * Fake signalling server for the unit tests of P4. Written from docs/plans/2026-12-06-signal-worker.spec.md
 * ("Wire protocol, version 2", "Presence, relay and the 200-token limit", "Rate limits", "Close codes"), not from the client.
 * Limits: it models the rules that the client tests need: hello, claim and replacement, subscribe with presence, relay, turn,
 * a small mailbox, the two token buckets, the abuse close and the ping answer. It stores no data between tests.
 */
import { LIMITS, b64urlByteLength, parseClientMessage, type ClientMessage, type IceServer, type RelayMode, type ServerMessage } from '../../../../../signal/src/protocol.ts';
import type { WebSocketLike } from '../ports.ts';
import type { Clock } from '../../contract.ts';

export interface Logged { at: number; text: string; msg: ClientMessage | null }

export class FakeConn {
  readonly received: Logged[] = [];
  readonly sent: { at: number; msg: ServerMessage | { t: 'pong' } }[] = [];
  claimed: string | null = null;
  readonly tokens = new Set<string>();
  closedByClient: { code: number; at: number } | null = null;
  closedByServer: number | null = null;
  rateLimited = 0;
  /** End of the connect delay (P3 spec, "Connect delay"): the time of `hello` plus `wait`. A billed frame before it is closed with 4002 (rule C5). */
  delayEnd = 0;
  /** Token buckets in milli-tokens. */
  #bucket: number;
  #bucketAt: number;
  constructor(readonly server: FakeSignalServer, readonly socket: FakeSocket, now: number) {
    this.#bucket = 20_000;
    this.#bucketAt = now;
  }
  takeConnToken(now: number): boolean {
    this.#bucket = Math.min(20_000, this.#bucket + (now - this.#bucketAt) * 5);
    this.#bucketAt = now;
    if (this.#bucket < 1000) return false;
    this.#bucket -= 1000;
    return true;
  }
  get open(): boolean {
    return this.closedByClient === null && this.closedByServer === null;
  }
  frames(): ClientMessage[];
  frames<T extends ClientMessage['t']>(t: T): Extract<ClientMessage, { t: T }>[];
  frames(t?: string): ClientMessage[] {
    return this.received.flatMap((r) => (r.msg && (t === undefined || r.msg.t === t) ? [r.msg] : []));
  }
}

export class FakeSocket implements WebSocketLike {
  onopen: WebSocketLike['onopen'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onerror: WebSocketLike['onerror'] = null;
  conn!: FakeConn;
  send(data: string): void {
    if (typeof data !== 'string') throw new Error('binary frame in a test that forbids it');
    this.conn.server.receive(this.conn, data);
  }
  close(code = 1005): void {
    if (!this.conn.open) return;
    this.conn.closedByClient = { code, at: this.conn.server.clock.now() };
    this.conn.server.dropped(this.conn);
  }
}

export interface ServerOptions {
  /** Delay of `hello` after the open event; `null`: never. */
  helloDelayMs: number | null;
  helloVersion: number;
  stun: IceServer[];
  /** Delay before the reply to a mailbox request. */
  mailboxDelayMs: () => number;
  answerPing: boolean;
  /** `turn` reply: credentials or an error code. */
  turn: { iceServers: IceServer[] } | { error: string; retryAfter?: number };
  refuseUpgrade: boolean;
  /** Delay of the `ok` to a claim. */
  claimDelayMs: number;
  /** Ignore every frame except ping and claim: the test answers by hand. */
  silent: boolean;
  /** The relay mode and the connect delay that `hello` announces (P3 spec, "Connect delay", "Relay mode and the WebSocket relay"). */
  relay: RelayMode;
  wait: number;
  /** A room that `room.open` creates: remaining time and bytes (P3 proposals: 7,200,000 ms and 4,000,000 bytes). */
  roomMs: number;
  roomBytes: number;
  /** `room.open` answers this error instead of a room. */
  roomError: string | null;
}

export class FakeSignalServer {
  readonly conns: FakeConn[] = [];
  readonly opts: ServerOptions = {
    helloDelayMs: 0,
    helloVersion: 2,
    stun: [{ urls: 'stun:stun.cloudflare.com:3478' }],
    mailboxDelayMs: () => 0,
    answerPing: true,
    turn: { iceServers: [{ urls: ['turn:turn.cloudflare.com:3478'], username: 'u', credential: 'c' }] },
    refuseUpgrade: false,
    claimDelayMs: 0,
    silent: false,
    relay: 'turn',
    wait: 3000,
    roomMs: 7_200_000,
    roomBytes: 4_000_000,
    roomError: null,
  };
  /** Rooms by token: expiry (fake time) and bytes used. */
  readonly rooms = new Map<string, { expiry: number; used: number; budget: number }>();
  /** Mailbox requests that the server received and has not answered yet, and the highest value seen. */
  mailboxInFlight = 0;
  maxMailboxInFlight = 0;
  /** Tokens that answer `token_full` when subscribed. */
  readonly fullTokens = new Set<string>();
  /** Shared bucket per IP pseudonym, in milli-tokens: capacity 40, refill 2 per second. */
  #pseudo = 40_000;
  #pseudoAt: number;
  readonly mailboxes = new Map<string, Record<string, string | null>>();
  attempts: number[] = [];
  /** Replies the test wants to withhold: `mailbox` requests are answered only when this is false. */
  holdMailboxReplies = false;
  constructor(readonly clock: Clock) {
    this.#pseudoAt = clock.now();
  }

  /** The `sockets` factory of the client. */
  readonly sockets = (_url: string): WebSocketLike => {
    this.attempts.push(this.clock.now());
    const s = new FakeSocket();
    const c = new FakeConn(this, s, this.clock.now());
    s.conn = c;
    this.conns.push(c);
    if (this.opts.refuseUpgrade) {
      queueMicrotask(() => this.closeFromServer(c, 1006));
      return s;
    }
    queueMicrotask(() => {
      if (!c.open) return;
      s.onopen?.();
      if (this.opts.helloDelayMs !== null)
        this.clock.setTimer(this.opts.helloDelayMs, () => {
          if (!c.open) return;
          c.delayEnd = this.clock.now() + this.opts.wait;
          this.send(c, { t: 'hello', v: this.opts.helloVersion as 2, stun: this.opts.stun, limits: LIMITS, relay: this.opts.relay, wait: this.opts.wait });
        });
    });
    return s;
  };

  get last(): FakeConn {
    return this.conns[this.conns.length - 1]!;
  }
  /** Connections that are open. */
  get live(): FakeConn[] {
    return this.conns.filter((c) => c.open);
  }

  send(c: FakeConn, m: ServerMessage | { t: 'pong' }): void {
    this.sendRaw(c, JSON.stringify(m), m);
  }
  sendRaw(c: FakeConn, text: string, logged?: ServerMessage | { t: 'pong' }): void {
    if (!c.open) return;
    c.sent.push({ at: this.clock.now(), msg: logged ?? (JSON.parse(text) as ServerMessage) });
    queueMicrotask(() => c.open && c.socket.onmessage?.({ data: text }));
  }
  closeFromServer(c: FakeConn, code: number): void {
    if (!c.open) return;
    c.closedByServer = code;
    this.dropped(c);
    queueMicrotask(() => c.socket.onclose?.({ code }));
  }
  dropped(c: FakeConn): void {
    for (const other of this.conns) {
      if (other === c || !other.open) continue;
      const off = [...c.tokens].filter((t) => other.tokens.has(t) && !this.#heldByOthers(t, c, other));
      c.tokens.clear();
      if (off.length > 0) this.send(other, { t: 'presence', on: [], off });
    }
    c.tokens.clear();
  }
  #heldByOthers(t: string, gone: FakeConn, except: FakeConn): boolean {
    return this.conns.some((x) => x !== gone && x !== except && x.open && x.tokens.has(t));
  }

  #pseudonymToken(): boolean {
    const now = this.clock.now();
    this.#pseudo = Math.min(40_000, this.#pseudo + (now - this.#pseudoAt) * 2);
    this.#pseudoAt = now;
    if (this.#pseudo < 1000) return false;
    this.#pseudo -= 1000;
    return true;
  }

  receive(c: FakeConn, text: string): void {
    const at = this.clock.now();
    if (!c.open) return;
    if (text === '{"t":"ping"}') {
      c.received.push({ at, text, msg: { t: 'ping' } });
      if (this.opts.answerPing) this.send(c, { t: 'pong' });
      return;
    }
    if (at < c.delayEnd) {
      c.received.push({ at, text, msg: null });
      this.closeFromServer(c, 4002); // rule C5: no billed frame before the connect delay has passed
      return;
    }
    if (new TextEncoder().encode(text).length > LIMITS.frame) {
      c.received.push({ at, text, msg: null });
      this.closeFromServer(c, 1009);
      return;
    }
    const parsed = parseClientMessage(text);
    c.received.push({ at, text, msg: parsed.ok ? parsed.msg : null });
    const reject = (code: string, id?: number, retryAfter?: number, token?: string): void => {
      this.send(c, { t: 'error', ...(id === undefined ? {} : { id }), code, ...(retryAfter === undefined ? {} : { retryAfter }), ...(token === undefined ? {} : { token }) } as ServerMessage);
    };
    // token buckets first (P3, "Client to server": the order of the checks)
    const okConn = c.takeConnToken(at);
    const okPseudo = okConn ? this.#pseudonymToken() : false;
    if (!okConn || !okPseudo) {
      c.rateLimited++;
      reject('rate_limited', parsed.ok ? parsed.msg.t !== 'ping' ? (parsed.msg as { id?: number }).id : undefined : parsed.id, 1, parsed.ok && parsed.msg.t === 'app' ? parsed.msg.token : undefined);
      if (c.rateLimited > 100) this.closeFromServer(c, 1008);
      return;
    }
    if (!parsed.ok) return reject(parsed.code, parsed.id);
    const m = parsed.msg;
    if (this.opts.silent && m.t !== 'claim') return;
    const id = (m as { id?: number }).id;
    const ok = (): void => this.send(c, id === undefined ? { t: 'ok' } : { t: 'ok', id });
    if (m.t === 'claim') {
      if (c.claimed !== null) return reject('bad_request', id);
      c.claimed = m.connId;
      const done = (): void => {
        if (!c.open) return;
        for (const o of this.conns) if (o !== c && o.open && o.claimed === m.connId) this.closeFromServer(o, 4000);
        ok();
      };
      if (this.opts.claimDelayMs > 0) this.clock.setTimer(this.opts.claimDelayMs, done);
      else done();
      return;
    }
    if (c.claimed === null) return reject('not_claimed', id);
    switch (m.t) {
      case 'subscribe': {
        if (c.tokens.size + m.tokens.length > LIMITS.tokens) return reject('too_many_tokens', id);
        if (m.tokens.some((t) => this.fullTokens.has(t) || this.conns.filter((x) => x !== c && x.open && x.tokens.has(t)).length >= 4)) return reject('token_full', id);
        for (const t of m.tokens) c.tokens.add(t);
        ok();
        const on = m.tokens.filter((t) => this.conns.some((x) => x !== c && x.open && x.tokens.has(t)));
        this.send(c, { t: 'presence', on, off: [] });
        for (const o of this.conns) if (o !== c && o.open) {
          const newly = m.tokens.filter((t) => o.tokens.has(t));
          if (newly.length) this.send(o, { t: 'presence', on: newly, off: [] });
        }
        return;
      }
      case 'unsubscribe':
        for (const t of m.tokens) c.tokens.delete(t);
        return ok();
      case 'relay': {
        if (!c.tokens.has(m.token)) return reject('not_subscribed', id);
        const peers = this.conns.filter((x) => x !== c && x.open && x.tokens.has(m.token));
        if (peers.length === 0) return reject('no_peer', id);
        for (const p of peers) this.send(p, { t: 'relay', token: m.token, blob: m.blob });
        return ok();
      }
      case 'turn': {
        if (this.opts.relay === 'ws') return reject('turn_unavailable', id);
        if (!c.tokens.has(m.token)) return reject('not_subscribed', id);
        if (!this.conns.some((x) => x !== c && x.open && x.tokens.has(m.token))) return reject('no_peer', id);
        const t = this.opts.turn;
        if ('error' in t) return reject(t.error, id, t.retryAfter);
        this.send(c, { t: 'turn', ...(id === undefined ? {} : { id }), iceServers: t.iceServers, ttl: 600 });
        return;
      }
      case 'room.open': {
        if (this.opts.relay === 'turn' || this.opts.roomError === 'room_unavailable') return reject('room_unavailable', id);
        if (!c.tokens.has(m.token)) return reject('not_subscribed', id);
        if (!this.conns.some((x) => x !== c && x.open && x.tokens.has(m.token))) return reject('no_peer', id);
        if (this.opts.roomError !== null) return reject(this.opts.roomError, id);
        let room = this.rooms.get(m.token);
        if (!room || room.expiry <= at) {
          room = { expiry: at + this.opts.roomMs, used: 0, budget: this.opts.roomBytes };
          this.rooms.set(m.token, room);
        }
        this.send(c, { t: 'room', ...(id === undefined ? {} : { id }), token: m.token, ms: room.expiry - at, bytes: room.budget - room.used });
        return;
      }
      case 'app': {
        // P3 spec, "The check at every relayed message": not_subscribed, no_room, expiry and budget close with 4005, no_peer; the error has no id
        if (!c.tokens.has(m.token)) return reject('not_subscribed', undefined, undefined, m.token);
        const room = this.rooms.get(m.token);
        if (!room) return reject('no_room', undefined, undefined, m.token);
        const n = b64urlByteLength(m.blob) ?? 0;
        if (at >= room.expiry || room.used + n > room.budget) return this.closeFromServer(c, 4005);
        const peers = this.conns.filter((x) => x !== c && x.open && x.tokens.has(m.token));
        if (peers.length === 0) return reject('no_peer', undefined, undefined, m.token);
        room.used += n;
        for (const p of peers) this.send(p, { t: 'app', token: m.token, blob: m.blob });
        return;
      }
      case 'mailbox.write':
      case 'mailbox.get':
      case 'mailbox.delete': {
        this.mailboxInFlight++;
        this.maxMailboxInFlight = Math.max(this.maxMailboxInFlight, this.mailboxInFlight);
        const reply = (): void => {
          this.mailboxInFlight--;
          if (!c.open) return;
          if (m.t === 'mailbox.get') {
            const box = this.mailboxes.get(m.inviteId);
            if (!box) return reject('mailbox_gone', id);
            this.send(c, { t: 'mailbox', ...(id === undefined ? {} : { id }), inviteId: m.inviteId, slots: box as never });
          } else if (m.t === 'mailbox.write') {
            let box = this.mailboxes.get(m.inviteId);
            if (!box) {
              if (m.slot !== 'offer') return reject('mailbox_gone', id);
              box = { offer: null, answer: null, confirm: null, sasOkB: null, sasOkA: null };
              this.mailboxes.set(m.inviteId, box);
            }
            if (box[m.slot] !== null) return reject('slot_taken', id);
            box[m.slot] = m.blob;
            ok();
          } else {
            if (!this.mailboxes.delete(m.inviteId)) return reject('mailbox_gone', id);
            ok();
          }
        };
        const run = (): void => (this.holdMailboxReplies ? void this.clock.setTimer(100, run) : reply());
        const d = this.opts.mailboxDelayMs();
        if (d <= 0) run();
        else this.clock.setTimer(d, run);
        return;
      }
      default:
        return reject('unknown_type', id);
    }
  }

  /** Helper for tests: put a blob on a token as if another connection had relayed it to `c`. */
  deliverRelay(c: FakeConn, token: string, blob: string): void {
    this.send(c, { t: 'relay', token, blob });
  }
  static blobOk(b: string): boolean {
    return b64urlByteLength(b) !== null;
  }
}
