// Owner's decision D12 of 2026-12-09 (spec "Relay mode and the WebSocket relay"; criteria 55 (last sentence), 59 to 64, 58).
// Expected values come from the spec text, never from the output of the code under test.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import { blobOfSize, closeAll, connect, freshB16, freshIp, patchEnv, setClock, socketOf, storageCalls, stub, tickingClock, type Client } from "../support/client";

const T0 = 1_800_000_000_000; // 2027-01-15T08:00:00Z, a multiple of 1,000 ms
const ROOM_TTL = 7_200_000;
const ICE = [{ urls: ["stun:stun.cloudflare.com:3478"] }, { urls: ["turn:localhost:3478?transport=udp"], username: "user-1", credential: "cred-1" }];

beforeEach(async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation((async () => new Response(JSON.stringify({ iceServers: ICE }), { status: 201 })) as typeof fetch);
  await patchEnv({ RELAY_MODE: "both" });
  await runInDurableObject(stub(), (_i: Rendezvous, state) => { state.storage.sql.exec("DELETE FROM turn_window"); });
});
afterEach(async () => {
  closeAll();
  vi.restoreAllMocks();
  await setClock(null);
  await patchEnv({});
  await runInDurableObject(stub(), (_i: Rendezvous, state) => { state.storage.sql.exec("DELETE FROM turn_window"); });
});

const settle = (ms = 100) => new Promise((r) => setTimeout(r, ms));
/** A and B (two addresses) hold T. */
async function pair(): Promise<{ A: Client; B: Client; T: string }> {
  const [A, B] = [await connect(), await connect()] as [Client, Client];
  const T = freshB16();
  await A.request({ t: "subscribe", tokens: [T] });
  await B.request({ t: "subscribe", tokens: [T] });
  return { A, B, T };
}
async function openedPair(): Promise<{ A: Client; B: Client; T: string }> {
  const p = await pair();
  expect((await p.A.request({ t: "room.open", token: p.T })).t).toBe("room");
  return p;
}
const app = (c: Client, token: string, blob: string) => c.send({ t: "app", token, blob });
const appsOf = (c: Client) => c.frames.filter((f) => f.t === "app");

type Rec = { expiry: number | null; roomBytes: number; day: number; dayBytes: number; lastUse: number };
/** Test seam on the live instance: the record of a token (room and day) as the DO keeps it in memory. */
async function record(T: string): Promise<Rec | undefined> {
  return runInDurableObject(stub(), (inst: Rendezvous) => {
    const r = (inst as unknown as { records: Map<string, Rec> }).records.get(T);
    return r ? { ...r } : undefined;
  });
}
async function setDayBytes(T: string, bytes: number): Promise<void> {
  await runInDurableObject(stub(), (inst: Rendezvous) => {
    const r = (inst as unknown as { records: Map<string, Rec> }).records.get(T)!;
    r.dayBytes = bytes;
  });
}

