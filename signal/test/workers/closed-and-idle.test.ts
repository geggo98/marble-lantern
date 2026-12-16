// Owner's decision of 2026-12-08, D1 (spec "Connections", "Rate limits", "Failure modes", criteria 43, 44, 45, 48): what happens to a connection
// that the server dropped, and the idle timeout. Expected values come from the spec text, never from the output of the code under test.
// Dropped connections are simulated the way a client that never answers the Close frame behaves: `close` of the server socket does nothing,
// so the platform ends nothing and the socket keeps delivering frames (security argument, finding G2-1).
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import { VER_A, blobOfSize, closeAll, connect, connectUnclaimed, freshB16, freshB32, freshIp, open, setClock, stub, tickingClock, wrap, ORIGIN, type Client } from "../support/client";

afterEach(async () => {
  closeAll();
  vi.restoreAllMocks();
  await setClock(null);
});

type Bucket = { level: number };
type Inner = {
  drop(ws: WebSocket, code: number, reason: string): void;
  conns: WeakMap<WebSocket, { bucket?: Bucket; rateLimitedReplies: number; dropped?: boolean; held: Set<string> }>;
  pseudonyms: Map<string, { conns: number; bucket: Bucket }>;
  totalConnections: number;
};
const inner = (i: Rendezvous) => i as unknown as Inner;
const socketOf = (state: DurableObjectState, c: Client): WebSocket => {
  const ws = state.getWebSockets().find((w) => (w.deserializeAttachment() as { c?: string } | null)?.c === c.connId);
  if (!ws) throw new Error("server socket not found");
  return ws;
};
/** A client that never answers the Close frame: the server's `close` leaves the socket open. */
const silenceClose = (ws: WebSocket): void => {
  (ws as unknown as { close: () => void }).close = () => {};
};
const pseudonymOf = (ws: WebSocket) => (ws.deserializeAttachment() as { p: string }).p;
const settle = () => new Promise((r) => setTimeout(r, 80));
/** Opens one upgrade from a fresh address at the given clock reading and closes it again. */
async function upgradeAt(ms: number): Promise<number> {
  await setClock(ms);
  const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": freshIp() });
  if (res.webSocket) wrap(res.webSocket).close();
  return res.status;
}

describe("criterion 43 (D1): every frame of a dropped connection is ignored without parsing, counting or reply, before and after a wake-up", () => {
  // Oracle: spec "Connections", bullet "Drop": "the DO ignores every frame of that socket, also after a wake-up: it does not parse the frame, takes no token from a bucket,
  // counts no rate_limited reply, sends no reply and changes no state"; criterion 43. Contribution: the dropped guard of webSocketMessage, both from memory and from the attachment.
  for (const code of [1003, 1008, 1009, 4000, 4001]) {
    for (const woken of [false, true]) {
      it(`after a drop with ${code}${woken ? " and a wake-up" : ""}: claim, subscribe, relay, mailbox.write, turn and garbage change nothing and get no reply`, async () => {
        await setClock(Date.now());
        const T = freshB16();
        const A = await connect();
        const B = await connect();
        await A.request({ t: "subscribe", tokens: [T] });
        await B.request({ t: "subscribe", tokens: [T] });
        await B.sync();
        const fetchSpy = vi.spyOn(globalThis, "fetch");
        const seenB = B.frames.length;
        const result = await runInDurableObject(stub(), async (inst: Rendezvous, state) => {
          const ws = socketOf(state, A);
          const p = pseudonymOf(ws);
          silenceClose(ws);
          const sent: string[] = [];
          (ws as unknown as { send: (s: string) => void }).send = (s) => { sent.push(s); };
          inner(inst).drop(ws, code, "test");
          sent.length = 0;
          if (woken) inner(inst).conns.delete(ws); // a wake-up: the state comes back from the attachment alone
          const bucketsBefore = [inner(inst).conns.get(ws)?.bucket?.level, inner(inst).pseudonyms.get(p)?.bucket.level];
          const totalBefore = inner(inst).totalConnections;
          const parse = vi.spyOn(JSON, "parse");
          const frames = [
            { t: "claim", id: 1, connId: B.connId },
            { t: "subscribe", id: 2, tokens: [T] },
            { t: "relay", id: 3, token: T, blob: blobOfSize(3) },
            { t: "mailbox.write", id: 4, inviteId: freshB32(), slot: "offer", blob: "AA", verifier: VER_A },
            { t: "turn", id: 5, token: T },
          ].map((f) => JSON.stringify(f));
          for (const f of [...frames, "{not json", ...Array.from({ length: 150 }, () => '{"t":"ping" }')]) await inst.webSocketMessage(ws, f);
          const parseCalls = parse.mock.calls.length;
          parse.mockRestore();
          return {
            sent,
            parseCalls,
            bucketsAfter: [inner(inst).conns.get(ws)?.bucket?.level, inner(inst).pseudonyms.get(p)?.bucket.level],
            bucketsBefore,
            replies: inner(inst).conns.get(ws)?.rateLimitedReplies ?? 0,
            totalDelta: inner(inst).totalConnections - totalBefore,
          };
        });
        expect(result.sent, "replies on the dropped socket").toEqual([]);
        expect(result.parseCalls, "JSON.parse calls").toBe(0);
        expect(result.bucketsAfter, "buckets").toEqual(result.bucketsBefore);
        expect(result.replies, "rate_limited replies").toBe(0);
        expect(result.totalDelta, "connection count").toBe(0);
        await B.sync();
        // the drop itself tells B that it is alone on T (spec "Connections", bullet "Drop"); the ignored frames add nothing to it
        expect(B.frames.slice(seenB).filter((f) => f.t !== "pong"), "frames at the other connection").toEqual([{ t: "presence", on: [], off: [T] }]);
        expect(B.closed).toBeNull();
        expect(fetchSpy).not.toHaveBeenCalled();
        // B is the only holder of T again, and the dropped socket did not take B's connection ID
        expect((await B.request({ t: "relay", token: T, blob: "AA" })).code).toBe("no_peer");
      });
    }
  }
});

