import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import worker from "../../src/index";
import { closeAll, connect, freshIp, open, ORIGIN, ORIGIN_OTHER, wrap } from "../support/client";

afterEach(closeAll);

const upgrade = (extra: Record<string, string> = {}) => ({ Upgrade: "websocket", Origin: ORIGIN, "CF-Connecting-IP": freshIp(), ...extra });
const call = (path: string, headers: Record<string, string>, method = "GET") => exports.default.fetch(`http://localhost${path}`, { method, headers });

describe("criterion 25: HTTP answers before the upgrade (spec, 'HTTP responses before the upgrade')", () => {
  it("101 for an allowed Origin, also the second entry of the list with its blank trimmed", async () => {
    for (const origin of ["http://localhost:5173", "http://localhost:5174"]) {
      const res = await open({ Origin: origin, "CF-Connecting-IP": freshIp() });
      expect(res.status, origin).toBe(101);
      wrap(res.webSocket!).close();
    }
  });
  it("403 for a missing Origin", async () => {
    const h = upgrade();
    delete (h as Record<string, string>).Origin;
    expect((await call("/v1/ws", h)).status).toBe(403);
  });
  it("403 for a foreign Origin and for a near miss of an allowed one", async () => {
    for (const origin of [ORIGIN_OTHER, "http://localhost:5173/", "http://localhost:51730", "HTTP://LOCALHOST:5173", "null", ""]) {
      expect((await call("/v1/ws", upgrade({ Origin: origin }))).status, JSON.stringify(origin)).toBe(403);
    }
  });
  it("426 for /v1/ws without an upgrade header", async () => {
    expect((await call("/v1/ws", { Origin: ORIGIN, "CF-Connecting-IP": freshIp() })).status).toBe(426);
  });
  it("404 for another path or another method", async () => {
    for (const path of ["/", "/v1", "/v1/ws/", "/v2/ws", "/v1/wss", "/favicon.ico"]) {
      expect((await call(path, upgrade())).status, path).toBe(404);
    }
    expect((await call("/v1/ws", { Origin: ORIGIN, "CF-Connecting-IP": freshIp() }, "POST")).status).toBe(404);
    // workerd turns a request with an Upgrade header into a GET, so the method check is tested on the handler
    const post = new Request("http://localhost/v1/ws", { method: "POST", headers: upgrade() });
    expect((await worker.fetch(post, env)).status).toBe(404);
  });
  it("no body contains request data", async () => {
    const marker = "MARKER-7f3a";
    const probes = [
      call(`/v1/ws?q=${marker}`, upgrade({ Origin: `http://localhost:9999/${marker}` })),
      call(`/${marker}`, upgrade({ "X-Marker": marker })),
      call(`/v1/ws?q=${marker}`, { Origin: ORIGIN, "CF-Connecting-IP": "203.0.113.9", "X-Marker": marker }),
    ];
    for (const res of await Promise.all(probes)) {
      const body = await res.text();
      expect(body).not.toContain(marker);
      expect(body).not.toContain("203.0.113.9");
      expect(body.length).toBeLessThan(200);
    }
  });
});

describe("criterion 15: connect limit 20 per 60 s per IP (plan)", () => {
  it("the 20th upgrade succeeds, the 21st gets 429 with Retry-After 60", async () => {
    const ip = freshIp();
    for (let i = 1; i <= 20; i++) {
      const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": ip });
      expect(res.status, `upgrade ${i}`).toBe(101);
      const w = wrap(res.webSocket!);
      w.close();
      await w.waitClosed(); // the DO frees the connection slot (cap of 8 per IP) before it answers the close
    }
    const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": ip });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
  });
  it("another IP is not affected", async () => {
    const c = await connect(freshIp());
    expect(c.closed).toBeNull();
  });
});

describe("criteria 22 and 23: failing limiter and missing pepper (spec, 'Rate limits', 'Privacy constraints')", () => {
  const request = () => new Request("http://localhost/v1/ws", { headers: upgrade() });
  const throwing = { limit: async () => { throw new Error("limiter down"); } };
  it("a limiter that throws gives 429 on connect", async () => {
    const res = await worker.fetch(request(), { ...env, RL_CONNECT: throwing });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
  });
  it("a missing limiter binding gives 429 on connect", async () => {
    const res = await worker.fetch(request(), { ...env, RL_CONNECT: undefined as never });
    expect(res.status).toBe(429);
  });
  it("a limiter that answers success=false gives 429", async () => {
    const res = await worker.fetch(request(), { ...env, RL_CONNECT: { limit: async () => ({ success: false }) } });
    expect(res.status).toBe(429);
  });
  it("a missing or empty RL_PEPPER gives 500 on upgrade and never reaches the Durable Object", async () => {
    let reached = false;
    const spyNs = { idFromName: () => "x", get: () => ({ fetch: async () => { reached = true; return new Response(null, { status: 200 }); } }) } as never;
    for (const pepper of [undefined, ""]) {
      const res = await worker.fetch(request(), { ...env, RL_PEPPER: pepper, RENDEZVOUS: spyNs });
      expect(res.status, JSON.stringify(pepper)).toBe(500);
    }
    expect(reached).toBe(false);
  });
});
