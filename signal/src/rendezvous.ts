// The Durable Object: presence, relay, invite mailbox and TURN credentials.
// Spec: docs/plans/2026-12-06-signal-worker.spec.md. One instance serves all connections (one shard).
import { DurableObject } from "cloudflare:workers";
import {
  LIMITS,
  PROTOCOL_VERSION,
  TURN_TTL_SECONDS,
  encodeServerMessage,
  frameByteLength,
  parseClientMessage,
  type ClientMessage,
  type ErrorCode,
  type IceServer,
  type ServerMessage,
} from "./protocol";
import {
  MAILBOX_CLEANUP_SLACK_MS,
  MAILBOX_PER_INVITE,
  MAILBOX_TOTAL,
  MAILBOX_TTL_MS,
  MAX_CONNECTIONS,
  MAX_CONNECTIONS_PER_PSEUDONYM,
  MAX_HOLDERS_PER_TOKEN,
  MAX_RATE_LIMITED_REPLIES,
  PSEUDONYM_BUCKET_CAPACITY,
  PSEUDONYM_BUCKET_REFILL_PER_SECOND,
  RATE_LIMIT_PERIOD_SECONDS,
  TURN_DAILY_BUDGET,
  TURN_TIMEOUT_MS,
  TokenBucket,
} from "./limits";
import { requestIceServers, type FetchLike } from "./turn";

/** The part of the Workers `ratelimit` binding that this code uses. */
export interface Limiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  RENDEZVOUS: DurableObjectNamespace<Rendezvous>;
  RL_CONNECT: Limiter;
  RL_TURN: Limiter;
  RL_MAILBOX: Limiter;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  RL_PEPPER?: string;
  ALLOWED_ORIGINS: string;
  STUN_URLS: string;
}

/**
 * True when the action may proceed. A limiter that is missing, throws or says no refuses it
 * (spec, "Rate limits": fail closed).
 */
export async function checkLimit(limiter: Limiter | undefined, key: string): Promise<boolean> {
  try {
    return limiter !== undefined && (await limiter.limit({ key })).success === true;
  } catch {
    return false;
  }
}

/** All connections meet in this one object (spec, "Left to the builder": one shard). */
export function rendezvousStub(env: Pick<Env, "RENDEZVOUS">): DurableObjectStub<Rendezvous> {
  return env.RENDEZVOUS.get(env.RENDEZVOUS.idFromName("v1"));
}

/** What survives hibernation, per connection: the IP pseudonym and the held tokens. At most 16,384 bytes. */
interface Attachment {
  p: string;
  tokens: string[];
}

interface Conn {
  held: Set<string>;
  pseudonym: string;
  bucket?: TokenBucket;
  rateLimitedReplies: number;
  /** True while this connection counts against the connection caps. */
  counted: boolean;
}

/** What all connections of one IP pseudonym share. Lives only while the pseudonym has an open connection. */
interface PseudonymState {
  conns: number;
  bucket: TokenBucket;
}

const PING = '{"t":"ping"}';
const PONG = '{"t":"pong"}';