describe("criterion 43 (D1), real refusal paths: 1003, 1009 and 1008 mark the connection dropped", () => {
  // Oracle: spec "Connections", bullet "Drop", and criterion 43: after the drop with each of 1003, 1008, 1009, 4000 and 4001, further frames change no state and get no reply.
  // The test above calls drop() with the code; here each code is reached through its real trigger (4000 and 4001 have theirs in criteria 45 and 48).
  // Contribution: the `this.drop(...)` calls of handleMessage (1003, 1009) and error() (1008); a bare `ws.close(...)` there leaves the connection acting.
  const triggers: Array<[number, string, (inst: Rendezvous, ws: WebSocket) => Promise<void>]> = [
    [1003, "a binary frame", async (inst, ws) => { await inst.webSocketMessage(ws, new ArrayBuffer(1)); }],
    [1009, "a frame of 32,769 bytes", async (inst, ws) => { await inst.webSocketMessage(ws, "a".repeat(32_769)); }],
    // the clock is held still: 20 pings pass the bucket, the next ones are refused with rate_limited, and the 11th refusal within 10,000 ms drops the connection (burst close)
    [1008, "11 refusals in a burst", async (inst, ws) => { for (let i = 0; i < 125; i++) await inst.webSocketMessage(ws, '{"t":"ping" }'); }],
  ];
  for (const [code, name, trigger] of triggers) {
    it(`${code} (${name}): a later subscribe of the peer's token gets no reply and causes no presence at the peer`, async () => {
      await setClock(Date.now());
      const T = freshB16();
      const A = await connect();
      const B = await connect();
      await B.request({ t: "subscribe", tokens: [T] });
      await B.sync();
      const seen = B.frames.length;
      const sent = await runInDurableObject(stub(), async (inst: Rendezvous, state) => {
        const ws = socketOf(state, A);
        const closes: number[] = [];
        (ws as unknown as { close: (c: number) => void }).close = (c) => { closes.push(c); }; // the client never answers the Close frame
        const out: string[] = [];
        (ws as unknown as { send: (s: string) => void }).send = (s) => { out.push(s); };
        await trigger(inst, ws);
        if (!closes.includes(code)) throw new Error(`the trigger did not close with ${code}: ${closes}`);
        out.length = 0;
        await inst.webSocketMessage(ws, JSON.stringify({ t: "subscribe", id: 1, tokens: [T] }));
        return out;
      });
      await B.sync();
      expect(sent, "replies on the closed socket").toEqual([]);
      expect(B.frames.slice(seen).filter((f) => f.t === "presence"), "presence at the peer").toEqual([]);
    });
  }
});

