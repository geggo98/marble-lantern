import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { rendezvousStub, type Rendezvous } from "../../src/rendezvous";
import { b64urlEncode } from "../../src/protocol";

export const ORIGIN = "http://localhost:5173";
export const ORIGIN_OTHER = "http://localhost:9999";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Frame = Record<string, any>;

let counter = 0;
let ipCounter = 0;
/**
 * A fresh unique IPv6 address in the documentation range 2001:db8::/32 (RFC 3849) per call. Each
 * address sits in its own /64, because the Worker keys its limits on the /64 prefix.
 */
export function freshIp(): string {
  ipCounter += 1;
  return `2001:db8:0:${ipCounter.toString(16)}::1`;
}
/** Unique 32-byte value for each call (an invite ID), so that tests do not share mailboxes. */
export function freshB32(): string {
  counter += 1;
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  b[0] = counter & 255;
  return b64urlEncode(b);
}
/** Unique 16-byte value for each call (a presence token or a connection ID). */
export function freshB16(): string {
  counter += 1;
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[0] = counter & 255;
  return b64urlEncode(b);
}
export const bytesB64 = (n: number, fill: number): string => b64urlEncode(new Uint8Array(n).fill(fill));

// Capabilities and their verifiers. Every verifier is SHA-256(cap), computed outside the code under test
// (`openssl dgst -sha256` over 32 copies of the byte) and written here as a constant. The verifier of 32
// zero bytes, 66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925 in hexadecimal, is the one
// that the spec names (section "Done looks like").
export const CAP_A = bytesB64(32, 0x00);
export const VER_A = "Zmh6rfhivXdsj8GLjp-OIAiXFIVu4jOzkCpZHQ1fKSU";
export const CAP_B = bytesB64(32, 0x01);
export const VER_B = "cs1uhCLEB_ttCYaQ8RMLfe1-wvf14dML2dUh8BU2N5M";
/** A capability that matches neither verifier above. */
export const CAP_WRONG = bytesB64(32, 0x02);
export const VER_WRONG = "dYd7tB05O1-4RVzmDs2N2gAdBjFklrFN-n-JVlbuyko";
export function blobOfSize(n: number, fill = 0x5a): string {
  return b64urlEncode(new Uint8Array(n).fill(fill));
}

export interface Client {
  ws: WebSocket;
  /** The connection ID that `connect` claimed; undefined for `connectUnclaimed`. */
  connId?: string;
  frames: Frame[];
  closed: { code: number; reason: string } | null;
  send(m: unknown): void;
  /** Sends a request with a fresh id and returns the frame that carries the same id. */
  request(m: Record<string, unknown>): Promise<Frame>;
  waitFor(pred: (f: Frame) => boolean, ms?: number): Promise<Frame>;
  /** Like `waitFor`, but looks only at the frames from index `from` on, and also returns when the connection closes (then with `undefined`). */
  waitAfter(from: number, pred: (f: Frame) => boolean, ms?: number): Promise<Frame | undefined>;
  waitClosed(ms?: number): Promise<{ code: number; reason: string }>;
  /** Returns after every frame that the server sent before now has arrived. */
  sync(): Promise<void>;
  close(): void;
}

let nextId = 1;

export async function open(headers: Record<string, string>): Promise<Response> {
  return exports.default.fetch("http://localhost/v2/ws", { headers: { Upgrade: "websocket", ...headers } });
}

const live: Client[] = [];

/** Closes every client that `connect` opened; call it from `afterEach`. */
export function closeAll(): void {
  for (const c of live.splice(0)) c.close();
}

/**
 * Opens a connection and does not claim a connection ID. Unless `keepDelay` is set, the connect delay of `hello` (spec, "Connect delay")
 * is lifted at once, so that the test can send its first frame: the delay has its own tests, which pass `keepDelay`.
 */
export async function connectUnclaimed(ip: string = freshIp(), origin: string = ORIGIN, opts: { keepDelay?: boolean } = {}): Promise<Client> {
  const res = await open({ Origin: origin, "CF-Connecting-IP": ip });
  if (res.status !== 101 || !res.webSocket) throw new Error(`upgrade failed: ${res.status}`);
  const c = wrap(res.webSocket);
  live.push(c);
  if (!opts.keepDelay) await skipConnectDelay();
  return c;
}

/** Ends the connect delay of every connection that still waits (its end becomes 0, so that a test may move the clock back) and starts its traffic window at the clock of the Durable Object now. */
export async function skipConnectDelay(): Promise<void> {
  await runInDurableObject(stub(), (instance: Rendezvous, state) => {
    const now = instance.now();
    for (const ws of state.getWebSockets()) {
      const a = ws.deserializeAttachment() as { d?: true; w?: number; ts?: number } | null;
      if (!a || a.d || a.w === undefined || a.w <= now) continue;
      ws.serializeAttachment({ ...a, w: 0, ts: now });
      const c = (instance as unknown as { conn(w: WebSocket): { delayEnd: number; trafficStart: number } }).conn(ws);
      c.delayEnd = 0;
      c.trafficStart = now;
    }
  });
}

