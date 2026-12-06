import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env, Rendezvous } from "../../src/rendezvous";
import { closeAll, connect, freshB32, setClock, stub, type Client } from "../support/client";

const API_TOKEN = "test-api-token-123"; // value of TURN_KEY_API_TOKEN in vitest.config.ts
const KEY_ID = "test-key-id";
const ICE = [{ urls: ["stun:stun.cloudflare.com:3478"] }, { urls: ["turn:localhost:3478?transport=udp"], username: "user-1", credential: "cred-1" }];
const ok = () => new Response(JSON.stringify({ iceServers: ICE }), { status: 201 });

let fetchSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => ok());
});
afterEach(async () => {
  closeAll();
  vi.restoreAllMocks();
  await setClock(null);
  await patchEnv({});
});

/** Replaces bindings of the live Durable Object instance; `{}` restores the originals. */
const saved = new Map<string, unknown>();
async function patchEnv(patch: Partial<Record<keyof Env, unknown>>): Promise<void> {
  await runInDurableObject(stub(), (inst: Rendezvous) => {
    const e = (inst as unknown as { env: Record<string, unknown> }).env;
    for (const [k, v] of saved) e[k] = v;
    saved.clear();
    for (const [k, v] of Object.entries(patch)) {
      saved.set(k, e[k]);
      e[k] = v;
    }
  });
}

async function pair(): Promise<{ A: Client; B: Client; T: string }> {
  const [A, B] = [await connect(), await connect()] as [Client, Client];
  const T = freshB32();
  await A.request({ t: "subscribe", tokens: [T] });
  await B.request({ t: "subscribe", tokens: [T] });
  return { A, B, T };
}

describe("criterion 12: no peer, no provider call (plan)", () => {
  it("a lone holder gets no_peer and nothing is requested", async () => {
    const A = await connect();
    const T = freshB32();
    await A.request({ t: "subscribe", tokens: [T] });
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ t: "error", code: "no_peer" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("a token not held gives not_subscribed and nothing is requested", async () => {
    const { A } = await pair();
    expect(await A.request({ t: "turn", token: freshB32() })).toMatchObject({ code: "not_subscribed" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("after the peer left, the request gives no_peer again", async () => {
    const { A, B, T } = await pair();
    B.close();
    await A.waitFor((f) => f.t === "presence" && f.off.includes(T));
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ code: "no_peer" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("criterion 13: credentials with a present peer (plan; ADR 0005)", () => {
  it("calls the provider once with lifetime 600 and the API token, and returns its ICE servers with ttl 600", async () => {
    const { A, B, T } = await pair();
    const r = await A.request({ t: "turn", token: T });
    expect(r).toMatchObject({ t: "turn", iceServers: ICE, ttl: 600 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://rtc.live.cloudflare.com/v1/turn/keys/${KEY_ID}/credentials/generate-ice-servers`);
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${API_TOKEN}`);
    expect(JSON.parse(init.body as string)).toEqual({ ttl: 600 });
    await B.sync();
    for (const c of [A, B]) {
      const wire = JSON.stringify(c.frames);
      expect(wire).not.toContain(API_TOKEN);
      expect(wire).not.toContain(KEY_ID);
    }
  });
});

describe("criterion 14: provider failure (spec)", () => {
  it("HTTP 500 with a body gives turn_unavailable and nothing of the body", async () => {
    fetchSpy.mockImplementation(async () => new Response(`UPSTREAM-BODY ${API_TOKEN}`, { status: 500 }));
    const { A, T } = await pair();
    const r = await A.request({ t: "turn", token: T });
    expect(r).toMatchObject({ t: "error", code: "turn_unavailable" });
    expect(JSON.stringify(A.frames)).not.toContain("UPSTREAM-BODY");
    expect(JSON.stringify(A.frames)).not.toContain(API_TOKEN);
    expect(fetchSpy).toHaveBeenCalledTimes(1); // no retry
  });
  it("a thrown network error gives turn_unavailable", async () => {
    fetchSpy.mockImplementation(async () => { throw new Error("NET-DOWN"); });
    const { A, T } = await pair();
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ code: "turn_unavailable" });
    expect(JSON.stringify(A.frames)).not.toContain("NET-DOWN");
  });
  it("no answer within 5 s gives turn_unavailable after about 5 s, not earlier", async () => {
    fetchSpy.mockImplementation(() => new Promise<Response>(() => {}));
    const { A, T } = await pair();
    const t0 = Date.now();
    A.send({ t: "turn", id: 777, token: T });
    const r = await A.waitFor((f) => f.id === 777, 9000);
    const elapsed = Date.now() - t0;
    expect(r).toMatchObject({ t: "error", code: "turn_unavailable" });
    expect(elapsed).toBeGreaterThanOrEqual(4900);
    expect(elapsed).toBeLessThan(5600);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  }, 20000);
});

describe("criterion 16: TURN limit 5 per 60 s per IP (plan)", () => {
  it("the 5th request succeeds, the 6th gets rate_limited with retryAfter 60", async () => {
    const ip = "198.51.100.251";
    const A = await connect(ip);
    const B = await connect();
    const T = freshB32();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    await setClock(Date.now());
    for (let i = 1; i <= 5; i++) expect((await A.request({ t: "turn", token: T })).t, `turn ${i}`).toBe("turn");
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ t: "error", code: "rate_limited", retryAfter: 60 });
    expect(fetchSpy).toHaveBeenCalledTimes(5);
  });
});

describe("criterion 22: a failing limiter refuses (spec)", () => {
  it("a limiter that throws gives rate_limited on turn and on mailbox.put; a missing one too", async () => {
    const { A, T } = await pair();
    for (const broken of [{ limit: async () => { throw new Error("down"); } }, undefined]) {
      await patchEnv({ RL_TURN: broken, RL_MAILBOX: broken });
      expect(await A.request({ t: "turn", token: T })).toMatchObject({ t: "error", code: "rate_limited" });
      expect(await A.request({ t: "mailbox.put", inviteId: freshB32(), blob: "AA" })).toMatchObject({ t: "error", code: "rate_limited" });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("criterion 23: missing TURN secrets (spec)", () => {
  it("give turn_unavailable without an outbound request", async () => {
    const { A, T } = await pair();
    for (const patch of [{ TURN_KEY_ID: undefined }, { TURN_KEY_API_TOKEN: undefined }]) {
      await patchEnv(patch);
      expect(await A.request({ t: "turn", token: T })).toMatchObject({ code: "turn_unavailable" });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