describe("criterion 44 (D1): a dropped connection keeps its place under the caps until the platform ends it", () => {
  // Oracle: spec "Connections", bullet "Caps": "A connection counts against both caps from its accept until it has ended; a dropped connection still counts"; criterion 44:
  // with 8 connections of one pseudonym, the 9th upgrade gets 429 after the drop and 101 after the close event, also across an eviction. Contribution: drop() no longer frees; the constructor counts dropped sockets.
  it("with 8 connections of one address, a ninth upgrade gets 429 after the server dropped one and 101 after the DO handled that socket's close event", async () => {
    const IP = freshIp(); // a fresh address per test: a silenced socket of an earlier test may still hold a place of its own
    const cs: Client[] = [];
    for (let i = 0; i < 8; i++) cs.push(await connect(IP));
    const ws = await runInDurableObject(stub(), (inst: Rendezvous, state) => {
      const w = socketOf(state, cs[0]!);
      silenceClose(w);
      inner(inst).drop(w, 1003, "text frames only");
      return w;
    });
    expect((await open({ Origin: ORIGIN, "CF-Connecting-IP": IP })).status).toBe(429);
    await runInDurableObject(stub(), (inst: Rendezvous) => inst.webSocketClose(ws, 1000));
    const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": IP });
    expect(res.status).toBe(101);
    wrap(res.webSocket!).close();
  });
  it("a socket that the platform lists as CLOSING at a wake-up still counts when it is marked dropped (real workerd: CLOSING after the Close frame)", async () => {
    // Oracle: spec "Connections", bullet "Caps": "After a wake-up, the DO counts every socket that ctx.getWebSockets() returns, dropped sockets included"; criterion 44.
    // Measured on workerd: a dropped socket is CLOSING (readyState 2) when the DO wakes up. The dropped check in the constructor must come BEFORE the readyState check.
    // Contribution: the order of the two branches in the constructor.
    const p = freshIp();
    await connect(p); // creates the instance
    const counts = await runInDurableObject(stub(), (inst: Rendezvous, state) => {
      const fake = { readyState: 2, deserializeAttachment: () => ({ p, tokens: [], d: true }), serializeAttachment: () => {}, send: () => {}, close: () => {} } as unknown as WebSocket;
      const real = state.getWebSockets.bind(state);
      // the base class of a Durable Object accepts only the platform's own ctx, so its getWebSockets is replaced for the one construction
      (state as unknown as { getWebSockets: () => WebSocket[] }).getWebSockets = () => [fake];
      const Ctor = inst.constructor as new (c: DurableObjectState, e: unknown) => Rendezvous;
      let woken: Rendezvous;
      try {
        woken = new Ctor(state, (inst as unknown as { env: unknown }).env);
      } finally {
        (state as unknown as { getWebSockets: () => WebSocket[] }).getWebSockets = real;
      }
      return { total: inner(woken).totalConnections, own: inner(woken).pseudonyms.get(p)?.conns };
    });
    expect(counts).toEqual({ total: 1, own: 1 });
  });
  it("the same holds when the DO is evicted between the drop and the ninth upgrade: after the wake-up the dropped socket counts", async () => {
    const IP = freshIp(); // a fresh address per test: a silenced socket of an earlier test may still hold a place of its own
    const cs: Client[] = [];
    for (let i = 0; i < 8; i++) cs.push(await connect(IP));
    await runInDurableObject(stub(), (inst: Rendezvous, state) => {
      const w = socketOf(state, cs[0]!);
      silenceClose(w);
      inner(inst).drop(w, 1008, "rate limit abuse");
    });
    await evictDurableObject(stub());
    expect((await open({ Origin: ORIGIN, "CF-Connecting-IP": IP })).status).toBe(429);
    expect(await runInDurableObject(stub(), (inst: Rendezvous) => inner(inst).totalConnections)).toBe(8);
  });
  it("a connection that a newer claim replaced (4000) keeps its place until its close event; the replacing connection takes its own", async () => {
    const IP = freshIp(); // a fresh address per test: a silenced socket of an earlier test may still hold a place of its own
    const cs: Client[] = [];
    for (let i = 0; i < 8; i++) cs.push(await connect(IP));
    const ws = await runInDurableObject(stub(), (_i: Rendezvous, state) => {
      const w = socketOf(state, cs[0]!);
      silenceClose(w);
      return w;
    });
    const newer = await connectUnclaimed();
    expect((await newer.request({ t: "claim", connId: cs[0]!.connId })).t).toBe("ok");
    expect((await open({ Origin: ORIGIN, "CF-Connecting-IP": IP })).status).toBe(429); // the replaced socket still counts
    await runInDurableObject(stub(), (inst: Rendezvous) => inst.webSocketClose(ws, 1000));
    const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": IP });
    expect(res.status).toBe(101);
    wrap(res.webSocket!).close();
  });
});