/**
 * Gives an unclaimed connection `n` rate_limited replies without ever reaching the burst close (spec "Rate limits", row Abuse, burst rule):
 * each round sets the clock to `t`, sends 20 frames that the bucket of the connection passes and `k <= 10` that it refuses, waits for the last reply,
 * and moves the clock on by the burst window plus 1 ms, so that the refusals of the round are out of the window and the bucket is full again.
 * Returns the clock for the next round. The frames are answered with not_claimed or rate_limited, so the connection must be unclaimed.
 */
export async function refuseInRounds(c: Client, n: number, t: number): Promise<number> {
  let left = n;
  while (left > 0) {
    await setClock(t);
    const k = Math.min(left, 10);
    let last = 0;
    for (let i = 0; i < 20 + k; i++) {
      last = nextId++;
      c.send({ t: "unsubscribe", id: last, tokens: [freshB16()] });
    }
    await c.waitFor((f) => f.id === last);
    left -= k;
    t += 10_001;
  }
  return t;
}

/** Opens a connection and claims a fresh connection ID (spec: the first request of a connection). */
export async function connect(ip: string = freshIp(), origin: string = ORIGIN, connId: string = freshB16()): Promise<Client> {
  const c = await connectUnclaimed(ip, origin);
  const r = await c.request({ t: "claim", connId });
  if (r.t !== "ok") throw new Error(`claim failed: ${JSON.stringify(r)}`);
  c.connId = connId;
  return c;
}

export function wrap(ws: WebSocket): Client {
  const frames: Frame[] = [];
  const waiters: (() => void)[] = [];
  const c: Client = {
    ws,
    frames,
    closed: null,
    send: (m) => ws.send(typeof m === "string" ? m : JSON.stringify(m)),
    request: async (m) => {
      const id = nextId++;
      c.send({ ...m, id });
      return c.waitFor((f) => f.id === id);
    },
    waitFor: (pred, ms = 3000) =>
      new Promise<Frame>((resolve, reject) => {
        const done = () => { clearTimeout(timer); const i = waiters.indexOf(check); if (i >= 0) waiters.splice(i, 1); };
        const timer = setTimeout(() => { done(); reject(new Error(`timeout; frames so far: ${JSON.stringify(frames).slice(0, 500)}`)); }, ms);
        const check = () => {
          const f = frames.find(pred);
          if (f) { done(); resolve(f); return true; }
          return false;
        };
        if (!check()) waiters.push(check);
      }),
    waitClosed: (ms = 3000) =>
      new Promise((resolve, reject) => {
        const done = () => { clearTimeout(timer); const i = waiters.indexOf(check); if (i >= 0) waiters.splice(i, 1); };
        const timer = setTimeout(() => { done(); reject(new Error("timeout waiting for close")); }, ms);
        const check = () => { if (c.closed) { done(); resolve(c.closed); return true; } return false; };
        if (!check()) waiters.push(check);
      }),
    waitAfter: (from, pred, ms = 5000) =>
      new Promise<Frame | undefined>((resolve, reject) => {
        const done = () => { clearTimeout(timer); const i = waiters.indexOf(check); if (i >= 0) waiters.splice(i, 1); };
        const timer = setTimeout(() => { done(); reject(new Error(`timeout after ${ms} ms`)); }, ms);
        const check = () => {
          for (let i = from; i < frames.length; i++) if (pred(frames[i]!)) { done(); resolve(frames[i]); return true; }
          if (c.closed) { done(); resolve(undefined); return true; }
          return false;
        };
        if (!check()) waiters.push(check);
      }),
    sync: async () => {
      // The exact compact ping is answered by the platform auto-response and is exempt from every
      // limit. Any other ping would take a token from the bucket.
      c.send('{"t":"ping"}');
      const n = frames.length;
      await c.waitFor((f) => f.t === "pong" && frames.indexOf(f) >= n);
    },
    close: () => { try { ws.close(1000); } catch { /* already closed */ } },
  };
  ws.addEventListener("message", (e) => {
    frames.push(JSON.parse(e.data as string));
    for (const w of [...waiters]) w();
  });
  ws.addEventListener("close", (e) => {
    c.closed = { code: e.code, reason: e.reason };
    for (const w of [...waiters]) w();
  });
  ws.accept();
  return c;
}

export function stub() {
  return rendezvousStub(env);
}

/** Replaces the clock of the live Durable Object instance. Pass null to restore the real clock. */
export async function setClock(ms: number | null): Promise<void> {
  await runInDurableObject(stub(), (instance: Rendezvous) => {
    (instance as { now: () => number }).now = ms === null ? () => Date.now() : () => ms;
  });
}

/** Replaces the clock of the live Durable Object instance by one that moves `stepMs` forward on every read, so that no token bucket ever refuses. Pass null to restore the real clock. */
export async function tickingClock(stepMs: number | null, startMs: number = Date.now()): Promise<void> {
  await runInDurableObject(stub(), (instance: Rendezvous) => {
    let t = startMs;
    (instance as { now: () => number }).now = stepMs === null ? () => Date.now() : () => (t += stepMs);
  });
}