export class Rendezvous extends DurableObject<Env> {
  /** token -> connections that hold it. Rebuilt from the attachments after a wake-up. */
  private readonly holders = new Map<string, Set<WebSocket>>();
  private readonly conns = new WeakMap<WebSocket, Conn>();
  private readonly pseudonyms = new Map<string, PseudonymState>();
  private totalConnections = 0;
  /** Cap on open connections in total. A field so that a test can lower it. */
  maxConnections = MAX_CONNECTIONS;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS mailbox (seq INTEGER PRIMARY KEY, invite_id TEXT NOT NULL, blob TEXT NOT NULL, expiry INTEGER NOT NULL)");
    sql.exec("CREATE INDEX IF NOT EXISTS mailbox_invite ON mailbox (invite_id)");
    // Without this index every put and every clean-up scans the whole table (finding "free-plan row reads").
    sql.exec("CREATE INDEX IF NOT EXISTS mailbox_expiry ON mailbox (expiry)");
    // Numbers only: 'mailbox' = rows in `mailbox` (expired ones included until the clean-up), 'daily/turn/<UTC day>' = credentials issued that day.
    sql.exec("CREATE TABLE IF NOT EXISTS counters (k TEXT PRIMARY KEY, n INTEGER NOT NULL)");
    if (sql.exec("SELECT 1 FROM counters WHERE k = 'mailbox'").toArray().length === 0) {
      sql.exec("INSERT INTO counters (k, n) SELECT 'mailbox', COUNT(*) FROM mailbox");
    }
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    for (const ws of ctx.getWebSockets()) {
      const c = this.conn(ws);
      this.count(c);
      for (const t of c.held) this.addHolder(t, ws);
    }
  }

  /** The clock. Tests replace it on the live instance; nothing else reads time. */
  now(): number {
    return Date.now();
  }

  // ---- connection setup ----

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
    const pseudonym = request.headers.get("X-Ip-Pseudonym") ?? "";
    // Connection caps (spec, "Connections"): the memory of this one shard is shared by all users.
    if (this.totalConnections >= this.maxConnections || (this.pseudonyms.get(pseudonym)?.conns ?? 0) >= MAX_CONNECTIONS_PER_PSEUDONYM) {
      return new Response(null, { status: 429, headers: { "Retry-After": String(RATE_LIMIT_PERIOD_SECONDS) } });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    const attachment: Attachment = { p: pseudonym, tokens: [] };
    server.serializeAttachment(attachment);
    this.count(this.conn(server));
    const stun = (this.env.STUN_URLS ?? "").split(",").map((s) => s.trim()).filter((s) => s.length > 0);
    this.send(server, { t: "hello", v: PROTOCOL_VERSION, stun: stun.length > 0 ? [{ urls: stun }] : [], limits: LIMITS });
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---- per-connection state ----

  private conn(ws: WebSocket): Conn {
    let c = this.conns.get(ws);
    if (!c) {
      let a: Attachment | null = null;
      try {
        a = ws.deserializeAttachment() as Attachment | null;
      } catch {
        a = null;
      }
      c = { held: new Set(a?.tokens ?? []), pseudonym: a?.p ?? "", rateLimitedReplies: 0, counted: false };
      this.conns.set(ws, c);
    }
    return c;
  }

  /** Makes the connection count against the caps. */
  private count(c: Conn): void {
    if (c.counted) return;
    c.counted = true;
    this.totalConnections += 1;
    this.pseudonymState(c.pseudonym).conns += 1;
  }

  /** Frees the connection's slot. Safe to call twice (drop, then the close event). */
  private uncount(c: Conn): void {
    if (!c.counted) return;
    c.counted = false;
    this.totalConnections -= 1;
    const st = this.pseudonyms.get(c.pseudonym);
    if (st && (st.conns -= 1) <= 0) this.pseudonyms.delete(c.pseudonym);
  }

  private pseudonymState(pseudonym: string): PseudonymState {
    let st = this.pseudonyms.get(pseudonym);
    if (!st) {
      st = { conns: 0, bucket: new TokenBucket(this.now(), PSEUDONYM_BUCKET_CAPACITY, PSEUDONYM_BUCKET_REFILL_PER_SECOND) };
      this.pseudonyms.set(pseudonym, st);
    }
    return st;
  }

  private saveAttachment(ws: WebSocket, c: Conn): void {
    const a: Attachment = { p: c.pseudonym, tokens: [...c.held] };
    ws.serializeAttachment(a);
  }

  private addHolder(token: string, ws: WebSocket): void {
    let set = this.holders.get(token);
    if (!set) {
      set = new Set();
      this.holders.set(token, set);
    }
    set.add(ws);
  }

  private holderCount(token: string): number {
    return this.holders.get(token)?.size ?? 0;
  }

  // ---- sending ----

  private send(ws: WebSocket, m: ServerMessage): void {
    try {
      ws.send(encodeServerMessage(m));
    } catch {
      // The connection is gone; webSocketClose cleans up.
    }
  }

  private error(ws: WebSocket, id: number | undefined, code: ErrorCode, retryAfter?: number): void {
    const m: ServerMessage = { t: "error", code };
    if (id !== undefined) m.id = id;
    if (retryAfter !== undefined) m.retryAfter = retryAfter;
    this.send(ws, m);
    if (code === "rate_limited") {
      const c = this.conn(ws);
      c.rateLimitedReplies += 1;
      if (c.rateLimitedReplies > MAX_RATE_LIMITED_REPLIES) this.drop(ws, 1008, "rate limit abuse");
    }
  }

  private ok(ws: WebSocket, id: number | undefined): void {
    this.send(ws, id === undefined ? { t: "ok" } : { t: "ok", id });
  }

  /** Closes the connection and releases its tokens at once (the close event may come later). */
  private drop(ws: WebSocket, code: number, reason: string): void {
    this.release(ws, [...this.conn(ws).held]);
    this.uncount(this.conn(ws));
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
  }

  // ---- presence ----

  /** Removes `ws` from the tokens and tells the sole remaining holder of each that it is alone now. */
  private release(ws: WebSocket, tokens: Iterable<string>): void {
    const c = this.conn(ws);
    const off = new Map<WebSocket, string[]>();
    for (const t of tokens) {
      c.held.delete(t);
      const set = this.holders.get(t);
      if (!set || !set.delete(ws)) continue;
      if (set.size === 0) this.holders.delete(t);
      else if (set.size === 1) {
        const lone = set.values().next().value as WebSocket;
        off.set(lone, [...(off.get(lone) ?? []), t]);
      }
    }
    for (const [lone, list] of off) this.send(lone, { t: "presence", on: [], off: list });
  }

  private subscribe(ws: WebSocket, m: Extract<ClientMessage, { t: "subscribe" }>): void {
    const c = this.conn(ws);
    const distinct = [...new Set(m.tokens)];
    const fresh = distinct.filter((t) => !c.held.has(t));
    if (c.held.size + fresh.length > LIMITS.tokens) return this.error(ws, m.id, "too_many_tokens");
    if (fresh.some((t) => this.holderCount(t) >= MAX_HOLDERS_PER_TOKEN)) return this.error(ws, m.id, "token_full");

    const on = new Map<WebSocket, string[]>();
    for (const t of fresh) {
      const set = this.holders.get(t);
      if (set && set.size === 1) {
        const lone = set.values().next().value as WebSocket;
        on.set(lone, [...(on.get(lone) ?? []), t]);
      }
      this.addHolder(t, ws);
      c.held.add(t);
    }
    this.saveAttachment(ws, c);
    this.ok(ws, m.id);
    this.send(ws, { t: "presence", on: distinct.filter((t) => this.holderCount(t) >= 2), off: [] });
    for (const [lone, list] of on) this.send(lone, { t: "presence", on: list, off: [] });
  }

  private unsubscribe(ws: WebSocket, m: Extract<ClientMessage, { t: "unsubscribe" }>): void {
    const c = this.conn(ws);
    this.release(ws, new Set(m.tokens.filter((t) => c.held.has(t))));
    this.saveAttachment(ws, c);
    this.ok(ws, m.id);
  }

  // ---- relay ----

  private relay(ws: WebSocket, m: Extract<ClientMessage, { t: "relay" }>): void {
    if (!this.conn(ws).held.has(m.token)) return this.error(ws, m.id, "not_subscribed");
    const others = [...(this.holders.get(m.token) ?? [])].filter((p) => p !== ws);
    if (others.length === 0) return this.error(ws, m.id, "no_peer");
    for (const p of others) this.send(p, { t: "relay", token: m.token, blob: m.blob });
    this.ok(ws, m.id);
  }

  // ---- mailbox ----

  private async mailboxPut(ws: WebSocket, m: Extract<ClientMessage, { t: "mailbox.put" }>): Promise<void> {
    if (!(await checkLimit(this.env.RL_MAILBOX, this.conn(ws).pseudonym))) {
      return this.error(ws, m.id, "rate_limited", RATE_LIMIT_PERIOD_SECONDS);
    }
    const sql = this.ctx.storage.sql;
    const now = this.now();
    // The counter holds the rows including expired ones, so it is an upper bound of the unexpired ones.
    // Only when it reaches the cap do expired rows get purged, so that the cap check never scans the table.
    let rows = this.mailboxRows();
    if (rows >= MAILBOX_TOTAL) {
      this.purgeExpired(now);
      rows = this.mailboxRows();
    }
    const mine = sql.exec("SELECT COUNT(*) AS n FROM mailbox WHERE invite_id = ? AND expiry > ?", m.inviteId, now).one().n as number;
    if (rows >= MAILBOX_TOTAL || mine >= MAILBOX_PER_INVITE) return this.error(ws, m.id, "mailbox_full");
    const expiry = now + MAILBOX_TTL_MS;
    sql.exec("INSERT INTO mailbox (invite_id, blob, expiry) VALUES (?, ?, ?)", m.inviteId, m.blob, expiry);
    sql.exec("UPDATE counters SET n = n + 1 WHERE k = 'mailbox'");
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Math.max(expiry + MAILBOX_CLEANUP_SLACK_MS, Date.now() + 1000));
    }
    this.ok(ws, m.id);
  }

  private mailboxGet(ws: WebSocket, m: Extract<ClientMessage, { t: "mailbox.get" }>): void {
    const rows = this.ctx.storage.sql.exec("SELECT blob FROM mailbox WHERE invite_id = ? AND expiry > ? ORDER BY seq", m.inviteId, this.now());
    const blobs = [...rows].map((r) => r.blob as string);
    const reply: ServerMessage = { t: "mailbox", inviteId: m.inviteId, blobs };
    if (m.id !== undefined) reply.id = m.id;
    this.send(ws, reply);
  }

  private mailboxRows(): number {
    return this.ctx.storage.sql.exec("SELECT n FROM counters WHERE k = 'mailbox'").one().n as number;
  }

  /** Deletes the expired rows (the index on `expiry` makes this read only them) and keeps the counter true. */
  private purgeExpired(now: number): void {
    const sql = this.ctx.storage.sql;
    let deleted = 0;
    for (const _row of sql.exec("DELETE FROM mailbox WHERE expiry <= ? RETURNING seq", now)) deleted += 1;
    if (deleted > 0) sql.exec("UPDATE counters SET n = MAX(n - ?, 0) WHERE k = 'mailbox'", deleted);
  }

  /**
   * Deletes expired rows and schedules the next clean-up for the earliest remaining expiry plus
   * the slack: rows that expire within the slack go in the same run, so there are at most 48 runs a day.
   */
  override async alarm(): Promise<void> {
    this.purgeExpired(this.now());
    const next = this.ctx.storage.sql.exec("SELECT MIN(expiry) AS e FROM mailbox").one().e as number | null;
    // Never schedule in the past of the real clock: that would loop when `now()` is replaced in tests.
    if (next !== null) await this.ctx.storage.setAlarm(Math.max(next + MAILBOX_CLEANUP_SLACK_MS, Date.now() + 1000));
  }

  // ---- TURN ----

  /** Counts one credential against today's budget. Returns the counter key, or null when the budget is used up. */
  private takeTurnCredential(): string | null {
    const sql = this.ctx.storage.sql;
    const key = `daily/turn/${new Date(this.now()).toISOString().slice(0, 10)}`;
    sql.exec("DELETE FROM counters WHERE k LIKE 'daily/turn/%' AND k != ?", key); // earlier days
    const used = (sql.exec("SELECT n FROM counters WHERE k = ?", key).toArray()[0]?.n as number | undefined) ?? 0;
    if (used >= TURN_DAILY_BUDGET) return null;
    sql.exec("INSERT INTO counters (k, n) VALUES (?, 1) ON CONFLICT (k) DO UPDATE SET n = n + 1", key);
    return key;
  }

  private async turn(ws: WebSocket, m: Extract<ClientMessage, { t: "turn" }>): Promise<void> {
    const me = this.conn(ws);
    if (!me.held.has(m.token)) return this.error(ws, m.id, "not_subscribed");
    // The peer must come from another IP pseudonym: one attacker with two connections is not a peer.
    const peers = [...(this.holders.get(m.token) ?? [])].filter((p) => p !== ws && this.conn(p).pseudonym !== me.pseudonym);
    if (peers.length === 0) return this.error(ws, m.id, "no_peer");
    if (!(await checkLimit(this.env.RL_TURN, me.pseudonym))) {
      return this.error(ws, m.id, "rate_limited", RATE_LIMIT_PERIOD_SECONDS);
    }
    // The daily budget is the real cost control (spec, "TURN credentials"). Take it before the await, give it back on failure.
    const day = this.takeTurnCredential();
    if (day === null) return this.error(ws, m.id, "turn_unavailable");
    const doFetch: FetchLike = (url, init) => fetch(url, init);
    const servers: IceServer[] | null = await requestIceServers(this.env, TURN_TTL_SECONDS, TURN_TIMEOUT_MS, doFetch);
    if (servers === null) {
      this.ctx.storage.sql.exec("UPDATE counters SET n = MAX(n - 1, 0) WHERE k = ?", day);
      return this.error(ws, m.id, "turn_unavailable");
    }
    const reply: ServerMessage = { t: "turn", iceServers: servers, ttl: TURN_TTL_SECONDS };
    if (m.id !== undefined) reply.id = m.id;
    this.send(ws, reply);
  }

  // ---- WebSocket Hibernation API handlers ----

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return this.drop(ws, 1003, "text frames only");
    if (frameByteLength(message) > LIMITS.frame) return this.drop(ws, 1009, "frame too big");

    // Only the exact PING string is free: the platform answers it without waking this object. Every
    // other frame, a ping in another form included, is billed, so it takes a token from both buckets.
    const parsed = parseClientMessage(message);
    const c = this.conn(ws);
    const now = this.now();
    c.bucket ??= new TokenBucket(now);
    const shared = this.pseudonymState(c.pseudonym).bucket;
    const refused = !c.bucket.take(now) ? c.bucket : !shared.take(now) ? shared : null;
    if (refused) return this.error(ws, parsed.ok ? (parsed.msg as { id?: number }).id : parsed.id, "rate_limited", refused.retryAfterSeconds());
    if (!parsed.ok) return this.error(ws, parsed.id, parsed.code);

    const m = parsed.msg;
    switch (m.t) {
      case "subscribe":
        return this.subscribe(ws, m);
      case "unsubscribe":
        return this.unsubscribe(ws, m);
      case "relay":
        return this.relay(ws, m);
      case "mailbox.put":
        return this.mailboxPut(ws, m);
      case "mailbox.get":
        return this.mailboxGet(ws, m);
      case "turn":
        return this.turn(ws, m);
      case "ping":
        return this.send(ws, { t: "pong" });
    }
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    this.release(ws, [...this.conn(ws).held]);
    this.uncount(this.conn(ws));
    try {
      ws.close(code === 1005 || code === 1006 || code === 1015 ? 1000 : code);
    } catch {
      // already closed
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.release(ws, [...this.conn(ws).held]);
    this.uncount(this.conn(ws));
  }
}
