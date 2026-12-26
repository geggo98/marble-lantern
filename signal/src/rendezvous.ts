// The Durable Object: presence, relay, invite mailbox and TURN credentials.
// Spec: docs/plans/2026-12-06-signal-worker.spec.md. One instance serves all connections (one shard).
import { DurableObject } from "cloudflare:workers";
import {
  LIMITS,
  PROTOCOL_VERSION,
  TURN_TTL_SECONDS,
  b64urlByteLength,
  b64urlDecode,
  b64urlEncode,
  encodeServerMessage,
  frameByteLength,
  parseClientMessage,
  parseRelayMode,
  type ClientMessage,
  type ErrorCode,
  type IceServer,
  type MailboxWrite,
  type RelayMode,
  type ServerMessage,
  type Slot,
} from "./protocol";
import {
  DAY_BYTES_PER_TOKEN,
  IDLE_TIMEOUT_MS,
  LOAD_WINDOW_MS,
  LONG_IDLE_TIMEOUT_MS,
  MAILBOX_CLEANUP_RETRY_MS,
  MAILBOX_CLEANUP_SLACK_MS,
  MAILBOX_MAX_LIVE,
  MAILBOX_MAX_LIVE_PER_PSEUDONYM,
  MAILBOX_OWNER_KEY_ROTATE_MS,
  MAILBOX_TTL_MS,
  MAX_CONNECTIONS,
  MAX_CONNECTIONS_PER_PSEUDONYM,
  MAX_DAY_RECORDS,
  MAX_HOLDERS_PER_TOKEN,
  MAX_OPEN_ROOMS_PER_PSEUDONYM,
  MAX_RATE_LIMITED_BURST,
  MAX_RATE_LIMITED_REPLIES,
  PSEUDONYM_BUCKET_CAPACITY,
  PSEUDONYM_BUCKET_REFILL_PER_SECOND,
  RATE_LIMIT_PERIOD_SECONDS,
  RATE_LIMITED_BURST_WINDOW_MS,
  ROOM_BYTES,
  ROOM_RENEW_BELOW_MS,
  RETENTION_SLACK_MS,
  ROOM_TTL_MS,
  TRAFFIC_LIMIT_BYTES,
  TRAFFIC_WINDOW_MS,
  TURN_DAILY_BUDGET,
  TURN_TIMEOUT_MS,
  TURN_WINDOW_MAX,
  TURN_WINDOW_MS,
  TokenBucket,
  connectDelayMs,
} from "./limits";
import { requestIceServers, revokeCredential, type FetchLike } from "./turn";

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
  /** The relay mode of the service: exactly `turn`, `ws` or `both` (spec, "Relay mode and the WebSocket relay"). */
  RELAY_MODE: string;
  /** Jurisdiction of the Durable Object: unset (none) or exactly `eu` (signal/README.md, "Decision: jurisdiction of the Durable Object"). */
  DO_JURISDICTION?: string;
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

/** True when DO_JURISDICTION is unset or exactly `eu`; an empty string is a set value and fails. */
export function isValidJurisdiction(v: unknown): v is "eu" | undefined {
  return v === undefined || v === "eu";
}

/**
 * All connections meet in this one object (spec, "Decided", row "Sharding": exactly one instance, named after the wire protocol version).
 * The same name is another object in another jurisdiction, so a changed DO_JURISDICTION starts from an empty store.
 */
export function rendezvousStub(env: Pick<Env, "RENDEZVOUS" | "DO_JURISDICTION">): DurableObjectStub<Rendezvous> {
  const jurisdiction = env.DO_JURISDICTION;
  if (!isValidJurisdiction(jurisdiction)) throw new Error('DO_JURISDICTION must be unset or "eu"');
  const namespace = jurisdiction === undefined ? env.RENDEZVOUS : env.RENDEZVOUS.jurisdiction(jurisdiction);
  // The ID carries the jurisdiction, so the one `get` of the unrestricted binding serves both cases (Cloudflare docs, "Data location").
  return env.RENDEZVOUS.get(namespace.idFromName("v2"));
}

/** A TURN credential that a connection requested: the user name from the provider's answer, the token of the request and the expiry (ms). */
interface CredRecord {
  u: string;
  t: string;
  e: number;
}

/** The room of one token as an attachment carries it: token, expiry, bytes of the room, bytes of the day and the UTC day number of those. */
interface RoomRecord {
  t: string;
  e: number;
  b: number;
  y: number;
  n: number;
}

/** What survives hibernation, per connection: the IP pseudonym, the held tokens and the claimed connection ID. At most 16,384 bytes. */
interface Attachment {
  p: string;
  tokens: string[];
  /** The connection ID that this connection claimed; absent before the claim. */
  c?: string;
  /** Set when the server dropped the connection: after a wake-up it counts for nothing, even if the platform still lists it. */
  d?: true;
  /** Number of rate_limited replies sent on this connection; the abuse counter must survive hibernation (spec, "Rate limits", row Abuse; criterion 19). */
  r?: number;
  /** Time (ms) of the connection's last frame, or of the end of its connect delay; the idle timeouts count from it and it survives a wake-up (spec, "Connections"). */
  f?: number;
  /** End of the connect delay (ms): the accept time plus `wait` (spec, "Connect delay"). */
  w?: number;
  /** Start of the current traffic window (ms) and the bytes counted in it (spec, "Connections", Traffic limit). */
  ts?: number;
  tb?: number;
  /** The credentials that this connection requested and that have not expired or been revoked (spec, "TURN credentials", Revoke). */
  cr?: CredRecord[];
  /** The rooms of the tokens that this connection holds (spec, "Relay mode and the WebSocket relay", Accounting across hibernation). */
  rm?: RoomRecord[];
}

interface Conn {
  held: Set<string>;
  pseudonym: string;
  /** The claimed connection ID; undefined until the claim. */
  connId?: string;
  bucket?: TokenBucket;
  rateLimitedReplies: number;
  /** Times (ms) of the recent rate_limited replies, for the burst close; in memory only. */
  refusedAt: number[];
  /** True while this connection counts against the connection caps. */
  counted: boolean;
  /** True once the server dropped the connection: later frames of it are ignored. The connection still counts against the caps until it has ended. */
  dropped?: boolean;
  /** True once the platform reported the end of the connection (close or error event): it never counts again. */
  ended?: boolean;
  /** Time (ms) of the last frame that reached the DO, or the end of the connect delay. */
  lastFrame: number;
  /** A billed frame that reaches the DO before this time drops the connection with 4002. */
  delayEnd: number;
  /** Start of the traffic window and the bytes of billed frames other than `app` frames counted in it. */
  trafficStart: number;
  trafficBytes: number;
  /** The live credentials that this connection requested. */
  creds: CredRecord[];
  /** The room records that the attachment named when this object was built; read once, at a wake-up. */
  wakeRooms: RoomRecord[];
}

/** What the DO keeps in memory for one token that has had a room: the room and the day budget (spec, "Relay mode and the WebSocket relay"). */
interface TokenRecord {
  /** Expiry of the room (ms); null while the record holds only a day count. */
  expiry: number | null;
  roomBytes: number;
  /** UTC day number (days since the epoch) that `dayBytes` counts for. */
  day: number;
  dayBytes: number;
  /** Last use (ms); the oldest record of a token without a holder goes first when the table is full. */
  lastUse: number;
  /** IP pseudonym that opened the current room; memory only, so the cap of open rooms counts what a pseudonym opened itself (review finding P3). Unknown after a wake-up. */
  opener?: string;
}

/** What all connections of one IP pseudonym share. Lives only while the pseudonym has an open connection. */
interface PseudonymState {
  conns: number;
  bucket: TokenBucket;
}

/** Close code for a connection that a newer connection of the same installation replaced (RFC 6455, section 7.4.2: 4000 to 4999 are private). */
const CLOSE_REPLACED = 4000;
/** Close code for a connection that held no token and sent no frame for the idle time (RFC 6455, section 7.4.2). */
const CLOSE_IDLE = 4001;
/** A billed frame arrived before the connect delay had passed. */
const CLOSE_TOO_EARLY = 4002;
/** The connection sent more than the traffic limit of bytes other than `app` frames in one traffic window. */
const CLOSE_TRAFFIC = 4003;
/** The connection held a token and sent no billed frame for the long idle time. */
const CLOSE_LONG_IDLE = 4004;
/** An `app` frame met an expired room or a budget that it would exceed, or its bytes could not be recorded. */
const CLOSE_ROOM_BUDGET = 4005;