/**
 * Stores `n` live mailboxes through the protocol: one offer each, under a fresh invite ID, from fresh
 * IP addresses (10 offers per address, the limit of RL_MAILBOX). The expiry of each is the clock of the
 * Durable Object plus 48 hours at the time of its write; set the clock before the call.
 */
export async function fillMailboxes(n: number): Promise<string[]> {
  const ids: string[] = [];
  const perIp = 10;
  const jobs: (() => Promise<void>)[] = [];
  for (let done = 0; done < n; done += perIp) {
    const count = Math.min(perIp, n - done);
    jobs.push(async () => {
      const c = await connect();
      for (let i = 0; i < count; i++) {
        const inviteId = freshB32();
        const r = await c.request({ t: "mailbox.write", inviteId, slot: "offer", blob: "AA", verifier: VER_A });
        if (r.t !== "ok") throw new Error(`fill failed: ${JSON.stringify(r)}`);
        ids.push(inviteId);
      }
      c.close();
      await c.waitClosed();
    });
  }
  for (let i = 0; i < jobs.length; i += 10) await Promise.all(jobs.slice(i, i + 10).map((j) => j()));
  return ids;
}

/** Starts to record every SQL cursor of the live Durable Object instance. Pair it with `rowCountsSince`. */
export async function startRowCounts(): Promise<void> {
  await runInDurableObject(stub(), (instance: Rendezvous, state) => {
    const sql = state.storage.sql as unknown as { exec: (...a: unknown[]) => SqlStorageCursor<Record<string, SqlStorageValue>> };
    const original = sql.exec.bind(sql);
    const cursors: SqlStorageCursor<Record<string, SqlStorageValue>>[] = [];
    sql.exec = (...a: unknown[]) => {
      const cursor = original(...a);
      cursors.push(cursor);
      return cursor;
    };
    (instance as unknown as { probe: unknown }).probe = { cursors, restore: () => { sql.exec = original; } };
  });
}

/** Stops the recording; returns the sums of `rowsRead` and `rowsWritten` over all cursors since `startRowCounts`, and the number of cursors. */
export async function rowCountsSince(): Promise<{ read: number; written: number; calls: number }> {
  return runInDurableObject(stub(), (instance: Rendezvous) => {
    const probe = (instance as unknown as { probe: { cursors: { rowsRead: number; rowsWritten: number }[]; restore: () => void } }).probe;
    probe.restore();
    return {
      read: probe.cursors.reduce((sum, c) => sum + c.rowsRead, 0),
      written: probe.cursors.reduce((sum, c) => sum + c.rowsWritten, 0),
      calls: probe.cursors.length,
    };
  });
}

/** Makes every `ctx.storage.sql.exec` of the live Durable Object throw (criterion 42). Pair it with `restoreStorage`. */
export async function breakStorage(): Promise<void> {
  await runInDurableObject(stub(), (instance: Rendezvous, state) => {
    const sql = state.storage.sql as unknown as { exec: (...a: unknown[]) => unknown };
    const original = sql.exec;
    sql.exec = () => { throw new Error("storage down"); };
    (instance as unknown as { unbreak: () => void }).unbreak = () => { sql.exec = original; };
  });
}
export async function restoreStorage(): Promise<void> {
  await runInDurableObject(stub(), (instance: Rendezvous) => {
    const u = (instance as unknown as { unbreak?: () => void }).unbreak;
    u?.();
    delete (instance as unknown as { unbreak?: () => void }).unbreak;
  });
}

/** Counts the calls of `ctx.storage.sql.exec` while `fn` runs in the test (criterion 39). */
export async function storageCalls(fn: () => Promise<void>): Promise<number> {
  await startRowCounts();
  await fn();
  return (await rowCountsSince()).calls;
}

/** The server-side socket of a claimed client. */
export function socketOf(state: DurableObjectState, c: Client): WebSocket {
  const ws = state.getWebSockets().find((w) => (w.deserializeAttachment() as { c?: string } | null)?.c === c.connId);
  if (!ws) throw new Error("server socket not found");
  return ws;
}

const savedEnv = new Map<string, unknown>();
/**
 * Replaces bindings of the live Durable Object instance and of the Worker's own `env`; `{}` restores the originals.
 * The Worker reads `RELAY_MODE` at the upgrade and the Durable Object at `hello` and at every request.
 */
export async function patchEnv(patch: Record<string, unknown>): Promise<void> {
  const worker = env as unknown as Record<string, unknown>;
  await runInDurableObject(stub(), (inst: Rendezvous) => {
    const e = (inst as unknown as { env: Record<string, unknown> }).env;
    for (const [k, v] of savedEnv) { e[k] = v; worker[k] = v; }
    savedEnv.clear();
    for (const [k, v] of Object.entries(patch)) {
      savedEnv.set(k, e[k]);
      e[k] = v;
      worker[k] = v;
    }
  });
}

/** Opens one upgrade and returns the raw response (status 101 with a socket, or the refusal). */
export async function upgrade(ip: string = freshIp()): Promise<Response> {
  return open({ Origin: ORIGIN, "CF-Connecting-IP": ip });
}
