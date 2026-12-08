import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import worker from "../../src/index";
import * as entry from "../../src/index";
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
    expect((await call("/v2/ws", h)).status).toBe(403);
  });
  it("403 for a foreign Origin and for each near miss of an allowed one, also the whole list as one value", async () => {
    const whole = "http://localhost:5173, http://localhost:5174";
    for (const origin of [ORIGIN_OTHER, "https://localhost:5173", "http://localhost:5173/", "http://localhost:51730", "HTTP://LOCALHOST:5173", "null", "", whole, "http://localhost:5173,http://localhost:5174"]) {
      expect((await call("/v2/ws", upgrade({ Origin: origin }))).status, JSON.stringify(origin)).toBe(403);
    }
  });
  it("426 for /v2/ws without an upgrade header, with or without Origin, also with a foreign one", async () => {
    expect((await call("/v2/ws", { Origin: ORIGIN, "CF-Connecting-IP": freshIp() })).status).toBe(426);
    expect((await call("/v2/ws", { "CF-Connecting-IP": freshIp() })).status).toBe(426);
    expect((await call("/v2/ws", { Origin: ORIGIN_OTHER, "CF-Connecting-IP": freshIp() })).status).toBe(426);
  });
  it("404 for another path, /v1/ws included, or another method; it comes before the 426 check", async () => {
    for (const path of ["/", "/v1", "/v1/ws", "/v2", "/v2/ws/", "/v3/ws", "/v2/wss", "/favicon.ico"]) {
      expect((await call(path, upgrade())).status, path).toBe(404);
      expect((await call(path, { "CF-Connecting-IP": freshIp() })).status, `${path} without upgrade`).toBe(404);
    }
    expect((await call("/v2/ws", { Origin: ORIGIN, "CF-Connecting-IP": freshIp() }, "POST")).status).toBe(404);
    // workerd turns a request with an Upgrade header into a GET, so the method check is tested on the handler
    const post = new Request("http://localhost/v2/ws", { method: "POST", headers: upgrade() });
    expect((await worker.fetch(post, env)).status).toBe(404);
  });
  it("no body contains request data", async () => {
    const marker = "MARKER-7f3a";
    const probes = [
      call(`/v2/ws?q=${marker}`, upgrade({ Origin: `http://localhost:9999/${marker}` })),
      call(`/${marker}`, upgrade({ "X-Marker": marker })),
      call(`/v2/ws?q=${marker}`, { Origin: ORIGIN, "CF-Connecting-IP": "203.0.113.9", "X-Marker": marker }),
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
  const request = () => new Request("http://localhost/v2/ws", { headers: upgrade() });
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

describe("criterion 25 (continued): the origin policy with other values of ALLOWED_ORIGINS, and the order of the rows (spec, 'Origin policy', 'HTTP responses before the upgrade')", () => {
  const request = (headers: Record<string, string> = {}) => new Request("http://localhost/v2/ws", { headers: upgrade(headers) });
  const reached = () => {
    const seen: Request[] = [];
    const ns = { idFromName: () => "x", get: () => ({ fetch: async (r: Request) => { seen.push(r); return new Response(null, { status: 200 }); } }) } as never;
    return { ns, seen };
  };

  it("an empty ALLOWED_ORIGINS refuses every upgrade, also one with an empty Origin", async () => {
    const { ns, seen } = reached();
    for (const origin of [ORIGIN, "", "null", "*"]) {
      const res = await worker.fetch(request({ Origin: origin }), { ...env, ALLOWED_ORIGINS: "", RENDEZVOUS: ns });
      expect(res.status, JSON.stringify(origin)).toBe(403);
    }
    expect(seen).toHaveLength(0);
  });
  it("an entry * matches only the header value *, not a real origin", async () => {
    const { ns, seen } = reached();
    expect((await worker.fetch(request({ Origin: ORIGIN }), { ...env, ALLOWED_ORIGINS: "*", RENDEZVOUS: ns })).status).toBe(403);
    expect(seen).toHaveLength(0);
    expect((await worker.fetch(request({ Origin: "*" }), { ...env, ALLOWED_ORIGINS: "*", RENDEZVOUS: ns })).status).toBe(200); // reaches the object
  });
  it("a list with stray spaces and an empty entry: each origin is compared exactly, an empty entry matches nothing", async () => {
    const { ns } = reached();
    const e = { ...env, ALLOWED_ORIGINS: " http://localhost:5173 , ,http://localhost:5174", RENDEZVOUS: ns };
    for (const origin of ["http://localhost:5173", "http://localhost:5174"]) expect((await worker.fetch(request({ Origin: origin }), e)).status, origin).toBe(200);
    expect((await worker.fetch(request({ Origin: "" }), e)).status).toBe(403);
  });
  it("row 3 (Origin) comes before row 4 (RL_PEPPER) and row 5 (connect limit): a foreign Origin gets 403 although the secret is missing or the limiter says no", async () => {
    const { ns, seen } = reached();
    expect((await worker.fetch(request({ Origin: ORIGIN_OTHER }), { ...env, RL_PEPPER: undefined, RENDEZVOUS: ns })).status).toBe(403);
    expect((await worker.fetch(request({ Origin: ORIGIN_OTHER }), { ...env, RL_CONNECT: { limit: async () => ({ success: false }) }, RENDEZVOUS: ns })).status).toBe(403);
    expect(seen).toHaveLength(0);
  });
  it("row 4 (RL_PEPPER) comes before row 5 (connect limit): a missing secret gives 500 although the limiter says no", async () => {
    const { ns } = reached();
    const res = await worker.fetch(request(), { ...env, RL_PEPPER: undefined, RL_CONNECT: { limit: async () => ({ success: false }) }, RENDEZVOUS: ns });
    expect(res.status).toBe(500);
  });
  it("the Worker forwards to the one shard named v2", async () => {
    const names: string[] = [];
    const ns = { idFromName: (n: string) => { names.push(n); return "x"; }, get: () => ({ fetch: async () => new Response(null, { status: 200 }) }) } as never;
    await worker.fetch(request(), { ...env, RENDEZVOUS: ns });
    expect(names).toEqual(["v2"]);
  });
});

// G-3; source: spec "Done looks like" criterion 1 and Cloudflare error 10021 (entry exports must be handlers or classes); contribution: none (the module's top-level export set, not a branch).
describe("the entry module can be loaded by workerd (spec, 'Done looks like' criterion 1)", () => {
  it("exports only classes and handlers, so workerd starts", () => {
    const bad = Object.entries(entry)
      .filter(([, v]) => typeof v !== "function" && !(typeof v === "object" && v !== null && typeof (v as { fetch?: unknown }).fetch === "function"))
      .map(([k]) => k);
    expect(Object.keys(entry).length).toBeGreaterThan(0);
    expect(bad, "entry exports that workerd rejects").toEqual([]);
  });
});
