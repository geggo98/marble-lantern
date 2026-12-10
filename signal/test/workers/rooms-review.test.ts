// Review findings of 2026-12-10 on the WebSocket relay (spec "Relay mode and the WebSocket relay": Open a room, Day budget, Accounting across hibernation).
// Expected values come from the spec text and from the numbers in the finding, never from the output of the code under test.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import { blobOfSize, closeAll, connect, freshB16, patchEnv, setClock, stub, type Client } from "../support/client";

const T0 = 1_800_000_000_000; // 2027-01-15T08:00:00Z
const ROOM_TTL = 7_200_000;
const ICE = [{ urls: ["stun:stun.cloudflare.com:3478"] }, { urls: ["turn:localhost:3478?transport=udp"], username: "user-1", credential: "cred-1" }];

beforeEach(async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation((async () => new Response(JSON.stringify({ iceServers: ICE }), { status: 201 })) as typeof fetch);
  await patchEnv({ RELAY_MODE: "both" });
  await runInDurableObject(stub(), (_i: Rendezvous, state) => { state.storage.sql.exec("DELETE FROM turn_window"); });
});
afterEach(async () => {
  closeAll();
  await settle(50);
  await runInDurableObject(stub(), () => {}); // wakes the object if an eviction left it asleep
  await evictDurableObject(stub()); // a new object: no filler record is left for the next test
  vi.restoreAllMocks();
  await setClock(null);
  await patchEnv({});
  await runInDurableObject(stub(), (_i: Rendezvous, state) => { state.storage.sql.exec("DELETE FROM turn_window"); });
});

const settle = (ms = 100) => new Promise((r) => setTimeout(r, ms));
type Rec = { expiry: number | null; roomBytes: number; day: number; dayBytes: number; lastUse: number };
async function pair(): Promise<{ A: Client; B: Client; T: string }> {
  const [A, B] = [await connect(), await connect()] as [Client, Client];
  const T = freshB16();
  await A.request({ t: "subscribe", tokens: [T] });
  await B.request({ t: "subscribe", tokens: [T] });
  return { A, B, T };
}
describe("finding P1: the day count of a held token survives the end of its room and an eviction", () => {
  it("15,999,000 bytes of the day, room expired, both holders save their attachment, the object is evicted: room.open names 1,000 bytes, not a fresh budget", async () => {
    await setClock(T0);
    const { A, B, T } = await pair();
    expect((await A.request({ t: "room.open", token: T })).t).toBe("room");
    await runInDurableObject(stub(), (inst: Rendezvous) => {
      (inst as unknown as { records: Map<string, Rec> }).records.get(T)!.dayBytes = 15_999_000;
    });
    await setClock(T0 + ROOM_TTL + 1_000); // the room is over, the UTC day is not (08:00 + 2 h)
    await A.request({ t: "unsubscribe", tokens: [freshB16()] }); // a billed frame saves the attachment
    await B.request({ t: "unsubscribe", tokens: [freshB16()] });
    await evictDurableObject(stub());
    await setClock(T0 + ROOM_TTL + 1_000);
    // Spec: 16,000,000 bytes per token per UTC day, so 1,000 are left. (The count was set by the seam above.)
    const r = await A.request({ t: "room.open", token: T });
    expect(r).toMatchObject({ t: "room", token: T, bytes: 1_000 });
  });
});

describe("finding P2: records of held tokens cannot lock the table", () => {
  it("a full table of expired records that still have a holder gives way to an honest new room", async () => {
    await runInDurableObject(stub(), () => {});
    await evictDurableObject(stub());
    await setClock(T0);
    const { A } = await pair();
    await runInDurableObject(stub(), (inst: Rendezvous, state) => {
      const recs = (inst as unknown as { records: Map<string, Rec> }).records;
      const holders = (inst as unknown as { holders: Map<string, Set<WebSocket>> }).holders;
      const ws = state.getWebSockets()[0]!;
      for (let i = 0; recs.size < 10_000; i++) {
        recs.set(`held-${i}`, { expiry: T0 - 1, roomBytes: 0, day: Math.floor(T0 / 86_400_000), dayBytes: 1, lastUse: T0 - 10_000 + i });
        holders.set(`held-${i}`, new Set([ws]));
      }
    });
    const C = await connect();
    const D = await connect();
    const U = freshB16();
    await C.request({ t: "subscribe", tokens: [U] });
    await D.request({ t: "subscribe", tokens: [U] });
    const got = await C.request({ t: "room.open", token: U });
    expect(got).toMatchObject({ t: "room" });
    expect(A).toBeDefined();
    closeAll();
    await settle(100);
    await evictDurableObject(stub());
  });

  it("an attacker who unsubscribes between opens is still held to 3 open rooms per IP pseudonym", async () => {
    await setClock(T0);
    const X = await connect();
    const codes: string[] = [];
    for (let i = 0; i < 4; i++) {
      const Y = await connect();
      const U = freshB16();
      await X.request({ t: "subscribe", tokens: [U] });
      await Y.request({ t: "subscribe", tokens: [U] });
      const r = await X.request({ t: "room.open", token: U });
      codes.push(r.t === "room" ? "room" : (r as { code: string }).code);
      await X.request({ t: "unsubscribe", tokens: [U] });
    }
    expect(codes).toEqual(["room", "room", "room", "room_unavailable"]);
  });
});

describe("finding P3: the cap of 3 rooms counts the rooms that the pseudonym opened, not the rooms of its peers", () => {
  it("three contacts open rooms with A; A can still open a room on a fourth token", async () => {
    await setClock(T0);
    const A = await connect();
    const toks = [freshB16(), freshB16(), freshB16(), freshB16()];
    await A.request({ t: "subscribe", tokens: toks });
    for (let i = 0; i < 3; i++) {
      const B = await connect();
      await B.request({ t: "subscribe", tokens: [toks[i]!] });
      expect((await B.request({ t: "room.open", token: toks[i]! })).t).toBe("room");
    }
    const D = await connect();
    await D.request({ t: "subscribe", tokens: [toks[3]!] });
    expect((await A.request({ t: "room.open", token: toks[3]! })).t).toBe("room");
  });
});

describe("finding P4: a room with little time left is renewed by the next room.open", () => {
  it("at 29 minutes left a new room of 7,200,000 ms and a fresh room count; at 31 minutes left the room stays", async () => {
    await setClock(T0);
    const { A, B, T } = await pair();
    expect((await A.request({ t: "room.open", token: T })).t).toBe("room");
    A.send({ t: "app", token: T, blob: blobOfSize(500) });
    await B.waitFor((f) => f.t === "app");
    await setClock(T0 + ROOM_TTL - 31 * 60_000);
    expect(await B.request({ t: "room.open", token: T })).toMatchObject({ t: "room", ms: 31 * 60_000, bytes: 4_000_000 - 500 });
    await setClock(T0 + ROOM_TTL - 29 * 60_000);
    expect(await B.request({ t: "room.open", token: T })).toMatchObject({ t: "room", ms: ROOM_TTL, bytes: 4_000_000 });
  });
});