describe("criterion 59: room.open", () => {
  it("two connections of one IP pseudonym on T get no_peer; a connection that does not hold T gets not_subscribed", async () => {
    const ip = freshIp();
    const [A, A2] = [await connect(ip), await connect(ip)] as [Client, Client];
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await A2.request({ t: "subscribe", tokens: [T] });
    expect(await A.request({ t: "room.open", token: T })).toMatchObject({ t: "error", code: "no_peer" });
    expect(await A.request({ t: "room.open", token: freshB16() })).toMatchObject({ t: "error", code: "not_subscribed" });
  });

  it("a first room.open gets room {token, ms: 7200000, bytes: 4000000}; one 1,000 ms later gets the same room with ms 7199000", async () => {
    await setClock(T0);
    const { A, T } = await pair();
    const first = await A.request({ t: "room.open", token: T });
    expect(first).toMatchObject({ t: "room", token: T, ms: 7_200_000, bytes: 4_000_000 });
    expect(Object.keys(first).sort()).toEqual(["bytes", "id", "ms", "t", "token"]);
    await setClock(T0 + 1_000);
    expect(await A.request({ t: "room.open", token: T })).toMatchObject({ t: "room", token: T, ms: 7_199_000, bytes: 4_000_000 });
  });

  it("the other holder gets the same room; reopening resets nothing", async () => {
    await setClock(T0);
    const { A, B, T } = await pair();
    await A.request({ t: "room.open", token: T });
    app(A, T, blobOfSize(1_000));
    await B.waitFor((f) => f.t === "app");
    await setClock(T0 + 5_000);
    expect(await B.request({ t: "room.open", token: T })).toMatchObject({ t: "room", ms: 7_195_000, bytes: 3_999_000 });
  });

  it("an expired room is replaced by a new one with 0 bytes used and a new expiry", async () => {
    await setClock(T0);
    const { A, B, T } = await pair();
    await A.request({ t: "room.open", token: T });
    app(A, T, blobOfSize(1_000));
    await B.waitFor((f) => f.t === "app");
    await setClock(T0 + ROOM_TTL);
    expect(await A.request({ t: "room.open", token: T })).toMatchObject({ t: "room", ms: ROOM_TTL, bytes: 4_000_000 });
  });

  it("a connection with open rooms on 3 tokens gets room_unavailable for a fourth; a room that is already open is still answered; an expired one does not count", async () => {
    await setClock(T0);
    const A = await connect();
    const B = await connect();
    const tokens = [freshB16(), freshB16(), freshB16(), freshB16()];
    for (const t of tokens) {
      await A.request({ t: "subscribe", tokens: [t] });
      await B.request({ t: "subscribe", tokens: [t] });
    }
    for (const t of tokens.slice(0, 3)) expect((await A.request({ t: "room.open", token: t })).t).toBe("room");
    expect(await A.request({ t: "room.open", token: tokens[3]! })).toMatchObject({ t: "error", code: "room_unavailable" });
    expect((await A.request({ t: "room.open", token: tokens[0]! })).t).toBe("room"); // the 5th request of A within 60 s still passes RL_TURN
  });

  it("an expired room does not count toward the 3", async () => {
    await setClock(T0);
    const A = await connect();
    const B = await connect();
    const tokens = [freshB16(), freshB16(), freshB16(), freshB16()];
    for (const t of tokens) {
      await A.request({ t: "subscribe", tokens: [t] });
      await B.request({ t: "subscribe", tokens: [t] });
    }
    for (const t of tokens.slice(0, 3)) await A.request({ t: "room.open", token: t });
    await setClock(T0 + ROOM_TTL - 1);
    expect(await A.request({ t: "room.open", token: tokens[3]! })).toMatchObject({ code: "room_unavailable" }); // still 3 open at expiry - 1 ms
    await setClock(T0 + ROOM_TTL);
    expect((await A.request({ t: "room.open", token: tokens[3]! })).t).toBe("room");
  });

  it("room.open and turn share RL_TURN: within 60 s 3 turn and 2 room.open pass, the next of either kind gets rate_limited with retryAfter 60", async () => {
    for (const next of ["room.open", "turn"] as const) {
      const { A, T } = await pair();
      for (let i = 0; i < 3; i++) expect((await A.request({ t: "turn", token: T })).t, `turn ${i}`).toBe("turn");
      for (let i = 0; i < 2; i++) expect((await A.request({ t: "room.open", token: T })).t, `room ${i}`).toBe("room");
      expect(await A.request({ t: next, token: T })).toMatchObject({ t: "error", code: "rate_limited", retryAfter: 60 });
    }
  });

  it("a limiter that throws gives rate_limited; no peer is checked before the limiter", async () => {
    const { A, T } = await pair();
    await patchEnv({ RELAY_MODE: "both", RL_TURN: { limit: async () => { throw new Error("down"); } } });
    expect(await A.request({ t: "room.open", token: T })).toMatchObject({ code: "rate_limited" });
    const lone = await connect();
    const U = freshB16();
    await lone.request({ t: "subscribe", tokens: [U] });
    expect(await lone.request({ t: "room.open", token: U })).toMatchObject({ code: "no_peer" });
  });

  it("room.open makes no storage call and no outbound request", async () => {
    const { A, T } = await pair();
    const n = await storageCalls(async () => { await A.request({ t: "room.open", token: T }); });
    expect(n).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("the day budget used up gives room_unavailable, also when the token has an open room; the bytes of the reply are the smaller of room and day", async () => {
    await setClock(T0);
    const { A, B, T } = await pair();
    await A.request({ t: "room.open", token: T });
    app(A, T, blobOfSize(10));
    await B.waitFor((f) => f.t === "app");
    await setDayBytes(T, 15_999_000);
    expect(await B.request({ t: "room.open", token: T })).toMatchObject({ t: "room", bytes: 1_000 });
    await setDayBytes(T, 15_999_999);
    expect(await B.request({ t: "room.open", token: T })).toMatchObject({ t: "room", bytes: 1 });
    await setDayBytes(T, 16_000_000);
    expect(await B.request({ t: "room.open", token: T })).toMatchObject({ t: "error", code: "room_unavailable" });
  });
});

describe("criterion 60: app forwarding", () => {
  it("50 app frames with distinct blobs reach B in the order sent and byte-identical; A and a connection on another token receive none", async () => {
    const { A, B, T } = await openedPair();
    const C = await connect();
    const U = freshB16();
    await C.request({ t: "subscribe", tokens: [U] });
    const blobs = Array.from({ length: 50 }, (_, i) => blobOfSize(10 + i, i + 1));
    await tickingClock(1000);
    for (const b of blobs) app(A, T, b);
    await B.waitFor(() => appsOf(B).length === 50);
    expect(appsOf(B).map((f) => f.blob)).toEqual(blobs);
    expect(appsOf(B).every((f) => f.token === T && Object.keys(f).sort().join() === "blob,t,token")).toBe(true);
    await A.sync();
    await C.sync();
    expect(appsOf(A)).toHaveLength(0);
    expect(appsOf(C)).toHaveLength(0);
    expect(A.frames.filter((f) => f.t === "error")).toEqual([]); // the sender gets no reply on success
  });

  it("every other holder gets the frame", async () => {
    const { A, B, T } = await openedPair();
    const C = await connect();
    await C.request({ t: "subscribe", tokens: [T] });
    app(A, T, "AAEC");
    await B.waitFor((f) => f.t === "app");
    await C.waitFor((f) => f.t === "app");
    expect(appsOf(C)[0]!.blob).toBe("AAEC");
  });

  it("an app frame on a token without a room gets no_room (without id), on a token not held not_subscribed, before the claim not_claimed", async () => {
    const { A, T } = await pair();
    A.send({ t: "app", id: 77, token: T, blob: "AA" });
    expect(await A.waitFor((f) => f.t === "error")).toEqual({ t: "error", code: "no_room", token: T }); // spec (review finding P8): the error names the room token, not an id
    const U0 = freshB16();
    A.send({ t: "app", token: U0, blob: "AA" });
    expect(await A.waitFor((f) => f.t === "error" && f.code === "not_subscribed")).toEqual({ t: "error", code: "not_subscribed", token: U0 });
    const { connectUnclaimed } = await import("../support/client");
    const U = await connectUnclaimed();
    U.send({ t: "app", token: T, blob: "AA" });
    expect((await U.waitFor((f) => f.t === "error")).code).toBe("not_claimed");
  });

  it("malformed app frames get bad_request and too_large without id", async () => {
    const { A, T } = await openedPair();
    A.send({ t: "app", token: T, blob: "" });
    await A.waitFor((f) => f.t === "error" && f.code === "bad_request");
    A.send({ t: "app", token: T, blob: blobOfSize(16_385) });
    await A.waitFor((f) => f.t === "error" && f.code === "too_large");
    expect(A.frames.filter((f) => f.t === "error").every((f) => f.id === undefined)).toBe(true);
  });

  it("after B has closed the sender gets no_peer, and a later room reply shows the bytes unchanged", async () => {
    await setClock(T0);
    const { A, B, T } = await openedPair();
    app(A, T, blobOfSize(1_000));
    await B.waitFor((f) => f.t === "app");
    B.close();
    await A.waitFor((f) => f.t === "presence" && f.off.includes(T));
    await setClock(T0 + 1_000);
    app(A, T, blobOfSize(5_000));
    expect((await A.waitFor((f) => f.t === "error")).code).toBe("no_peer");
    const B2 = await connect();
    await B2.request({ t: "subscribe", tokens: [T] });
    expect(await A.request({ t: "room.open", token: T })).toMatchObject({ t: "room", bytes: 3_999_000, ms: ROOM_TTL - 1_000 });
  });

  it("app frames make no storage call and no outbound request", async () => {
    const { A, B, T } = await openedPair();
    await B.sync();
    const n = await storageCalls(async () => {
      app(A, T, "AAEC");
      await B.waitFor((f) => f.t === "app");
    });
    expect(n).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("no byte count of a room, token or blob is written to storage: its tables hold only mailboxes, counters and the credential window", async () => {
    const { A, B, T } = await openedPair();
    app(A, T, blobOfSize(2_000));
    await B.waitFor((f) => f.t === "app");
    const dump = await runInDurableObject(stub(), (_i: Rendezvous, state) => {
      const names = [...state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'")].map((r) => r.name as string).filter((n) => !n.startsWith("_cf_") && !n.startsWith("sqlite_"));
      const rows = names.flatMap((n) => [...state.storage.sql.exec(`SELECT * FROM ${n}`)].map((r) => JSON.stringify(r)));
      return { names: names.sort(), rows: rows.join("\n") };
    });
    // owner_keys: the random keys of the mailbox owner tags (owner decision 2026-12-19); they hold no byte count, token or blob either
    expect(dump.names).toEqual(["counters", "mailbox", "owner_keys", "turn_window"]);
    expect(dump.rows).not.toContain(T);
  });
});

describe("criterion 61: the room expires after 7,200,000 ms", () => {
  it("an app frame at t0 + 7,199,999 ms is forwarded; at t0 + 7,200,000 ms the sender is dropped with 4005 and the receiver gets nothing", async () => {
    await setClock(T0);
    const { A, B, T } = await openedPair();
    await setClock(T0 + ROOM_TTL - 1);
    app(A, T, "AAEC");
    await B.waitFor((f) => f.t === "app");
    await setClock(T0 + ROOM_TTL);
    app(A, T, "BBEC");
    const closed = await A.waitClosed();
    expect(closed.code).toBe(4005);
    expect(new TextEncoder().encode(closed.reason).length).toBeLessThanOrEqual(123);
    await settle();
    expect(appsOf(B)).toHaveLength(1);
    expect(A.frames.filter((f) => f.t === "error")).toEqual([]);
  });

  it("the room, not the connection, expires: the other holder is not closed and the sender's tokens are released", async () => {
    await setClock(T0);
    const { A, B, T } = await openedPair();
    await setClock(T0 + ROOM_TTL);
    app(A, T, "AAEC");
    await A.waitClosed();
    await B.waitFor((f) => f.t === "presence" && f.off.includes(T));
    expect(B.closed).toBeNull();
  });

  it("the attachment forgets a room at its expiry: present at t0 + 7,199,999 ms, gone at t0 + 7,200,000 ms", async () => {
    await setClock(T0);
    const { A, T } = await openedPair();
    const rooms = () => runInDurableObject(stub(), (_i: Rendezvous, state) => ((socketOf(state, A).deserializeAttachment() as { rm?: unknown[] }).rm ?? []).length);
    expect(await rooms()).toBe(1);
    await setClock(T0 + ROOM_TTL - 1);
    await A.request({ t: "unsubscribe", tokens: [freshB16()] }); // a frame saves the attachment
    expect(await rooms()).toBe(1);
    await setClock(T0 + ROOM_TTL);
    await A.request({ t: "unsubscribe", tokens: [freshB16()] });
    expect(await rooms()).toBe(0);
    expect(T).toBeDefined();
  });

  it("the room keeps its expiry across midnight", async () => {
    const t = Date.UTC(2027, 0, 15, 23, 0, 0); // 23:00 UTC; the room ends at 01:00 on the next day
    await setClock(t);
    const { A, B, T } = await openedPair();
    await setClock(Date.UTC(2027, 0, 16, 0, 30, 0));
    app(A, T, "AAEC");
    await B.waitFor((f) => f.t === "app");
    await setClock(Date.UTC(2027, 0, 16, 1, 0, 0));
    app(A, T, "AAEC");
    expect((await A.waitClosed()).code).toBe(4005);
  });
});

describe("criterion 62: byte budgets", () => {
  const sizes = (total: number, each: number) => {
    const out: number[] = [];
    for (let left = total; left > 0; left -= each) out.push(Math.min(each, left));
    return out;
  };

  it("blobs of 4,000,000 decoded bytes in one room are forwarded; the next blob of 1 byte drops the sender with 4005 and is not forwarded", async () => {
    const { A, B, T } = await openedPair();
    await tickingClock(1_000);
    const list = sizes(4_000_000, 16_000);
    expect(list).toHaveLength(250);
    for (const n of list) app(A, T, blobOfSize(n));
    await B.waitFor(() => appsOf(B).length === 250, 20_000);
    expect(A.closed).toBeNull();
    app(A, T, blobOfSize(1));
    expect((await A.waitClosed()).code).toBe(4005);
    await settle();
    expect(appsOf(B)).toHaveLength(250);
  }, 40_000);

  it("a blob that would exceed the room is refused at once even when smaller blobs would still fit: 3,999,999 + 2 drops, 3,999,999 + 1 passes", async () => {
    for (const [second, dropped] of [[1, false], [2, true]] as const) {
      await setClock(null); // the connections of this round are accepted on the real clock
      const { A, B, T } = await openedPair();
      await tickingClock(1_000);
      for (const n of sizes(3_999_999, 16_000)) app(A, T, blobOfSize(n));
      await B.waitFor(() => appsOf(B).length === 250, 20_000);
      app(A, T, blobOfSize(second));
      if (dropped) expect((await A.waitClosed()).code).toBe(4005);
      else await B.waitFor(() => appsOf(B).length === 251);
      expect(appsOf(B)).toHaveLength(dropped ? 250 : 251);
      closeAll();
      await settle();
    }
  }, 60_000);

  it("the day budget of a token: a blob that brings the day to exactly 16,000,000 passes, the next of 1 byte drops with 4005; a room.open then gets room_unavailable; after 00:00 UTC it gets a room", async () => {
    await setClock(T0);
    const { A, B, T } = await openedPair();
    const C = await connect();
    await C.request({ t: "subscribe", tokens: [T] });
    await setDayBytes(T, 15_999_996);
    await setClock(T0 + 10_000);
    app(A, T, blobOfSize(4));
    await B.waitFor((f) => f.t === "app");
    await setClock(T0 + 11_000);
    app(A, T, blobOfSize(1));
    expect((await A.waitClosed()).code).toBe(4005);
    await settle();
    expect(appsOf(B)).toHaveLength(1);
    expect(await B.request({ t: "room.open", token: T })).toMatchObject({ t: "error", code: "room_unavailable" });
    await setClock(Date.UTC(2027, 0, 16, 0, 0, 0) - 1);
    expect(await B.request({ t: "room.open", token: T })).toMatchObject({ code: "room_unavailable" });
    await setClock(Date.UTC(2027, 0, 16, 0, 0, 0));
    expect(await B.request({ t: "room.open", token: T })).toMatchObject({ t: "room", token: T, bytes: 4_000_000 });
  });

  it("the first app frame of a new day starts the day count at 0", async () => {
    const day1 = Date.UTC(2027, 0, 15, 23, 59, 0);
    await setClock(day1);
    const { A, B, T } = await openedPair();
    app(A, T, blobOfSize(1_000));
    await B.waitFor((f) => f.t === "app");
    await setClock(Date.UTC(2027, 0, 16, 0, 0, 0));
    app(A, T, blobOfSize(10));
    await B.waitFor(() => appsOf(B).length === 2);
    expect(await B.request({ t: "room.open", token: T })).toMatchObject({ t: "room", bytes: 3_998_990 }); // the room count went on, the day started again
    const r = await record(T);
    expect(r?.dayBytes).toBe(10);
  });

  it("app frames do not count against the traffic limit of the connection (criterion 55, last sentence)", async () => {
    const { A, B, T } = await openedPair();
    await tickingClock(1_000);
    for (const n of sizes(4_000_000, 16_000)) app(A, T, blobOfSize(n));
    await B.waitFor(() => appsOf(B).length === 250, 20_000);
    // 1,000,000 bytes of other frames are still allowed on the same connection in the same window
    for (let i = 0; i < 50; i++) {
      const before = A.frames.length;
      A.ws.send(`{"t":"ping"${" ".repeat(20_000 - 12)}}`);
      await A.waitAfter(before, (f) => f.t === "pong");
    }
    expect(A.closed).toBeNull();
  }, 40_000);

  it("a day record is kept at most 10,000 tokens; beyond that the record of a token without a holder and the oldest use is forgotten", async () => {
    await runInDurableObject(stub(), () => {});
    await evictDurableObject(stub()); // a new object: the records of the other tests are gone
    await setClock(T0);
    const { A, B, T } = await openedPair();
    app(A, T, blobOfSize(100));
    await B.waitFor((f) => f.t === "app");
    B.close();
    A.close();
    await settle(200);
    const left = await runInDurableObject(stub(), (inst: Rendezvous) => {
      const recs = (inst as unknown as { records: Map<string, Rec> }).records;
      for (let i = 0; recs.size < 10_000; i++) recs.set(`filler-${i}`, { expiry: null, roomBytes: 0, day: Math.floor(T0 / 86_400_000), dayBytes: 1, lastUse: T0 + 1 + i });
      return recs.size;
    });
    expect(left).toBe(10_000);
    const C = await connect();
    const D = await connect();
    const U = freshB16();
    await C.request({ t: "subscribe", tokens: [U] });
    await D.request({ t: "subscribe", tokens: [U] });
    await setClock(T0 + 50_000);
    expect((await C.request({ t: "room.open", token: U })).t).toBe("room");
    expect(await record(T)).toBeUndefined(); // the oldest last use among the tokens without a holder
    expect(await record("filler-0")).toBeDefined();
    const size = await runInDurableObject(stub(), (inst: Rendezvous) => (inst as unknown as { records: Map<string, Rec> }).records.size);
    expect(size).toBe(10_000);
  });
});

describe("the table of day records (10,000 at most)", () => {
  it("a record of a token that still has a holder is never the one that goes, even when its last use is the oldest", async () => {
    await runInDurableObject(stub(), () => {});
    await evictDurableObject(stub());
    await setClock(T0);
    const { A, B, T } = await openedPair(); // T keeps two holders; its last use is T0
    app(A, T, blobOfSize(100));
    await B.waitFor((f) => f.t === "app");
    await runInDurableObject(stub(), (inst: Rendezvous) => {
      const recs = (inst as unknown as { records: Map<string, Rec> }).records;
      for (let i = 0; recs.size < 10_000; i++) recs.set(`filler-${i}`, { expiry: null, roomBytes: 0, day: Math.floor(T0 / 86_400_000), dayBytes: 1, lastUse: T0 + 1 + i });
    });
    const C = await connect();
    const D = await connect();
    const U = freshB16();
    await C.request({ t: "subscribe", tokens: [U] });
    await D.request({ t: "subscribe", tokens: [U] });
    await setClock(T0 + 50_000);
    expect((await C.request({ t: "room.open", token: U })).t).toBe("room");
    expect(await record(T)).toBeDefined(); // it has holders
    expect(await record("filler-0")).toBeUndefined(); // the oldest record of a token without a holder
    closeAll();
    await settle(100);
    await evictDurableObject(stub()); // a new object: no filler record is left for the next test
  });

  it("when every record has a holder and a live room the table does not grow: room_unavailable", async () => {
    await runInDurableObject(stub(), () => {});
    await evictDurableObject(stub());
    await setClock(T0);
    const { A, T } = await openedPair();
    await runInDurableObject(stub(), (inst: Rendezvous, state) => {
      const recs = (inst as unknown as { records: Map<string, Rec> }).records;
      const holders = (inst as unknown as { holders: Map<string, Set<WebSocket>> }).holders;
      const ws = socketOf(state, A);
      for (let i = 0; recs.size < 10_000; i++) {
        recs.set(`held-${i}`, { expiry: T0 + 7_200_000, roomBytes: 0, day: Math.floor(T0 / 86_400_000), dayBytes: 1, lastUse: T0 + i });
        holders.set(`held-${i}`, new Set([ws]));
      }
    });
    const C = await connect();
    const D = await connect();
    const U = freshB16();
    await C.request({ t: "subscribe", tokens: [U] });
    await D.request({ t: "subscribe", tokens: [U] });
    expect(await C.request({ t: "room.open", token: U })).toMatchObject({ t: "error", code: "room_unavailable" });
    expect(T).toBeDefined();
    closeAll();
    await settle(100);
    await evictDurableObject(stub()); // a new object: no filler record and no invented holder is left for the next test
  });
});

describe("criterion 63: accounting across hibernation", () => {
  it("after 3,999,000 bytes in a room and an eviction a blob of 1,000 bytes is forwarded, the next of 1 byte drops the sender, and the expiry is the one from before", async () => {
    await setClock(T0);
    const { A, B, T } = await openedPair();
    await tickingClock(1_000, T0);
    const sizes = [...Array.from({ length: 249 }, () => 16_000), 15_000]; // 3,984,000 + 15,000
    for (const n of sizes) app(A, T, blobOfSize(n));
    await B.waitFor(() => appsOf(B).length === 250, 20_000);
    await setClock(T0 + 100_000);
    const before = await A.request({ t: "room.open", token: T });
    expect(before).toMatchObject({ t: "room", bytes: 1_000, ms: ROOM_TTL - 100_000 });
    await evictDurableObject(stub());
    await setClock(T0 + 100_000);
    expect(await A.request({ t: "room.open", token: T })).toMatchObject({ t: "room", bytes: 1_000, ms: ROOM_TTL - 100_000 });
    await setClock(T0 + 101_000);
    app(A, T, blobOfSize(1_000));
    await B.waitFor(() => appsOf(B).length === 251);
    await setClock(T0 + 102_000);
    app(A, T, blobOfSize(1));
    expect((await A.waitClosed()).code).toBe(4005);
    expect(appsOf(B)).toHaveLength(251);
  }, 60_000);

  it("the room expiry survives an eviction: the app frame at t0 + 7,200,000 ms still drops the sender", async () => {
    await setClock(T0);
    const { A, T } = await openedPair();
    await evictDurableObject(stub());
    await setClock(T0 + ROOM_TTL - 1);
    app(A, T, "AAEC");
    await A.sync();
    await setClock(T0 + ROOM_TTL);
    app(A, T, "AAEC");
    expect((await A.waitClosed()).code).toBe(4005);
  });

  it("the day count survives an eviction too", async () => {
    await setClock(T0);
    const { A, B, T } = await openedPair();
    app(A, T, blobOfSize(7_000));
    await B.waitFor((f) => f.t === "app");
    await evictDurableObject(stub());
    await setClock(T0 + 1_000);
    expect(await A.request({ t: "room.open", token: T })).toMatchObject({ bytes: 3_993_000 });
    expect((await record(T))?.dayBytes).toBe(7_000);
  });

  it("when both holders close and reconnect without an eviction, room.open gets the same room", async () => {
    await setClock(T0);
    const { A, B, T } = await openedPair();
    app(A, T, blobOfSize(1_000));
    await B.waitFor((f) => f.t === "app");
    const keep = await connect(); // keeps the object busy
    A.close();
    B.close();
    await settle(200);
    await setClock(T0 + 2_000);
    const A2 = await connect();
    const B2 = await connect();
    await A2.request({ t: "subscribe", tokens: [T] });
    await B2.request({ t: "subscribe", tokens: [T] });
    expect(await A2.request({ t: "room.open", token: T })).toMatchObject({ t: "room", ms: ROOM_TTL - 2_000, bytes: 3_999_000 });
    expect(keep.closed).toBeNull();
  });

  it("a record whose holders have all ended and which the DO then lost starts again at 0 bytes at the next room.open", async () => {
    await setClock(T0);
    const { A, B, T } = await openedPair();
    app(A, T, blobOfSize(1_000));
    await B.waitFor((f) => f.t === "app");
    A.close();
    B.close();
    await settle(200);
    await evictDurableObject(stub());
    await setClock(T0 + 3_000);
    const A2 = await connect();
    const B2 = await connect();
    await A2.request({ t: "subscribe", tokens: [T] });
    await B2.request({ t: "subscribe", tokens: [T] });
    expect(await A2.request({ t: "room.open", token: T })).toMatchObject({ t: "room", ms: ROOM_TTL, bytes: 4_000_000 });
  });

  // each side names [expiry offset, bytes of the room, bytes of the day, days before today that the day count belongs to]
  const merges = [
    [[5_000_000, 100, 100, 0], [4_000_000, 500, 900, 0], 900],
    [[4_000_000, 500, 900, 0], [5_000_000, 100, 100, 0], 900],
    [[4_000_000, 500, 900, 1], [5_000_000, 100, 100, 0], 100], // the day count of yesterday does not count today, whatever the order
    [[5_000_000, 100, 100, 0], [4_000_000, 500, 900, 1], 100],
  ] as const;
  for (const [aSide, bSide, wantDay] of merges) {
    it(`after a wake-up the DO takes the earliest expiry and the largest byte counts that any holder names (A names ${aSide.join("/")}, B names ${bSide.join("/")})`, async () => {
      await setClock(T0);
      const { A, B, T } = await openedPair();
      await runInDurableObject(stub(), (_i: Rendezvous, state) => {
        const set = (c: Client, [e, b, y, back]: readonly number[]) => {
          const ws = socketOf(state, c);
          const a = ws.deserializeAttachment() as Record<string, unknown>;
          ws.serializeAttachment({ ...a, rm: [{ t: T, e: T0 + e!, b, y, n: Math.floor(T0 / 86_400_000) - back! }] });
        };
        set(A, aSide);
        set(B, bSide);
      });
      await evictDurableObject(stub());
      await setClock(T0 + 1_000);
      expect(await A.request({ t: "room.open", token: T })).toMatchObject({ t: "room", ms: 4_000_000 - 1_000, bytes: 4_000_000 - 500 });
      expect((await record(T))?.dayBytes).toBe(wantDay);
    });
  }

  it("a holder that joins later carries the room record in its own attachment", async () => {
    await setClock(T0);
    const { A, B, T } = await openedPair();
    app(A, T, blobOfSize(1_000));
    await B.waitFor((f) => f.t === "app");
    const C = await connect();
    await C.request({ t: "subscribe", tokens: [T] });
    A.close();
    B.close();
    await settle(200);
    await evictDurableObject(stub());
    await setClock(T0 + 1_000);
    const D = await connect();
    await D.request({ t: "subscribe", tokens: [T] });
    expect(await C.request({ t: "room.open", token: T })).toMatchObject({ t: "room", bytes: 3_999_000, ms: ROOM_TTL - 1_000 });
  });
});

describe("criterion 64: recording fails closed", () => {
  for (const who of ["the sender", "the receiver"] as const) {
    it(`when serializeAttachment throws on ${who} while the DO records an app frame, the sender is dropped with 4005, the receiver gets nothing, and no exception leaves the handler`, async () => {
      const { A, B, T } = await openedPair();
      await B.sync();
      const result = await runInDurableObject(stub(), async (inst: Rendezvous, state) => {
        const target = socketOf(state, who === "the sender" ? A : B);
        const sender = socketOf(state, A);
        const sent: string[] = [];
        (socketOf(state, B) as unknown as { send: (s: string) => void }).send = (s) => { sent.push(s); };
        (target as unknown as { serializeAttachment: () => void }).serializeAttachment = () => { throw new Error("attachment down"); };
        let threw = false;
        try {
          await inst.webSocketMessage(sender, JSON.stringify({ t: "app", token: T, blob: "AAEC" }));
        } catch {
          threw = true;
        }
        return { threw, sent };
      });
      expect(result.threw).toBe(false);
      expect(result.sent.filter((s) => JSON.parse(s).t === "app")).toEqual([]); // the receiver may be told that the sender left (presence), never the blob
      expect((await A.waitClosed()).code).toBe(4005);
    });
  }

  it("a room.open that cannot be saved over an expired room leaves that room as it was: an app frame still meets the expired room", async () => {
    await setClock(T0);
    const { A, B, T } = await openedPair();
    app(A, T, blobOfSize(1_000));
    await B.waitFor((f) => f.t === "app");
    await setClock(T0 + ROOM_TTL);
    await runInDurableObject(stub(), (_i: Rendezvous, state) => {
      (socketOf(state, B) as unknown as { serializeAttachment: () => void }).serializeAttachment = () => { throw new Error("attachment down"); };
    });
    expect(await A.request({ t: "room.open", token: T })).toMatchObject({ t: "error", code: "room_unavailable" });
    expect(await record(T)).toMatchObject({ expiry: T0 + ROOM_TTL, roomBytes: 1_000 }); // the expired room, not a new one
    app(A, T, blobOfSize(10));
    expect((await A.waitClosed()).code).toBe(4005);
  });

  it("a room.open whose record cannot be saved gets room_unavailable and opens no room", async () => {
    await setClock(T0);
    const { A, B, T } = await pair();
    await runInDurableObject(stub(), (_i: Rendezvous, state) => {
      (socketOf(state, B) as unknown as { serializeAttachment: () => void }).serializeAttachment = () => { throw new Error("attachment down"); };
    });
    expect(await A.request({ t: "room.open", token: T })).toMatchObject({ t: "error", code: "room_unavailable" });
    expect((await record(T))?.expiry ?? null).toBeNull();
  });
});