/** Bytes of an attachment that the room records may use; the platform allows 16,384 and the tokens and credentials take their share (review finding P1). */
const ATTACHMENT_RECORD_BUDGET = 15_000;
const MS_PER_DAY = 86_400_000;

const PING = '{"t":"ping"}';
const PONG = '{"t":"pong"}';

const REARM_CHECK_INTERVAL_MS = 5 * 60 * 1000;

/** The tags of one pseudonym: under the current owner key, under the previous one (null if none), and the key epoch they were made in. */
interface OwnerTags { current: Uint8Array; previous: Uint8Array | null; epoch: number }
const OWNER_KEYS_CHANGED = Symbol("owner keys changed");

export class Rendezvous extends DurableObject<Env> {
  /** token -> connections that hold it. Rebuilt from the attachments after a wake-up. */
  private readonly holders = new Map<string, Set<WebSocket>>();
  private readonly conns = new WeakMap<WebSocket, Conn>();
  private readonly pseudonyms = new Map<string, PseudonymState>();
  /** claimed connection ID -> the connection that holds it. Rebuilt from the attachments after a wake-up. */
  private readonly claimed = new Map<string, WebSocket>();
  private totalConnections = 0;
  /** Accepted upgrades per second (second number -> count), for the load of the connect delay. In memory only: an eviction sets the load to 0. */
  private readonly upgradeBins = new Map<number, number>();
  /** token -> the connections that hold a record of a credential for it. Rebuilt from the attachments after a wake-up. */
  private readonly credOwners = new Map<string, Set<WebSocket>>();
  /** token -> its room and day budget. Rebuilt from the attachments of the holders after a wake-up. */
  private readonly records = new Map<string, TokenRecord>();
  private schemaReady = false;
  /** Counts every change of the table `owner_keys`; an offer that computed its tags before a change computes them again (the HMAC awaits). In memory only: an eviction ends every pending request too. */
  private ownerKeyEpoch = 0;
  /** `now()` of the last re-arm check of any traffic; limits the check to one read per interval. */
  private lastRearmCheck = -Infinity;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // A storage call can throw (after a used-up daily quota of rows, spec "Failure modes"). That must not stop the wake-up:
    // presence, relay and claims use no storage. Every storage user calls `ensureSchema` again inside its own try.
    try {
      this.ensureSchema();
    } catch {
      // schemaReady stays false; the next storage user retries
    }
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    for (const ws of ctx.getWebSockets()) {
      const c = this.conn(ws);
      // A dropped socket keeps its place under the caps until the platform ends it (spec, "Connections"), but it holds no token and no claim.
      if (c.dropped) {
        this.count(c);
        continue;
      }
      // Keep this branch BEFORE the readyState check: workerd lists a dropped socket as CLOSING at a wake-up, and it must still count (criterion 44).
      // The platform may still list a socket that was closed (docs: "getWebSockets may still return WebSockets even after ws.close has been called"): it holds no token, no claim and no slot.
      if (ws.readyState !== WebSocket.OPEN) continue;
      this.count(c);
      for (const t of c.held) this.addHolder(t, ws);
      if (c.connId !== undefined) this.claimed.set(c.connId, ws);
      for (const r of c.creds) this.addCredOwner(r.t, ws);
      for (const r of c.wakeRooms) this.mergeRoomRecord(r);
      c.wakeRooms = [];
    }
  }

  /** Creates the tables on first use. Idempotent; throws while storage fails, and `schemaReady` then stays false. */
  private ensureSchema(): void {
    if (this.schemaReady) return;
    const sql = this.ctx.storage.sql;
    // One row per mailbox, keyed by the invite ID (spec, "Invite mailbox": cost bound). WITHOUT ROWID keeps the row and
    // its key in one b-tree, so that an insert writes the row and the index on the expiry and nothing more.
    // `va` and `vb` are the verifiers SHA-256(capA) and SHA-256(capB), raw 32 bytes (the slots are the decoded blob bytes too, so a full mailbox stores 5 x 16,384 + 64 bytes); `vb` stays NULL until the answer.
    sql.exec(
      `CREATE TABLE IF NOT EXISTS mailbox (
         invite_id TEXT PRIMARY KEY, expiry INTEGER NOT NULL, va BLOB NOT NULL, vb BLOB,
         offer BLOB NOT NULL, answer BLOB, confirm BLOB, sas_ok_b BLOB, sas_ok_a BLOB, owner BLOB
       ) WITHOUT ROWID`,
    );
    // `owner` is 8 bytes of HMAC-SHA-256(K, IP pseudonym of the connection that wrote the offer) under a random key K of `owner_keys`; it lives and dies with the row, and the count of live
    // rows per owner is the cap per pseudonym (review finding). The index makes that count read only the owner's own rows.
    sql.exec("CREATE INDEX IF NOT EXISTS mailbox_owner ON mailbox (owner, expiry)");
    // Without this index every offer at the cap and every clean-up scans the whole table.
    sql.exec("CREATE INDEX IF NOT EXISTS mailbox_expiry ON mailbox (expiry)");
    // Numbers only: 'mailbox' = rows in `mailbox` (expired ones included until the clean-up), 'daily/turn/<UTC day>' = credentials issued that day.
    sql.exec("CREATE TABLE IF NOT EXISTS counters (k TEXT PRIMARY KEY, n INTEGER NOT NULL) WITHOUT ROWID");
    // The credential window (spec, "TURN credentials"): one row, id 1, with the issue times (ms) of the credentials of the current window as a comma-separated list of numbers.
    // The keys of the owner tags (owner decision 2026-12-19): one row, id 1, with the current key `cur` (made at the ms clock `cur_created`) and the previous key `prev` (NULL if none).
    // Random bytes made in this object, never derived from a secret. One row keeps a read of the keys at 1 row and a rotation at 1 row written. Created here when a database has no such table.
    sql.exec("CREATE TABLE IF NOT EXISTS owner_keys (id INTEGER PRIMARY KEY CHECK (id = 1), cur BLOB NOT NULL, cur_created INTEGER NOT NULL, prev BLOB)");
    sql.exec("CREATE TABLE IF NOT EXISTS turn_window (id INTEGER PRIMARY KEY, issued TEXT NOT NULL)");
    if (sql.exec("SELECT 1 FROM counters WHERE k = 'mailbox'").toArray().length === 0) {
      sql.exec("INSERT INTO counters (k, n) SELECT 'mailbox', COUNT(*) FROM mailbox");
    }
    this.schemaReady = true;
  }

  /** The clock. Tests replace it on the live instance to hold time still or move it; nothing else reads time. */
  now(): number {
    return Date.now();
  }

  // ---- connection setup ----

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
    const mode = parseRelayMode(this.env.RELAY_MODE);
    if (mode === null) return new Response(null, { status: 500 }); // the Worker has refused this already; the object does not rely on it
    const pseudonym = request.headers.get("X-Ip-Pseudonym") ?? "";
    // Idle connections go first, so that the caps below see the connections that really hold a place (spec, "Connections", idle timeout). A closed one still counts until it has ended.
    this.dropIdle();
    // Connection caps (spec, "Connections"): the memory of this one shard is shared by all users.
    if (this.totalConnections >= MAX_CONNECTIONS || (this.pseudonyms.get(pseudonym)?.conns ?? 0) >= MAX_CONNECTIONS_PER_PSEUDONYM) {
      return new Response(null, { status: 429, headers: { "Retry-After": String(RATE_LIMIT_PERIOD_SECONDS) } });
    }
    // Re-arm a lost clean-up alarm here, off the frame path (G3-3, F-A3): a frame must not make a storage call. Best effort, throttled.
    await this.rearmOnTraffic();
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    try {
      this.ctx.acceptWebSocket(server);
    } catch {
      // The platform holds its maximum of 32,768 sockets on this object (sockets of dropped connections that never answered the close count): refuse like a cap.
      return new Response(null, { status: 429, headers: { "Retry-After": String(RATE_LIMIT_PERIOD_SECONDS) } });
    }
    // The connect delay grows with the upgrades of the last 60,000 ms; this upgrade is counted after its own delay is known (spec, "Connect delay").
    const accepted = this.now();
    const wait = connectDelayMs(this.upgradeLoad(accepted));
    this.countUpgrade(accepted);
    // The idle time of a connection counts from the end of its delay, and so does its traffic window.
    const delayEnd = accepted + wait;
    const attachment: Attachment = { p: pseudonym, tokens: [], f: delayEnd, w: delayEnd, ts: delayEnd };
    server.serializeAttachment(attachment);
    this.count(this.conn(server));
    const stun = (this.env.STUN_URLS ?? "").split(",").map((s) => s.trim()).filter((s) => s.length > 0);
    this.send(server, { t: "hello", v: PROTOCOL_VERSION, stun: stun.length > 0 ? [{ urls: stun }] : [], limits: LIMITS, relay: mode, wait });
    return new Response(null, { status: 101, webSocket: client });
  }

  /** The relay mode of the service; the Worker and `fetch` refuse every upgrade when it is invalid, so it is valid whenever a frame arrives. */
  private relayMode(): RelayMode {
    return parseRelayMode(this.env.RELAY_MODE) ?? "ws";
  }

  /** The accepted upgrades in the 60,000 ms before `now` (spec, "Connect delay"): the seconds that start after `now - 60,000 ms` and not after `now`. */
  private upgradeLoad(now: number): number {
    let n = 0;
    for (const [sec, count] of this.upgradeBins) {
      const start = sec * 1000;
      if (start <= now - LOAD_WINDOW_MS) this.upgradeBins.delete(sec);
      else if (start <= now) n += count;
    }
    return n;
  }

  private countUpgrade(now: number): void {
    const sec = Math.floor(now / 1000);
    this.upgradeBins.set(sec, (this.upgradeBins.get(sec) ?? 0) + 1);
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
      c = {
        held: new Set(a?.tokens ?? []),
        pseudonym: a?.p ?? "",
        connId: a?.c,
        rateLimitedReplies: a?.r ?? 0,
        refusedAt: [],
        counted: false,
        dropped: a?.d === true ? true : undefined,
        lastFrame: a?.f ?? this.now(),
        delayEnd: a?.w ?? 0,
        trafficStart: a?.ts ?? a?.w ?? 0,
        trafficBytes: a?.tb ?? 0,
        creds: a?.cr ?? [],
        wakeRooms: a?.rm ?? [],
      };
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
    // A dropped connection keeps its dropped mark: a reply that completes after the drop must not bring its tokens and claim back after a wake-up.
    if (c.dropped) {
      ws.serializeAttachment({ p: c.pseudonym, tokens: [], d: true } satisfies Attachment);
      return;
    }
    const a: Attachment = { p: c.pseudonym, tokens: [...c.held], f: c.lastFrame, w: c.delayEnd, ts: c.trafficStart };
    if (c.connId !== undefined) a.c = c.connId;
    if (c.rateLimitedReplies > 0) a.r = c.rateLimitedReplies;
    if (c.trafficBytes > 0) a.tb = c.trafficBytes;
    const now = this.now();
    c.creds = c.creds.filter((r) => r.e > now); // an expired credential is forgotten (spec, "TURN credentials", Revoke)
    if (c.creds.length > 0) a.cr = c.creds;
    // Live rooms first, then the day counts of today that a held token keeps after its room has ended (review finding P1), most recent first.
    // The attachment is small, so only as many records as fit stay; a count that does not fit is lost, which is the lesser harm.
    const today = this.dayNumber(now);
    const cands: Array<{ t: string; r: TokenRecord; live: boolean }> = [];
    for (const t of c.held) {
      const r = this.records.get(t);
      if (r === undefined) continue;
      const live = r.expiry !== null && now < r.expiry;
      if (live || (r.day === today && r.dayBytes > 0)) cands.push({ t, r, live });
    }
    cands.sort((x, y) => Number(y.live) - Number(x.live) || y.r.lastUse - x.r.lastUse);
    const rooms: RoomRecord[] = [];
    let size = JSON.stringify(a).length + 8;
    for (const { t, r } of cands) {
      const rec: RoomRecord = { t, e: r.expiry ?? 0, b: r.roomBytes, y: r.day === today ? r.dayBytes : 0, n: today };
      const add = JSON.stringify(rec).length + 1;
      if (size + add > ATTACHMENT_RECORD_BUDGET) break;
      size += add;
      rooms.push(rec);
    }
    if (rooms.length > 0) a.rm = rooms;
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

  /** `token` names the room token of a refused `app` frame, which has no id; the client then knows which session the error is for (review finding P8). */
  private error(ws: WebSocket, id: number | undefined, code: ErrorCode, retryAfter?: number, token?: string): void {
    const m: ServerMessage = { t: "error", code };
    if (id !== undefined) m.id = id;
    if (retryAfter !== undefined) m.retryAfter = retryAfter;
    if (token !== undefined) m.token = token;
    this.send(ws, m);
    if (code === "rate_limited") {
      const c = this.conn(ws);
      c.rateLimitedReplies += 1;
      // Burst close: a refused frame is billed like an accepted one (review finding), so more than MAX_RATE_LIMITED_BURST refusals within the window end the connection.
      const now = this.now();
      c.refusedAt = c.refusedAt.filter((t) => now - t < RATE_LIMITED_BURST_WINDOW_MS);
      c.refusedAt.push(now);
      const abuse = c.rateLimitedReplies > MAX_RATE_LIMITED_REPLIES || c.refusedAt.length > MAX_RATE_LIMITED_BURST;
      // A failing attachment must not leave the handler (spec, "Failure modes", goal c, C5); the counter then lives in memory only until the next successful save.
      if (!abuse) this.trySaveAttachment(ws, c);
      else this.drop(ws, 1008, "rate limit abuse");
    }
  }

  private ok(ws: WebSocket, id: number | undefined): void {
    this.send(ws, id === undefined ? { t: "ok" } : { t: "ok", id });
  }

  /** Saves the attachment and swallows a failure of the platform. */
  private trySaveAttachment(ws: WebSocket, c: Conn): void {
    try {
      this.saveAttachment(ws, c);
    } catch {
      // the connection goes on with its state in memory
    }
  }

  /** Takes the connection's tokens and its claim away, so that others see it gone. It keeps its place under the caps. Safe to call twice. */
  private releaseAll(ws: WebSocket): void {
    const c = this.conn(ws);
    // After a wake-up that its own close event caused, the platform no longer lists the closing socket, so the index of credentials lacks it: put its records in.
    for (const r of c.creds) this.addCredOwner(r.t, ws);
    this.release(ws, [...c.held]);
    // The credentials of this connection leave with it. Each was requested on a token that the connection held, and `release` has judged every such token.
    for (const r of c.creds) this.removeCredOwner(r.t, ws);
    c.creds = [];
    // Only the current holder of a connection ID gives it up: after a replacement the map names the newer connection.
    if (c.connId !== undefined && this.claimed.get(c.connId) === ws) this.claimed.delete(c.connId);
  }

  /** The platform reported the end of the connection (close or error event): it leaves every table, its place under the caps included, and never counts again. Safe to call twice. */
  private forget(ws: WebSocket): void {
    const c = this.conn(ws);
    this.releaseAll(ws);
    this.uncount(c);
    c.ended = true;
  }

  /**
   * Stops the connection at once: it is marked dropped, in memory and in the attachment; it leaves its tokens and its claim; the Close frame goes out.
   * It keeps its place under the caps until the platform ends it (spec, "Connections", Drop).
   */
  private drop(ws: WebSocket, code: number, reason: string): void {
    this.conn(ws).dropped = true;
    this.releaseAll(ws);
    try {
      ws.serializeAttachment({ p: this.conn(ws).pseudonym, tokens: [], d: true } satisfies Attachment); // survives a wake-up
    } catch {
      // already closed
    }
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
      // Not `set.delete(ws)` as the condition: after a wake-up the platform no longer lists a closing socket (docs: "Disconnected WebSockets are not returned"), so the rebuilt holders lack it while its attachment still names the token.
      if (!set) continue;
      set.delete(ws);
      if (set.size === 0) {
        this.holders.delete(t);
        this.forgetDeadRecord(t);
      } else if (set.size === 1) {
        const lone = set.values().next().value as WebSocket;
        off.set(lone, [...(off.get(lone) ?? []), t]);
      }
    }
    for (const [lone, list] of off) this.send(lone, { t: "presence", on: [], off: list });
    this.revokeIfUnjustified([...tokens]);
  }

  // ---- revoke of TURN credentials (spec, "TURN credentials", Revoke) ----

  private addCredOwner(token: string, ws: WebSocket): void {
    let set = this.credOwners.get(token);
    if (!set) {
      set = new Set();
      this.credOwners.set(token, set);
    }
    set.add(ws);
  }

  private removeCredOwner(token: string, ws: WebSocket): void {
    const set = this.credOwners.get(token);
    if (!set) return;
    set.delete(ws);
    if (set.size === 0) this.credOwners.delete(token);
  }

  /** True when at least two connections with different IP pseudonyms hold the token. */
  private hasTwoPseudonyms(token: string): boolean {
    const set = this.holders.get(token);
    if (!set) return false;
    const seen = new Set<string>();
    for (const p of set) seen.add(this.conn(p).pseudonym);
    return seen.size >= 2;
  }

  /**
   * For each token that no longer has two holders of different IP pseudonyms: sends one revoke request for each credential of that
   * token whose expiry lies in the future, and forgets all its credentials. The answer of the provider changes nothing.
   */
  private revokeIfUnjustified(tokens: Iterable<string>): void {
    const now = this.now();
    for (const token of new Set(tokens)) {
      const owners = this.credOwners.get(token);
      if (!owners || this.hasTwoPseudonyms(token)) continue;
      for (const ws of [...owners]) {
        const c = this.conn(ws);
        for (const r of c.creds) if (r.t === token && r.e > now) this.revoke(r.u);
        c.creds = c.creds.filter((r) => r.t !== token);
        this.removeCredOwner(token, ws);
        if (!c.dropped && !c.ended) this.trySaveAttachment(ws, c);
      }
    }
  }

  /** One revoke request, 5 s timeout, no retry; it runs after the handler returned. Never throws. */
  private revoke(username: string): void {
    this.ctx.waitUntil(revokeCredential(this.env, username, TURN_TIMEOUT_MS, (url, init) => fetch(url, init)).catch(() => false));
  }

  // ---- retention: what the memory of this object keeps, and when it ends ----
  // Spec, "Privacy constraints": a credential lives until it expires or is revoked; a day record until 00:00 UTC. The IP pseudonym of a room's opener goes with the room.
  // The one alarm of this object (shared with the mailbox clean-up) wakes it at the earliest of these deadlines; nothing here makes a storage call on the frame path.

  /** True when the room of the record is over: it never had an expiry here, or the expiry has come (`now >= expiry`, as in `appFrame`). */
  private roomOver(r: TokenRecord, now: number): boolean {
    return r.expiry === null || now >= r.expiry;
  }

  /** Deletes the record of `token` when it can no longer matter: nobody holds the token, its room is over and its UTC day is past. Call it after the last holder has gone. */
  private forgetDeadRecord(token: string): void {
    const r = this.records.get(token);
    if (r === undefined) return;
    const now = this.now();
    if (this.roomOver(r, now) && r.day < this.dayNumber(now)) this.records.delete(token);
  }

  /**
   * Ends what has outlived its time: credentials at their expiry (also in the attachment), the opener of a room that is over, and every record
   * that nobody holds, whose room is over and whose UTC day is past. A record whose token is still held stays: its holders name the token anyway,
   * and it goes when the last holder leaves (`release`). Never throws.
   */
  private sweepRetention(now: number): void {
    try {
      for (const [token, owners] of [...this.credOwners]) {
        for (const ws of [...owners]) {
          const c = this.conn(ws);
          const live = c.creds.filter((r) => r.e > now);
          const changed = live.length !== c.creds.length;
          // the list of this connection may already be cut by the pair of an earlier token of the same run: the owner entry of this token still has to go when no credential of it is left
          if (changed) c.creds = live;
          if (!live.some((r) => r.t === token)) this.removeCredOwner(token, ws);
          if (changed && !c.dropped && !c.ended) this.trySaveAttachment(ws, c);
        }
      }
      const today = this.dayNumber(now);
      for (const [token, r] of [...this.records]) {
        if (!this.roomOver(r, now)) continue;
        delete r.opener;
        if (r.day < today && this.holderCount(token) === 0) this.records.delete(token);
      }
    } catch {
      // memory only: the next run tries again
    }
  }

  /**
   * The time of the earliest pending end of retention, or null when nothing is pending. A deadline that has passed is returned too, so that a run sweeps it;
   * a record that is held and past its day has none (its holders keep it, `release` ends it).
   */
  private nextRetention(now: number): number | null {
    let next = Infinity;
    for (const owners of this.credOwners.values()) for (const ws of owners) for (const r of this.conn(ws).creds) next = Math.min(next, r.e);
    for (const [token, r] of this.records) {
      if (r.opener !== undefined) next = Math.min(next, (r.expiry ?? 0) + RETENTION_SLACK_MS);
      const gone = Math.max((r.day + 1) * MS_PER_DAY, r.expiry ?? 0);
      if (gone > now || this.holderCount(token) === 0) next = Math.min(next, gone);
    }
    return next === Infinity ? null : next;
  }

  /**
   * Sets the alarm to the next retention deadline unless an earlier alarm is set already. Best effort: a storage call that throws must not stop
   * the request (spec, "Failure modes": `room.open` and `turn` keep working). The alarm run recomputes every deadline, the mailbox clean-up included.
   */
  private async armRetention(): Promise<void> {
    try {
      const want = this.nextRetention(this.now());
      if (want === null) return;
      const have = await this.ctx.storage.getAlarm();
      if (have === null || have > want) await this.ctx.storage.setAlarm(want); // a deadline in the past runs at once, and the run sweeps it
    } catch {
      // the next room or credential arms it again; the clean-up run of the mailbox sweeps whatever is due
    }
  }

  // ---- rooms and day budgets (spec, "Relay mode and the WebSocket relay") ----

  private dayNumber(ms: number): number {
    return Math.floor(ms / MS_PER_DAY);
  }

  private roomLive(r: TokenRecord | undefined, now: number): r is TokenRecord & { expiry: number } {
    return r !== undefined && r.expiry !== null && now < r.expiry;
  }

  private dayUsed(r: TokenRecord | undefined, now: number): number {
    return r !== undefined && r.day === this.dayNumber(now) ? r.dayBytes : 0;
  }

  /** After a wake-up: takes the earliest expiry and the largest byte counts that any holder names (spec, "Accounting across hibernation"). */
  private mergeRoomRecord(r: RoomRecord): void {
    const now = this.now();
    const have = this.records.get(r.t);
    if (have === undefined) {
      this.records.set(r.t, { expiry: r.e > 0 ? r.e : null, roomBytes: r.b, day: r.n, dayBytes: r.y, lastUse: now });
      return;
    }
    if (r.e > 0) have.expiry = have.expiry === null ? r.e : Math.min(have.expiry, r.e);
    have.roomBytes = Math.max(have.roomBytes, r.b);
    if (r.n > have.day) {
      have.day = r.n;
      have.dayBytes = r.y;
    } else if (r.n === have.day) have.dayBytes = Math.max(have.dayBytes, r.y);
  }

  /**
   * Makes room for one more record. First goes, among the tokens without a holder, the record with the oldest last use.
   * Then goes the oldest record whose room is not live, even if the token has a holder: a held record must not stay for ever,
   * or a few connections could fill the table and block every new room (review finding P2). False when every record has a live room or a holder.
   */
  private makeRoomForRecord(): boolean {
    if (this.records.size < MAX_DAY_RECORDS) return true;
    const now = this.now();
    let oldest: string | undefined;
    let oldestUse = Infinity;
    let oldestHeld: string | undefined;
    let oldestHeldUse = Infinity;
    for (const [t, r] of this.records) {
      if (this.holderCount(t) === 0) {
        if (r.lastUse < oldestUse) {
          oldest = t;
          oldestUse = r.lastUse;
        }
      } else if (!this.roomLive(r, now) && r.lastUse < oldestHeldUse) {
        oldestHeld = t;
        oldestHeldUse = r.lastUse;
      }
    }
    const victim = oldest ?? oldestHeld;
    if (victim === undefined) return false;
    this.records.delete(victim);
    return true;
  }

  /** Saves the attachment of every holder of the token. Throws when one save throws. */
  private saveHolders(token: string): void {
    for (const w of this.holders.get(token) ?? []) this.saveAttachment(w, this.conn(w));
  }

  private async roomOpen(ws: WebSocket, m: Extract<ClientMessage, { t: "room.open" }>): Promise<void> {
    if (this.relayMode() === "turn") return this.error(ws, m.id, "room_unavailable");
    const me = this.conn(ws);
    if (!me.held.has(m.token)) return this.error(ws, m.id, "not_subscribed");
    const hasPeer = (): boolean => [...(this.holders.get(m.token) ?? [])].some((p) => p !== ws && this.conn(p).pseudonym !== me.pseudonym);
    if (!hasPeer()) return this.error(ws, m.id, "no_peer");
    if (!(await checkLimit(this.env.RL_TURN, me.pseudonym))) return this.error(ws, m.id, "rate_limited", RATE_LIMIT_PERIOD_SECONDS);
    // the limiter does not hold the input gate: this connection or its peer may have gone while it answered, as `turn()` checks after its own await
    if (me.dropped || me.ended || !me.held.has(m.token)) return this.error(ws, m.id, "not_subscribed");
    if (!hasPeer()) return this.error(ws, m.id, "no_peer");
    const now = this.now();
    let rec = this.records.get(m.token);
    if (this.dayUsed(rec, now) >= DAY_BYTES_PER_TOKEN) return this.error(ws, m.id, "room_unavailable");
    // A room with little time left is renewed, so that a second session of the same pair does not end in the middle of a game (review finding P4).
    // The renewal costs a room.open like any other (RL_TURN) and the day budget bounds its bytes.
    if (!this.roomLive(rec, now) || rec.expiry - now < ROOM_RENEW_BELOW_MS) {
      // The cap counts the rooms that this pseudonym opened itself, whichever tokens it holds now: unsubscribing does not free a room (review finding P3).
      let open = 0;
      for (const [t, r] of this.records) if (t !== m.token && r.opener === me.pseudonym && this.roomLive(r, now)) open += 1;
      if (open >= MAX_OPEN_ROOMS_PER_PSEUDONYM) return this.error(ws, m.id, "room_unavailable");
      if (rec === undefined && !this.makeRoomForRecord()) return this.error(ws, m.id, "room_unavailable");
      const before = rec === undefined ? undefined : { ...rec };
      const day = this.dayNumber(now);
      rec = { expiry: now + ROOM_TTL_MS, roomBytes: 0, day, dayBytes: this.dayUsed(before, now), lastUse: now, opener: me.pseudonym };
      this.records.set(m.token, rec);
      try {
        this.saveHolders(m.token);
      } catch {
        if (before === undefined) this.records.delete(m.token);
        else this.records.set(m.token, before);
        return this.error(ws, m.id, "room_unavailable"); // the DO cannot save the room
      }
      await this.armRetention();
    }
    rec.lastUse = now;
    const reply: ServerMessage = { t: "room", token: m.token, ms: rec.expiry! - now, bytes: Math.min(ROOM_BYTES - rec.roomBytes, DAY_BYTES_PER_TOKEN - this.dayUsed(rec, now)) };
    if (m.id !== undefined) reply.id = m.id;
    this.send(ws, reply);
  }

  /** Relays one `app` frame after the checks of the spec, in this order; see "The check at every relayed message". */
  private appFrame(ws: WebSocket, m: Extract<ClientMessage, { t: "app" }>): void {
    const me = this.conn(ws);
    if (!me.held.has(m.token)) return this.error(ws, undefined, "not_subscribed", undefined, m.token);
    const rec = this.records.get(m.token);
    if (rec === undefined || rec.expiry === null) return this.error(ws, undefined, "no_room", undefined, m.token);
    const now = this.now();
    if (now >= rec.expiry) return this.drop(ws, CLOSE_ROOM_BUDGET, "room expired");
    const n = b64urlByteLength(m.blob) ?? 0; // the parser has checked the blob: it is canonical
    const day = this.dayUsed(rec, now);
    if (rec.roomBytes + n > ROOM_BYTES || day + n > DAY_BYTES_PER_TOKEN) return this.drop(ws, CLOSE_ROOM_BUDGET, "relay budget used up");
    const others = [...(this.holders.get(m.token) ?? [])].filter((p) => p !== ws);
    if (others.length === 0) return this.error(ws, undefined, "no_peer", undefined, m.token);
    // Count first, save in memory and in the attachment of every holder, and only then forward (spec: "Only after these saves does it send").
    // A frame whose record cannot be saved stays counted: the sender is dropped and nothing is forwarded, so the room is never emptier than the bytes that were relayed.
    rec.roomBytes += n;
    rec.day = this.dayNumber(now);
    rec.dayBytes = day + n;
    rec.lastUse = now;
    try {
      this.saveHolders(m.token);
    } catch {
      return this.drop(ws, CLOSE_ROOM_BUDGET, "cannot record");
    }
    for (const p of others) this.send(p, { t: "app", token: m.token, blob: m.blob });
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

  // ---- connection ID ----

  /** Closes every connection that has been idle too long: 60 s without a token, 30 minutes with one (spec, "Connections"). Runs at each upgrade, before the caps are checked. */
  private dropIdle(): void {
    const now = this.now();
    for (const ws of this.ctx.getWebSockets()) {
      const c = this.conn(ws);
      if (c.dropped || c.ended || ws.readyState !== WebSocket.OPEN) continue;
      // A connection without a token is idle after 60 s; one that holds a token after 30 minutes without a billed frame (spec, "Connections").
      if (c.held.size === 0) {
        if (now - c.lastFrame >= IDLE_TIMEOUT_MS) this.drop(ws, CLOSE_IDLE, "idle");
      } else if (now - c.lastFrame >= LONG_IDLE_TIMEOUT_MS) this.drop(ws, CLOSE_LONG_IDLE, "idle for long");
    }
  }

  private claim(ws: WebSocket, m: Extract<ClientMessage, { t: "claim" }>): void {
    const c = this.conn(ws);
    // A second claim changes nothing, whatever its connection ID.
    if (c.connId !== undefined) return this.error(ws, m.id, "bad_request");
    const older = this.claimed.get(m.connId);
    // The older connection goes first: it leaves its tokens and frees its place under the caps before the reply.
    if (older !== undefined && older !== ws) this.drop(older, CLOSE_REPLACED, "replaced by a newer connection");
    c.connId = m.connId;
    this.claimed.set(m.connId, ws);
    this.saveAttachment(ws, c);
    this.ok(ws, m.id);
  }

  // ---- mailbox ----

  /** Base64url SHA-256 of the 32 bytes of a presented capability, to compare with a stored verifier. */
  private async verifierOf(cap: string): Promise<string> {
    const bytes = b64urlDecode(cap);
    if (bytes === null) throw new Error("capability is not canonical"); // the parser has checked it: cannot happen
    return b64urlEncode(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
  }

  private mailboxCounter(): number {
    return this.ctx.storage.sql.exec("SELECT n FROM counters WHERE k = 'mailbox'").one().n as number;
  }

  private setMailboxCounter(n: number): void {
    this.ctx.storage.sql.exec("UPDATE counters SET n = ? WHERE k = 'mailbox'", Math.max(n, 0));
  }

  /**
   * Deletes the expired rows (the index on `expiry` makes this read only them, each once) and keeps the counter true.
   * Returns the number deleted. No `RETURNING`: measured in workerd, it makes the statement read each row three times.
   */
  private purgeExpired(now: number): number {
    const sql = this.ctx.storage.sql;
    // One transaction: if the counter update throws, the DELETE is rolled back, so rows and counter never drift apart.
    return this.ctx.storage.transactionSync(() => {
      sql.exec("DELETE FROM mailbox WHERE expiry <= ?", now).toArray();
      const deleted = sql.exec("SELECT changes() AS n").one().n as number;
      if (deleted > 0) this.setMailboxCounter(this.mailboxCounter() - deleted);
      return deleted;
    });
  }

  /** Makes sure that a clean-up alarm is set; the first offer of a window sets it to its expiry plus the slack. */
  private async ensureCleanupAlarm(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) {
      // An older row can be stored without an alarm (after failed runs): the alarm covers the earliest expiry, not only the new one.
      const older = this.ctx.storage.sql.exec("SELECT MIN(expiry) AS e FROM mailbox").one().e as number | null;
      const earliest = Math.min(older ?? Infinity, this.now() + MAILBOX_TTL_MS);
      // Never schedule in the past of the real clock: that would loop when `now()` is replaced in tests.
      await this.ctx.storage.setAlarm(Math.max(earliest + MAILBOX_CLEANUP_SLACK_MS, Date.now() + 1000));
    }
  }

  /**
   * Best effort: arms the clean-up alarm if none is set and a row is stored. Every mailbox request calls it, so that a run
   * that failed and could not even re-arm (the platform stops its retries after 6) is picked up by the next request.
   */
  private async rearmCleanup(): Promise<void> {
    try {
      this.ensureSchema();
      if (this.ctx.storage.sql.exec("SELECT 1 FROM mailbox LIMIT 1").toArray().length > 0) await this.ensureCleanupAlarm();
    } catch {
      // storage still down: the request itself reports its own error
    }
  }

  /**
   * Any new connection re-arms a lost clean-up alarm (G3-3), not only a mailbox request: after the platform gave up on a failed
   * alarm, an instance that sees no mailbox request would keep the expired row stored. The check runs at most once every
   * 5 minutes, which keeps the extra row reads small and the 1 hour bound intact.
   */
  private async rearmOnTraffic(): Promise<void> {
    const t = this.now();
    const since = t - this.lastRearmCheck;
    if (since >= 0 && since < REARM_CHECK_INTERVAL_MS) return; // a clock that went back checks again
    this.lastRearmCheck = t;
    // An alarm that is set needs no row read (cost bound: a new connection must not add a row read to an offer).
    try {
      if ((await this.ctx.storage.getAlarm()) !== null) return;
    } catch {
      return; // storage down: nothing to re-arm now, the next check retries
    }
    await this.rearmCleanup();
  }

  private async mailboxWrite(ws: WebSocket, m: MailboxWrite): Promise<void> {
    if (!(await checkLimit(this.env.RL_MAILBOX, this.conn(ws).pseudonym))) {
      return this.error(ws, m.id, "rate_limited", RATE_LIMIT_PERIOD_SECONDS);
    }
    try {
      // Everything that awaits comes first. From `applyWrite` on there is no await, so that no other request can
      // run between the checks of a slot and its write.
      await this.rearmCleanup();
      this.ensureSchema();
      const presented = "cap" in m ? await this.verifierOf(m.cap) : null;
      let refused: ErrorCode | null | typeof OWNER_KEYS_CHANGED;
      for (let attempt = 0; ; attempt++) {
        const owner = m.slot === "offer" ? await this.ownerTags(this.conn(ws).pseudonym) : null;
        if (m.slot === "offer") await this.ensureCleanupAlarm();
        // One transaction for the row statements and the counter update: a throw rolls all of them back (spec, "Failure modes").
        // The tags were made before the awaits above; if the keys changed meanwhile (a rotation, or the clean-up deleted them), make them again.
        refused = this.ctx.storage.transactionSync(() => (owner !== null && owner.epoch !== this.ownerKeyEpoch ? OWNER_KEYS_CHANGED : this.applyWrite(m, presented, owner)));
        if (refused !== OWNER_KEYS_CHANGED) break;
        if (attempt >= 2) throw new Error("owner keys keep changing"); // answered as server_error below; cannot happen without a clean-up between each attempt
      }
      if (refused !== null) return this.error(ws, m.id, refused);
      this.ok(ws, m.id);
    } catch {
      this.error(ws, m.id, "server_error");
    }
  }

  /** The table of checks of spec section "Invite mailbox". Returns the error code of the first check that fails, or null after the write. */
  /** The decoded bytes of a canonical base64url string (the parser has checked it), stored as a BLOB: 3 bytes instead of 4 characters (spec, "Capacity"). */
  private pack(s: string): Uint8Array {
    const bytes = b64urlDecode(s);
    if (bytes === null) throw new Error("value is not canonical"); // the parser has checked it: cannot happen
    return bytes;
  }

  private unpack(v: unknown): string | null {
    return v === null || v === undefined ? null : b64urlEncode(new Uint8Array(v as ArrayBuffer));
  }

  /**
   * The owner of an offer as the row stores it: the first 8 bytes of HMAC-SHA-256(K, pseudonym) under the current key K (owner decision 2026-12-19).
   * Never the pseudonym itself. `previous` is the tag of the same pseudonym under the previous key, or null when there is none: the cap counts both.
   */
  private async ownerTags(pseudonym: string): Promise<OwnerTags> {
    const { current, previous } = this.ownerKeys(this.now());
    const epoch = this.ownerKeyEpoch;
    return { current: await this.tagUnder(current, pseudonym), previous: previous === null ? null : await this.tagUnder(previous, pseudonym), epoch };
  }

  private async tagUnder(key: Uint8Array, pseudonym: string): Promise<Uint8Array> {
    const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(pseudonym))).slice(0, 8);
  }

  /**
   * The keys of the owner tags. Makes the current key at the first offer and again at the first offer once it is 49 hours old, moving the old one to the previous slot
   * (which drops the key that was there: its rows are gone by then, because a row lives 48 hours). Synchronous: no other request runs between the read and the write.
   */
  private ownerKeys(now: number): { current: Uint8Array; previous: Uint8Array | null } {
    const sql = this.ctx.storage.sql;
    return this.ctx.storage.transactionSync(() => {
      const row = sql.exec("SELECT cur, cur_created, prev FROM owner_keys WHERE id = 1").toArray()[0];
      const current = row === undefined ? null : new Uint8Array(row.cur as ArrayBuffer);
      const previous = row?.prev == null ? null : new Uint8Array(row.prev as ArrayBuffer);
      if (current !== null && now - (row!.cur_created as number) < MAILBOX_OWNER_KEY_ROTATE_MS) return { current, previous };
      const fresh = crypto.getRandomValues(new Uint8Array(32));
      if (current !== null) sql.exec("UPDATE owner_keys SET prev = cur, cur = ?, cur_created = ? WHERE id = 1", fresh, now);
      else sql.exec("INSERT INTO owner_keys (id, cur, cur_created, prev) VALUES (1, ?, ?, NULL)", fresh, now);
      this.ownerKeyEpoch += 1;
      return { current: fresh, previous: current };
    });
  }

  /**
   * Ends the retention of the owner keys (run by the clean-up alarm after it deleted the expired rows): with no live mailbox row both keys go; otherwise the previous
   * key goes unless a live row still carries a tag made under it. Those rows were written before the current key was made, so they expire before that time plus 48 hours,
   * and every row under the current key expires at or after it.
   */
  private pruneOwnerKeys(now: number): void {
    const sql = this.ctx.storage.sql;
    this.ctx.storage.transactionSync(() => {
      const keys = sql.exec("SELECT cur_created, prev IS NOT NULL AS has_prev FROM owner_keys WHERE id = 1").toArray()[0];
      if (keys === undefined) return;
      if (sql.exec("SELECT 1 FROM mailbox WHERE expiry > ? LIMIT 1", now).toArray().length === 0) {
        sql.exec("DELETE FROM owner_keys");
        this.ownerKeyEpoch += 1;
      } else if (keys.has_prev === 1 && sql.exec("SELECT 1 FROM mailbox WHERE expiry > ? AND expiry < ? LIMIT 1", now, (keys.cur_created as number) + MAILBOX_TTL_MS).toArray().length === 0) {
        // No epoch change here: no live row carries a tag under the previous key, so an offer that holds both tags counts nothing under it and loses nothing.
        sql.exec("UPDATE owner_keys SET prev = NULL WHERE id = 1");
      }
    });
  }

  /** The live rows of a pseudonym: those with its tag under the current or the previous key. One probe of the index when there is no previous key (two equal probes would read twice). */
  private liveOwned(owner: OwnerTags, now: number): number {
    const sql = this.ctx.storage.sql;
    const cursor =
      owner.previous === null
        ? sql.exec("SELECT COUNT(*) AS n FROM mailbox WHERE owner = ? AND expiry > ?", owner.current, now)
        : sql.exec("SELECT COUNT(*) AS n FROM mailbox WHERE owner IN (?, ?) AND expiry > ?", owner.current, owner.previous, now);
    return cursor.one().n as number;
  }

  private applyWrite(m: MailboxWrite, presented: string | null, owner: OwnerTags | null): ErrorCode | null {
    const sql = this.ctx.storage.sql;
    const now = this.now();
    const row = sql
      .exec(
        `SELECT expiry, va, vb, answer IS NOT NULL AS has_answer, confirm IS NOT NULL AS has_confirm,
                sas_ok_b IS NOT NULL AS has_sas_ok_b, sas_ok_a IS NOT NULL AS has_sas_ok_a
           FROM mailbox WHERE invite_id = ?`,
        m.inviteId,
      )
      .toArray()[0];
    const live = row !== undefined && now < (row.expiry as number);

    if (m.slot === "offer") {
      if (live) return "slot_taken";
      let stored = this.mailboxCounter();
      let replaced = row !== undefined; // an expired mailbox of this invite ID that the clean-up has not deleted yet
      if (stored >= MAILBOX_MAX_LIVE) {
        // The counter includes expired mailboxes: delete them, then check the cap against live ones.
        stored -= this.purgeExpired(now);
        if (replaced) replaced = false; // it was expired, so the purge deleted it
      }
      if (stored >= MAILBOX_MAX_LIVE) return "mailbox_full";
      // The share of one IP pseudonym: its live mailboxes under the current or the previous key (a row lives 48 hours, the key 49 hours, so two keys cover every live row),
      // counted over the index on (owner, expiry), read at most as many rows as the cap.
      if (owner !== null && (this.liveOwned(owner, now) >= MAILBOX_MAX_LIVE_PER_PSEUDONYM)) return "mailbox_full";
      if (replaced) {
        sql.exec("DELETE FROM mailbox WHERE invite_id = ?", m.inviteId);
        stored -= 1;
      }
      sql.exec("INSERT INTO mailbox (invite_id, expiry, va, offer, owner) VALUES (?, ?, ?, ?, ?)", m.inviteId, now + MAILBOX_TTL_MS, this.pack((m as { verifier: string }).verifier), this.pack(m.blob), owner?.current ?? null);
      this.setMailboxCounter(stored + 1);
      return null;
    }

    if (!live) return "mailbox_gone";
    const va = this.unpack(row.va);
    const vb = this.unpack(row.vb);
    switch (m.slot) {
      case "answer":
        if (row.has_answer === 1) return "slot_taken";
        sql.exec("UPDATE mailbox SET answer = ?, vb = ? WHERE invite_id = ?", this.pack(m.blob), this.pack((m as { verifier: string }).verifier), m.inviteId);
        return null;
      case "confirm":
        if (presented !== va) return "bad_capability";
        if (row.has_confirm === 1) return "slot_taken";
        if (row.has_answer !== 1) return "out_of_order";
        sql.exec("UPDATE mailbox SET confirm = ? WHERE invite_id = ?", this.pack(m.blob), m.inviteId);
        return null;
      case "sasOkB":
        if (vb === null || presented !== vb) return "bad_capability";
        if (row.has_sas_ok_b === 1) return "slot_taken";
        if (row.has_confirm !== 1) return "out_of_order";
        sql.exec("UPDATE mailbox SET sas_ok_b = ? WHERE invite_id = ?", this.pack(m.blob), m.inviteId);
        return null;
      case "sasOkA":
        if (presented !== va) return "bad_capability";
        if (row.has_sas_ok_a === 1) return "slot_taken";
        if (row.has_sas_ok_b !== 1) return "out_of_order";
        sql.exec("UPDATE mailbox SET sas_ok_a = ? WHERE invite_id = ?", this.pack(m.blob), m.inviteId);
        return null;
    }
  }

  private async mailboxGet(ws: WebSocket, m: Extract<ClientMessage, { t: "mailbox.get" }>): Promise<void> {
    await this.rearmCleanup();
    try {
      this.ensureSchema();
      const row = this.ctx.storage.sql
        .exec("SELECT expiry, offer, answer, confirm, sas_ok_b, sas_ok_a FROM mailbox WHERE invite_id = ?", m.inviteId)
        .toArray()[0];
      if (row === undefined || this.now() >= (row.expiry as number)) return this.error(ws, m.id, "mailbox_gone");
      const slots: Record<Slot, string | null> = {
        offer: this.unpack(row.offer) as string,
        answer: this.unpack(row.answer),
        confirm: this.unpack(row.confirm),
        sasOkB: this.unpack(row.sas_ok_b),
        sasOkA: this.unpack(row.sas_ok_a),
      };
      this.send(ws, m.id === undefined ? { t: "mailbox", inviteId: m.inviteId, slots } : { t: "mailbox", id: m.id, inviteId: m.inviteId, slots });
    } catch {
      this.error(ws, m.id, "server_error");
    }
  }

  private async mailboxDelete(ws: WebSocket, m: Extract<ClientMessage, { t: "mailbox.delete" }>): Promise<void> {
    if (!(await checkLimit(this.env.RL_MAILBOX, this.conn(ws).pseudonym))) {
      return this.error(ws, m.id, "rate_limited", RATE_LIMIT_PERIOD_SECONDS);
    }
    try {
      await this.rearmCleanup();
      this.ensureSchema();
      const presented = await this.verifierOf(m.cap);
      const sql = this.ctx.storage.sql;
      const row = sql.exec("SELECT expiry, va FROM mailbox WHERE invite_id = ?", m.inviteId).toArray()[0];
      if (row === undefined || this.now() >= (row.expiry as number)) return this.error(ws, m.id, "mailbox_gone");
      if (presented !== this.unpack(row.va)) return this.error(ws, m.id, "bad_capability");
      this.ctx.storage.transactionSync(() => {
        const stored = this.mailboxCounter();
        sql.exec("DELETE FROM mailbox WHERE invite_id = ?", m.inviteId);
        this.setMailboxCounter(stored - 1);
      });
      this.ok(ws, m.id);
    } catch {
      this.error(ws, m.id, "server_error");
    }
  }

  /**
   * Deletes expired rows and schedules the next clean-up for the earliest remaining expiry plus
   * the slack: rows that expire within the slack go in the same run, so there are at most 48 runs a day.
   * It also ends the retention of the memory (`sweepRetention`) and sets the one alarm to the earlier of the two next deadlines.
   */
  override async alarm(): Promise<void> {
    // The retention sweep first and in memory: a storage failure below must not keep a credential or an opener alive.
    this.sweepRetention(this.now());
    try {
      this.ensureSchema();
      this.purgeExpired(this.now());
      this.pruneOwnerKeys(this.now());
      const mailbox = this.ctx.storage.sql.exec("SELECT MIN(expiry) AS e FROM mailbox").one().e as number | null;
      const next = Math.min(mailbox === null ? Infinity : mailbox + MAILBOX_CLEANUP_SLACK_MS, this.nextRetention(this.now()) ?? Infinity);
      // Never schedule in the past of the real clock: that would loop when `now()` is replaced in tests.
      if (next !== Infinity) await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));
    } catch {
      // The platform retries a throwing alarm at most 6 times and then not again until the next setAlarm, so a failed
      // run (storage down, quota used up) must not throw: it sets its own retry, still inside the 1 hour bound.
      // If this fails too, the exception escapes and the platform retries; after its last retry the next mailbox request re-arms (`rearmCleanup`).
      await this.ctx.storage.setAlarm(Date.now() + MAILBOX_CLEANUP_RETRY_MS);
    }
  }

  // ---- TURN ----

  /** Credentials requested from the provider and not yet counted. In memory only: it just stops concurrent requests from passing the budget together. */
  private turnInFlight = 0;

  /** Reads today's budget use without writing. Returns the counter key and the credentials counted so far. */
  private turnBudget(): { key: string; used: number } {
    this.ensureSchema();
    const key = `daily/turn/${new Date(this.now()).toISOString().slice(0, 10)}`;
    const used = (this.ctx.storage.sql.exec("SELECT n FROM counters WHERE k = ?", key).toArray()[0]?.n as number | undefined) ?? 0;
    return { key, used };
  }

  /** The issue times (ms) of the credentials of the current window: those less than 600,000 ms old. Reads one row. */
  private turnWindowTimes(): number[] {
    this.ensureSchema();
    const row = this.ctx.storage.sql.exec("SELECT issued FROM turn_window WHERE id = 1").toArray()[0];
    return this.parseIssued(row?.issued as string | undefined).filter((t) => t > this.now() - TURN_WINDOW_MS);
  }

  private parseIssued(text: string | undefined): number[] {
    return (text ?? "").split(",").filter((p) => p.length > 0).map(Number).filter((n) => Number.isFinite(n));
  }

  /** Counts one issued credential in the day and in the window: the only writes of a turn request, made after the provider answered, in one transaction. */
  private countTurnCredential(issuedAt: number): void {
    const sql = this.ctx.storage.sql;
    this.ctx.storage.transactionSync(() => {
      // The key is taken now, not before the provider call: a credential handed out after 00:00 UTC counts for the new day.
      const key = `daily/turn/${new Date(issuedAt).toISOString().slice(0, 10)}`;
      sql.exec("DELETE FROM counters WHERE k LIKE 'daily/turn/%' AND k < ?", key); // earlier days only; ISO dates sort in day order
      sql.exec("INSERT INTO counters (k, n) VALUES (?, 1) ON CONFLICT (k) DO UPDATE SET n = n + 1", key);
      const row = sql.exec("SELECT issued FROM turn_window WHERE id = 1").toArray()[0];
      const times = [...this.parseIssued(row?.issued as string | undefined).filter((t) => t > issuedAt - TURN_WINDOW_MS), issuedAt];
      sql.exec("INSERT INTO turn_window (id, issued) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET issued = excluded.issued", times.join(","));
    });
  }

  private async turn(ws: WebSocket, m: Extract<ClientMessage, { t: "turn" }>): Promise<void> {
    // Check 1 of "TURN credentials": in relay mode `ws` no credential is issued, whatever the token.
    if (this.relayMode() === "ws") return this.error(ws, m.id, "turn_unavailable");
    const me = this.conn(ws);
    if (!me.held.has(m.token)) return this.error(ws, m.id, "not_subscribed");
    // The peer must come from another IP pseudonym: one attacker with two connections is not a peer.
    const peers = [...(this.holders.get(m.token) ?? [])].filter((p) => p !== ws && this.conn(p).pseudonym !== me.pseudonym);
    if (peers.length === 0) return this.error(ws, m.id, "no_peer");
    if (!(await checkLimit(this.env.RL_TURN, me.pseudonym))) {
      return this.error(ws, m.id, "rate_limited", RATE_LIMIT_PERIOD_SECONDS);
    }
    // The daily budget and the credential window are the real cost control (spec, "TURN credentials"). A request that gets no credential writes no row
    // (spec, goal a: kill switch and provider failure must not cost rows), so both are read first and counted after the answer.
    let used: number;
    let inWindow: number;
    try {
      used = this.turnBudget().used;
      if (used + this.turnInFlight >= TURN_DAILY_BUDGET) return this.error(ws, m.id, "turn_unavailable");
      inWindow = this.turnWindowTimes().length;
    } catch {
      return this.error(ws, m.id, "turn_unavailable"); // storage failed: no credential, no provider call
    }
    if (inWindow + this.turnInFlight >= TURN_WINDOW_MAX) return this.error(ws, m.id, "turn_busy");
    const doFetch: FetchLike = (url, init) => fetch(url, init);
    this.turnInFlight++;
    let servers: IceServer[] | null;
    try {
      servers = await requestIceServers(this.env, TURN_TTL_SECONDS, TURN_TIMEOUT_MS, doFetch);
    } finally {
      this.turnInFlight--;
    }
    if (servers === null) return this.error(ws, m.id, "turn_unavailable");
    const issuedAt = this.now();
    try {
      this.countTurnCredential(issuedAt);
    } catch {
      return this.error(ws, m.id, "turn_unavailable"); // not counted: the credential is not handed out
    }
    // The user name of the credential, kept for the revoke: in memory and in the attachment of this connection, never in storage.
    const username = servers.find((s) => typeof s.username === "string")?.username;
    if (username !== undefined) {
      if (me.dropped || me.ended || !me.held.has(m.token) || !this.hasTwoPseudonyms(m.token)) {
        // The pair that justified the credential is gone already, so nobody holds it: revoke it now and hand it to nobody.
        this.revoke(username);
        return this.error(ws, m.id, "no_peer");
      }
      me.creds.push({ u: username, t: m.token, e: issuedAt + TURN_TTL_SECONDS * 1000 });
      this.addCredOwner(m.token, ws);
      this.trySaveAttachment(ws, me);
      await this.armRetention();
    }
    const reply: ServerMessage = { t: "turn", iceServers: servers, ttl: TURN_TTL_SECONDS };
    if (m.id !== undefined) reply.id = m.id;
    this.send(ws, reply);
  }

  // ---- WebSocket Hibernation API handlers ----

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    try {
      await this.handleMessage(ws, message);
    } catch {
      // No exception leaves the handler (spec, goal c, C5): a failure outside the dispatch has no client to answer, and the others stay untouched.
    }
  }

  private async handleMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const c = this.conn(ws);
    // A connection that has ended never counts again, and one the server dropped takes no action: the peer may keep sending until it answers the close
    // (platform: "the WebSocket is technically not disconnected"). The frame is not parsed, takes no token and gets no reply. The `dropped` flag survives a wake-up (attachment).
    if (c.ended || c.dropped) return;
    // A frame that arrived before the client's Close frame (readyState CLOSING) still takes effect: relay, mailbox write
    // and mailbox delete are not lost (spec, goal e; RFC 6455, 5.5.1). Replies to a closing socket fail inside `send`.
    const now = this.now();
    // The first check of every billed frame: the connect delay (spec, "Connect delay"). The frame is not parsed and takes no token.
    if (now < c.delayEnd) return this.drop(ws, CLOSE_TOO_EARLY, "wait for the connect delay");
    c.lastFrame = now; // idle timeouts: count from the last frame, refused ones included
    if (typeof message !== "string") return this.drop(ws, 1003, "text frames only");
    // The cheap length check comes first: a string of more than 32,768 code units has more than 32,768 bytes, and nothing has encoded it (spec, "Transport", row "Frame size").
    if (message.length > LIMITS.frame) return this.drop(ws, 1009, "frame too big");
    const bytes = frameByteLength(message);
    if (bytes > LIMITS.frame) return this.drop(ws, 1009, "frame too big");

    // Only the exact PING string is free: the platform answers it without waking this object. Every
    // other frame, a ping in another form included, is billed, so it takes a token from both buckets.
    const parsed = parseClientMessage(message);
    // The traffic limit counts every billed frame except an `app` frame, which counts against its room instead (spec, "Connections").
    if (!(parsed.ok && parsed.msg.t === "app")) {
      if (now >= c.trafficStart + TRAFFIC_WINDOW_MS) {
        c.trafficStart += Math.floor((now - c.trafficStart) / TRAFFIC_WINDOW_MS) * TRAFFIC_WINDOW_MS;
        c.trafficBytes = 0;
      }
      if (c.trafficBytes + bytes > TRAFFIC_LIMIT_BYTES) return this.drop(ws, CLOSE_TRAFFIC, "traffic limit");
      c.trafficBytes += bytes;
    }
    // A socket the constructor skipped (readyState CLOSING at the wake-up) is not counted yet. Count it before the shared bucket is looked up, so that its close frees the pseudonym entry (spec "Rate limits", Limits).
    this.count(c);
    // The time of the last frame and the traffic count survive a wake-up (spec, "Connections"): every billed frame saves them.
    this.trySaveAttachment(ws, c);
    c.bucket ??= new TokenBucket(now);
    const shared = this.pseudonymState(c.pseudonym).bucket;
    const refused = !c.bucket.take(now) ? c.bucket : !shared.take(now) ? shared : null;
    if (refused) return this.error(ws, parsed.ok ? (parsed.msg as { id?: number }).id : parsed.id, "rate_limited", refused.retryAfterSeconds(), parsed.ok && parsed.msg.t === "app" ? parsed.msg.token : undefined);
    if (!parsed.ok) return this.error(ws, parsed.id, parsed.code);

    const m = parsed.msg;
    try {
      await this.dispatch(ws, m);
    } catch {
      // The client gets one error frame and the connection stays open.
      this.error(ws, (m as { id?: number }).id, "server_error");
    }
  }

  private async dispatch(ws: WebSocket, m: ClientMessage): Promise<void> {
    if (m.t === "ping") return this.send(ws, { t: "pong" });
    if (m.t === "claim") return this.claim(ws, m);
    if (this.conn(ws).connId === undefined) return this.error(ws, m.t === "app" ? undefined : m.id, "not_claimed", undefined, m.t === "app" ? m.token : undefined);
    // No storage call here: claim, subscribe, unsubscribe, relay, turn and ping use none (spec criterion 39, goal e). Mailbox requests re-arm on their own (`rearmCleanup`); other traffic re-arms on the upgrade request (`fetch`).
    switch (m.t) {
      case "subscribe":
        return this.subscribe(ws, m);
      case "unsubscribe":
        return this.unsubscribe(ws, m);
      case "relay":
        return this.relay(ws, m);
      case "mailbox.write":
        return this.mailboxWrite(ws, m);
      case "mailbox.get":
        return this.mailboxGet(ws, m);
      case "mailbox.delete":
        return this.mailboxDelete(ws, m);
      case "turn":
        return this.turn(ws, m);
      case "room.open":
        return this.roomOpen(ws, m);
      case "app":
        return this.appFrame(ws, m);
    }
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    this.forget(ws);
    try {
      ws.close(code === 1005 || code === 1006 || code === 1015 ? 1000 : code);
    } catch {
      // already closed
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.forget(ws);
  }
}