describe("criterion 45 (F-B2): after the DO handled the close event of a socket, a later message or error event of it counts nothing", () => {
  // Oracle: spec "Connections", bullet "Caps": "A connection that has ended never counts again, also not when a message or error event of its socket arrives after its close event";
  // criterion 45. Contribution: the `ended` mark of a connection.
  it("close, then error, then message: both counts and the pseudonym table stay where the close left them", async () => {
    const A = await connect();
    await A.sync();
    await runInDurableObject(stub(), async (inst: Rendezvous, state) => {
      const ws = socketOf(state, A);
      const p = pseudonymOf(ws);
      const total = inner(inst).totalConnections;
      await inst.webSocketClose(ws, 1000);
      expect(inner(inst).totalConnections).toBe(total - 1);
      await inst.webSocketError(ws);
      await inst.webSocketMessage(ws, JSON.stringify({ t: "unsubscribe", tokens: [freshB16()] }));
      expect(inner(inst).totalConnections, "after error and message").toBe(total - 1);
      expect(inner(inst).pseudonyms.has(p), "pseudonym entry").toBe(false);
    });
  });
  it("error, then message: the same", async () => {
    const A = await connect();
    await A.sync();
    await runInDurableObject(stub(), async (inst: Rendezvous, state) => {
      const ws = socketOf(state, A);
      const p = pseudonymOf(ws);
      const total = inner(inst).totalConnections;
      await inst.webSocketError(ws);
      await inst.webSocketMessage(ws, '{"t":"ping" }');
      await inst.webSocketClose(ws, 1000);
      expect(inner(inst).totalConnections).toBe(total - 1);
      expect(inner(inst).pseudonyms.has(p)).toBe(false);
    });
  });
});

