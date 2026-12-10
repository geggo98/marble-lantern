// Owner's decision D12 of 2026-12-09 (spec "Relay mode and the WebSocket relay", "HTTP responses before the upgrade" row 4; criteria 1, 51, 58).
// Expected values come from the spec text, never from the output of the code under test.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../../src/index";
import { closeAll, connect, connectUnclaimed, freshB16, freshIp, ORIGIN, patchEnv, setClock, upgrade, wrap, type Client } from "../support/client";

const ICE = [{ urls: ["stun:stun.cloudflare.com:3478"] }, { urls: ["turn:localhost:3478?transport=udp"], username: "user-1", credential: "cred-1" }];
let fetchSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ iceServers: ICE }), { status: 201 }));
});
afterEach(async () => {
  closeAll();
  vi.restoreAllMocks();
  await setClock(null);
  await patchEnv({});
});

const direct = (mode: unknown) => {
  const e = { ...env, RELAY_MODE: mode } as unknown as typeof env;
  return worker.fetch(new Request("http://localhost/v2/ws", { headers: { Upgrade: "websocket", Origin: ORIGIN, "CF-Connecting-IP": freshIp() } }), e);
};

describe("criterion 1 and 51: `hello` announces the relay mode", () => {
  for (const mode of ["turn", "ws", "both"]) {
    it(`RELAY_MODE ${mode}: hello carries relay ${mode}`, async () => {
      await patchEnv({ RELAY_MODE: mode });
      const c = await connectUnclaimed();
      const hello = await c.waitFor((f) => f.t === "hello");
      expect(hello.relay).toBe(mode);
      expect(c.frames[0]).toBe(hello); // the first frame
    });
  }
});

describe("criterion 51 and row 4 of the HTTP table: an invalid RELAY_MODE refuses every upgrade with 500", () => {
  for (const [label, value] of [["missing", undefined], ["empty", ""], ["upper case", "TURN"], ["trailing space", "ws "], ["leading space", " both"], ["unknown word", "relay"], ["a list", "turn,ws"]] as const) {
    it(`${label}: 500 with an empty body`, async () => {
      const res = await direct(value);
      expect(res.status).toBe(500);
      expect(await res.text()).toBe("");
    });
  }
  it("the three valid values give 101", async () => {
    for (const mode of ["turn", "ws", "both"]) {
      const res = await direct(mode);
      expect(res.status, mode).toBe(101);
      wrap(res.webSocket!).close();
    }
  });
  it("row 3 comes first: a foreign Origin gets 403 although RELAY_MODE is invalid", async () => {
    const e = { ...env, RELAY_MODE: "bad" } as unknown as typeof env;
    const res = await worker.fetch(new Request("http://localhost/v2/ws", { headers: { Upgrade: "websocket", Origin: "http://localhost:9999", "CF-Connecting-IP": freshIp() } }), e);
    expect(res.status).toBe(403);
  });
  it("row 4 comes before row 5: no rate limiter is asked when RELAY_MODE is invalid", async () => {
    const limit = vi.fn(async () => ({ success: true }));
    const e = { ...env, RELAY_MODE: "bad", RL_CONNECT: { limit } } as unknown as typeof env;
    const res = await worker.fetch(new Request("http://localhost/v2/ws", { headers: { Upgrade: "websocket", Origin: ORIGIN, "CF-Connecting-IP": freshIp() } }), e);
    expect(res.status).toBe(500);
    expect(limit).not.toHaveBeenCalled();
  });
  it("the Durable Object refuses too when it is reached with an invalid mode (defence in depth; the stub is not public)", async () => {
    await patchEnv({ RELAY_MODE: "nope" });
    const res = await worker.fetch(new Request("http://localhost/v2/ws", { headers: { Upgrade: "websocket", Origin: ORIGIN, "CF-Connecting-IP": freshIp() } }), { ...env, RELAY_MODE: "both" } as unknown as typeof env);
    expect(res.status).toBe(500);
  });
});

async function pair(): Promise<{ A: Client; B: Client; T: string }> {
  const [A, B] = [await connect(), await connect()] as [Client, Client];
  const T = freshB16();
  await A.request({ t: "subscribe", tokens: [T] });
  await B.request({ t: "subscribe", tokens: [T] });
  return { A, B, T };
}

describe("criterion 58: the relay mode gates `turn`, `room.open` and `app`", () => {
  it("mode turn: room.open gets room_unavailable, also for a token not held (first check), and app gets no_room", async () => {
    await patchEnv({ RELAY_MODE: "turn" });
    const { A, B, T } = await pair();
    expect(await A.request({ t: "room.open", token: T })).toMatchObject({ t: "error", code: "room_unavailable" });
    expect(await A.request({ t: "room.open", token: freshB16() })).toMatchObject({ code: "room_unavailable" });
    A.send({ t: "app", token: T, blob: "AA" });
    const err = await A.waitFor((f) => f.t === "error" && f.code === "no_room");
    expect(err).toEqual({ t: "error", code: "no_room", token: T }); // an app frame has no id; the error names its token
    await B.sync();
    expect(B.frames.some((f) => f.t === "app")).toBe(false);
  });
  it("mode turn: turn is issued (as before)", async () => {
    await patchEnv({ RELAY_MODE: "turn" });
    const { A, T } = await pair();
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ t: "turn", ttl: 600 });
  });
  it("mode ws: turn gets turn_unavailable at the first check, also for a token not held and a token without a peer, and the provider is never called", async () => {
    await patchEnv({ RELAY_MODE: "ws" });
    const { A, T } = await pair();
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ t: "error", code: "turn_unavailable" });
    expect(await A.request({ t: "turn", token: freshB16() })).toMatchObject({ code: "turn_unavailable" });
    const lone = await connect();
    const U = freshB16();
    await lone.request({ t: "subscribe", tokens: [U] });
    expect(await lone.request({ t: "turn", token: U })).toMatchObject({ code: "turn_unavailable" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("mode ws: room.open gets a room", async () => {
    await patchEnv({ RELAY_MODE: "ws" });
    const { A, T } = await pair();
    expect(await A.request({ t: "room.open", token: T })).toMatchObject({ t: "room", token: T });
  });
  it("mode both: turn is issued and room.open gets a room", async () => {
    await patchEnv({ RELAY_MODE: "both" });
    const { A, B, T } = await pair();
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ t: "turn" });
    expect(await B.request({ t: "room.open", token: T })).toMatchObject({ t: "room", token: T });
  });
});

describe("the Worker passes the upgrade of a valid mode through; the unclaimed upgrade is plain", () => {
  it("a direct upgrade answers 101 with the mode of the environment", async () => {
    const res = await upgrade();
    expect(res.status).toBe(101);
    wrap(res.webSocket!).close();
  });
});
