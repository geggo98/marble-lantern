import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../../src/index";
import type { Rendezvous } from "../../src/rendezvous";
import { blobOfSize, closeAll, connect, freshB32, ORIGIN, open, stub, wrap, type Client } from "../support/client";

const IP = "203.0.113.7"; // RFC 5737 documentation address

afterEach(() => {
  closeAll();
  vi.restoreAllMocks();
});

describe("criterion 20: the client IP is never stored, sent or logged (plan; spec 'Privacy constraints')", () => {
  it("the request that reaches the Durable Object has none of the four IP headers and no raw IP", async () => {
    let seen: Request | undefined;
    const ns = { idFromName: () => "id", get: () => ({ fetch: async (r: Request) => { seen = r; return new Response(null, { status: 200 }); } }) } as never;
    const headers = {
      Upgrade: "websocket",
      Origin: ORIGIN,
      "CF-Connecting-IP": IP,
      "X-Forwarded-For": IP,
      "X-Real-IP": IP,
      "True-Client-IP": IP,
      Forwarded: `for=${IP}`,
      "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
      "Sec-WebSocket-Version": "13",
    };
    await worker.fetch(new Request("http://localhost/v1/ws", { headers }), { ...env, RENDEZVOUS: ns });
    expect(seen).toBeDefined();
    for (const h of ["cf-connecting-ip", "x-forwarded-for", "x-real-ip", "true-client-ip"]) expect(seen!.headers.get(h), h).toBeNull();
    const all = JSON.stringify([...seen!.headers.entries()]) + seen!.url;
    expect(all).not.toContain(IP);
    // the pseudonym replaces it: 16 bytes = 22 characters of base64url
    const pseudo = [...seen!.headers.entries()].find(([k]) => k === "x-ip-pseudonym")?.[1];
    expect(pseudo).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it("the pseudonym is stable per IP and /64 and differs between IPs and between /64s (spec, 'Terms: IP pseudonym')", async () => {
    const pseudos: string[] = [];
    const ns = { idFromName: () => "id", get: () => ({ fetch: async (r: Request) => { pseudos.push(r.headers.get("x-ip-pseudonym")!); return new Response(null, { status: 200 }); } }) } as never;
    for (const ip of ["2001:db8:0:aa::1", "2001:db8:0:aa::1", "2001:db8:0:ab::1", "2001:db8:0:aa::2", "203.0.113.7", "203.0.113.8"]) {
      await worker.fetch(new Request("http://localhost/v1/ws", { headers: { Upgrade: "websocket", Origin: ORIGIN, "CF-Connecting-IP": ip } }), { ...env, RENDEZVOUS: ns });
    }
    expect(pseudos[0]).toBe(pseudos[1]);
    expect(pseudos[0]).not.toBe(pseudos[2]); // another /64
    expect(pseudos[0]).toBe(pseudos[3]); // same /64, other address
    expect(pseudos[4]).not.toBe(pseudos[5]); // IPv4 stays per address
  });

  it("the pseudonym is HMAC-SHA-256(RL_PEPPER, IP), truncated to 16 bytes (spec, 'Terms')", async () => {
    let got = "";
    const ns = { idFromName: () => "id", get: () => ({ fetch: async (r: Request) => { got = r.headers.get("x-ip-pseudonym")!; return new Response(null, { status: 200 }); } }) } as never;
    await worker.fetch(new Request("http://localhost/v1/ws", { headers: { Upgrade: "websocket", Origin: ORIGIN, "CF-Connecting-IP": IP } }), { ...env, RENDEZVOUS: ns });
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.RL_PEPPER!), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(IP))).slice(0, 16);
    const { b64urlEncode } = await import("../../src/protocol");
    expect(got).toBe(b64urlEncode(mac));
  });

  it("after a session with every message type, the IP is in no storage row, attachment, frame or response", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ iceServers: [{ urls: ["turn:localhost:3478"], username: "u", credential: "c" }] }), { status: 201 }));
    const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": IP });
    expect(res.status).toBe(101);
    const A: Client = wrap(res.webSocket!);
    const B = await connect();
    const T = freshB32();
    const invite = freshB32();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    await A.request({ t: "relay", token: T, blob: blobOfSize(10) });
    await A.request({ t: "mailbox.put", inviteId: invite, blob: blobOfSize(10) });
    await A.request({ t: "mailbox.get", inviteId: invite });
    await A.request({ t: "turn", token: T });
    await A.request({ t: "unsubscribe", tokens: [freshB32()] });
    await A.request({ t: "nope" });
    A.send("{broken");
    A.send('{"t":"ping"}');
    await A.sync();
    await B.sync();

    const dump = await runInDurableObject(stub(), async (inst: Rendezvous, state) => {
      const tables = [...state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%'")].map((r) => r.name as string);
      const rows: unknown[] = [];
      for (const t of tables) rows.push(t, [...state.storage.sql.exec(`SELECT * FROM "${t}"`)]);
      const kv = [...(await state.storage.list()).entries()];
      const attachments = state.getWebSockets().map((ws) => ws.deserializeAttachment());
      const alarm = await state.storage.getAlarm();
      return JSON.stringify({ rows, kv, attachments, alarm, inst: Object.keys(inst) });
    });
    expect(dump).not.toContain(IP);
    expect(dump).toContain("mailbox"); // the dump did see the table
    expect(JSON.stringify(A.frames)).not.toContain(IP);
    expect(JSON.stringify(B.frames)).not.toContain(IP);
    expect(res.headers.get("x-ip-pseudonym")).toBeNull();
    expect(JSON.stringify([...res.headers.entries()])).not.toContain(IP);
  });
});
