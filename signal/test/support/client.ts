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
/** Unique 32-byte value for each call, so that tests do not share tokens. */
export function freshB32(): string {
  counter += 1;
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  b[0] = counter & 255;
  b[31] = (b[31] ?? 0) & 0xfc; // 32 bytes: always canonical
  return b64urlEncode(b);
}
export function blobOfSize(n: number, fill = 0x5a): string {
  return b64urlEncode(new Uint8Array(n).fill(fill));
}

export interface Client {
  ws: WebSocket;
  frames: Frame[];
  closed: { code: number; reason: string } | null;
  send(m: unknown): void;
  /** Sends a request with a fresh id and returns the frame that carries the same id. */
  request(m: Record<string, unknown>): Promise<Frame>;
  waitFor(pred: (f: Frame) => boolean, ms?: number): Promise<Frame>;
  waitClosed(ms?: number): Promise<{ code: number; reason: string }>;
  /** Returns after every frame that the server sent before now has arrived. */
  sync(): Promise<void>;
  close(): void;
}

let nextId = 1;

export async function open(headers: Record<string, string>): Promise<Response> {
  return exports.default.fetch("http://localhost/v1/ws", { headers: { Upgrade: "websocket", ...headers } });
}

const live: Client[] = [];

/** Closes every client that `connect` opened; call it from `afterEach`. */
export function closeAll(): void {
  for (const c of live.splice(0)) c.close();
}

export async function connect(ip: string = freshIp(), origin: string = ORIGIN): Promise<Client> {
  const res = await open({ Origin: origin, "CF-Connecting-IP": ip });
  if (res.status !== 101 || !res.webSocket) throw new Error(`upgrade failed: ${res.status}`);
  const c = wrap(res.webSocket);
  live.push(c);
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
        const timer = setTimeout(() => reject(new Error(`timeout; frames so far: ${JSON.stringify(frames).slice(0, 500)}`)), ms);
        const check = () => {
          const f = frames.find(pred);
          if (f) { clearTimeout(timer); resolve(f); return true; }
          return false;
        };
        if (!check()) waiters.push(() => check());
      }),
    waitClosed: (ms = 3000) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timeout waiting for close")), ms);
        const check = () => { if (c.closed) { clearTimeout(timer); resolve(c.closed); return true; } return false; };
        if (!check()) waiters.push(() => check());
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

/** Starts to record every SQL cursor of the live Durable Object instance. Pair it with `rowsReadSince`. */
export async function startRowsRead(): Promise<void> {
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

/** Stops the recording and returns the sum of `rowsRead` over all cursors since `startRowsRead`. */
export async function rowsReadSince(): Promise<number> {
  return runInDurableObject(stub(), (instance: Rendezvous) => {
    const probe = (instance as unknown as { probe: { cursors: { rowsRead: number }[]; restore: () => void } }).probe;
    probe.restore();
    return probe.cursors.reduce((sum, c) => sum + c.rowsRead, 0);
  });
}