describe("criterion 48 (D1, proposal): a connection that holds no token and sends no frame for 60,000 ms is closed with 4001 by the next upgrade", () => {
  // Oracle: spec "Connections", bullet "Idle timeout", and criterion 48: an upgrade at t0 + 59,999 ms leaves the connection open, at t0 + 60,000 ms it closes it with 4001, also across an eviction;
  // a frame at t0 + 30,000 ms moves the earliest close to t0 + 90,000 ms; the exact ping does not; a connection with a token is never closed; a connection without any frame counts from its accept.
  // Contribution: the idle check in fetch() (ON point 60,000, OFF point 59,999), the time of the last frame in the attachment.
  const closedAfter = async (c: Client) => {
    await settle();
    return c.closed;
  };
  it("claimed, no token: open at t0 + 59,999 ms, closed with 4001 at t0 + 60,000 ms", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const A = await connect(); // its claim is the last frame, at t0
    expect(await upgradeAt(t0 + 59_999)).toBe(101);
    expect(await closedAfter(A)).toBeNull();
    expect(await upgradeAt(t0 + 60_000)).toBe(101);
    expect((await A.waitClosed()).code).toBe(4001);
  });
  it("the same across an eviction between the last frame and the upgrade", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const A = await connect();
    await evictDurableObject(stub());
    expect(await upgradeAt(t0 + 59_999)).toBe(101);
    expect(await closedAfter(A)).toBeNull();
    await evictDurableObject(stub());
    expect(await upgradeAt(t0 + 60_000)).toBe(101);
    expect((await A.waitClosed()).code).toBe(4001);
  });
  it("an upgrade that a cap refuses runs the idle check first: 8 idle connections of one address, the ninth upgrade of that address gets 429 and closes them", async () => {
    // Oracle: spec "Connections", bullet "Idle timeout": "...closes it with code 4001 at the latest when it handles the next upgrade request, before it checks the caps"; criterion 48.
    // Contribution: the position of dropIdle() before the cap check in fetch() (OFF point 59,999 ms: 429 and nothing closes; ON point 60,000 ms: 429 and all 8 close).
    const ip = freshIp();
    const t0 = Date.now();
    await setClock(t0);
    const cs: Client[] = [];
    for (let i = 0; i < 8; i++) cs.push(await connect(ip));
    await setClock(t0 + 59_999);
    expect((await open({ Origin: ORIGIN, "CF-Connecting-IP": ip })).status).toBe(429);
    await settle();
    for (const c of cs) expect(c.closed).toBeNull();
    await setClock(t0 + 60_000);
    expect((await open({ Origin: ORIGIN, "CF-Connecting-IP": ip })).status).toBe(429);
    for (const c of cs) expect((await c.waitClosed(2000)).code).toBe(4001);
    // after their close events the places are free again (the same address gets a 101)
    await settle();
    const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": ip });
    expect(res.status).toBe(101);
    wrap(res.webSocket!).close();
  });
  it("a frame at t0 + 30,000 ms moves the earliest close to t0 + 90,000 ms", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const A = await connect();
    await setClock(t0 + 30_000);
    expect((await A.request({ t: "unsubscribe", tokens: [freshB16()] })).t).toBe("ok");
    expect(await upgradeAt(t0 + 89_999)).toBe(101);
    expect(await closedAfter(A)).toBeNull();
    expect(await upgradeAt(t0 + 90_000)).toBe(101);
    expect((await A.waitClosed()).code).toBe(4001);
  });
  it("a frame that saves no attachment of its own (relay on a token not held) at t0 + 30,000 ms moves the close to t0 + 90,000 ms, also across an eviction", async () => {
    // Oracle: spec "Connections", bullet "Idle timeout": "The time counts from the connection's last frame ... and it survives a wake-up".
    // Contribution: the save of the time of the last frame for a connection without a token (the claim's own save holds the older time).
    const t0 = Date.now();
    await setClock(t0);
    const A = await connect();
    await setClock(t0 + 30_000);
    expect((await A.request({ t: "relay", token: freshB16(), blob: "AA" })).code).toBe("not_subscribed");
    await evictDurableObject(stub());
    expect(await upgradeAt(t0 + 89_999)).toBe(101);
    expect(await closedAfter(A)).toBeNull();
    expect(await upgradeAt(t0 + 90_000)).toBe(101);
    expect((await A.waitClosed()).code).toBe(4001);
  });
  it("the exact ping at t0 + 30,000 ms does not move it", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const A = await connect();
    await setClock(t0 + 30_000);
    await A.sync();
    expect(await upgradeAt(t0 + 60_000)).toBe(101);
    expect((await A.waitClosed()).code).toBe(4001);
  });
  it("a connection that holds one token stays open at t0 + 600,000 ms", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const A = await connect();
    expect((await A.request({ t: "subscribe", tokens: [freshB16()] })).t).toBe("ok");
    expect(await upgradeAt(t0 + 600_000)).toBe(101);
    expect(await closedAfter(A)).toBeNull();
  });
  it("a connection that unsubscribed its last token is idle from that frame on", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const A = await connect();
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await setClock(t0 + 100_000);
    await A.request({ t: "unsubscribe", tokens: [T] });
    expect(await upgradeAt(t0 + 159_999)).toBe(101);
    expect(await closedAfter(A)).toBeNull();
    expect(await upgradeAt(t0 + 160_000)).toBe(101);
    expect((await A.waitClosed()).code).toBe(4001);
  });
  it("a connection that never sent a frame counts from the end of its connect delay (criterion 48, owner's decision D10: wait 3,000 ms, accept at t1: open at t1 + 62,999 ms, closed at t1 + 63,000 ms)", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const A = await connectUnclaimed(freshIp(), ORIGIN, { keepDelay: true });
    expect(await upgradeAt(t0 + 62_999)).toBe(101);
    expect(await closedAfter(A)).toBeNull();
    expect(await upgradeAt(t0 + 63_000)).toBe(101);
    expect((await A.waitClosed()).code).toBe(4001);
  });
  it("after the close with 4001 the connection is dropped: it keeps its place under the caps and its frames are ignored", async () => {
    const ip = freshIp();
    const t0 = Date.now();
    await setClock(t0);
    const cs: Client[] = [];
    for (let i = 0; i < 8; i++) cs.push(await connect(ip));
    const ws = await runInDurableObject(stub(), (_i: Rendezvous, state) => {
      for (const w of state.getWebSockets()) silenceClose(w); // no client answers a Close frame
      return socketOf(state, cs[0]!);
    });
    expect(await upgradeAt(t0 + 60_000)).toBe(101); // all 8 are idle; every one is dropped; the check runs before the caps
    await settle();
    expect((await open({ Origin: ORIGIN, "CF-Connecting-IP": ip })).status).toBe(429); // dropped sockets still count
    const sent = await runInDurableObject(stub(), async (inst: Rendezvous) => {
      const out: string[] = [];
      (ws as unknown as { send: (s: string) => void }).send = (s) => { out.push(s); };
      await inst.webSocketMessage(ws, JSON.stringify({ t: "subscribe", id: 1, tokens: [freshB16()] }));
      return out;
    });
    expect(sent).toEqual([]);
  });
});
