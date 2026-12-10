import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../../src/index";
import type { Rendezvous } from "../../src/rendezvous";
import { blobOfSize, CAP_A, CAP_B, closeAll, connect, freshB16, freshB32, ORIGIN, open, skipConnectDelay, stub, VER_A, VER_B, wrap, type Client } from "../support/client";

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
    await worker.fetch(new Request("http://localhost/v2/ws", { headers }), { ...env, RENDEZVOUS: ns });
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
      await worker.fetch(new Request("http://localhost/v2/ws", { headers: { Upgrade: "websocket", Origin: ORIGIN, "CF-Connecting-IP": ip } }), { ...env, RENDEZVOUS: ns });
    }
    expect(pseudos[0]).toBe(pseudos[1]);
    expect(pseudos[0]).not.toBe(pseudos[2]); // another /64
    expect(pseudos[0]).toBe(pseudos[3]); // same /64, other address
    expect(pseudos[4]).not.toBe(pseudos[5]); // IPv4 stays per address
  });

  it("the pseudonym is HMAC-SHA-256(RL_PEPPER, IP), truncated to 16 bytes (spec, 'Terms')", async () => {
    let got = "";
    const ns = { idFromName: () => "id", get: () => ({ fetch: async (r: Request) => { got = r.headers.get("x-ip-pseudonym")!; return new Response(null, { status: 200 }); } }) } as never;
    await worker.fetch(new Request("http://localhost/v2/ws", { headers: { Upgrade: "websocket", Origin: ORIGIN, "CF-Connecting-IP": IP } }), { ...env, RENDEZVOUS: ns });
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.RL_PEPPER!), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(IP))).slice(0, 16);
    const { b64urlEncode } = await import("../../src/protocol");
    expect(got).toBe(b64urlEncode(mac));
  });

  it("after a session with every message type, the IP and both capabilities are in no storage row, attachment, frame or response; the connection ID is in no storage row, frame or response, and in no attachment but its own", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ iceServers: [{ urls: ["turn:localhost:3478"], username: "u", credential: "c" }] }), { status: 201 }));
    const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": IP });
    expect(res.status).toBe(101);
    const A: Client = wrap(res.webSocket!);
    await skipConnectDelay(); // this test opens its connection by hand, with an address of its own
    const connIdA = freshB16();
    expect((await A.request({ t: "claim", connId: connIdA })).t).toBe("ok");
    const B = await connect();
    const T = freshB16();
    const invite = freshB32();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    await A.request({ t: "relay", token: T, blob: blobOfSize(10) });
    // every slot, with the capabilities capA (A) and capB (B), and the verifiers that the spec derives from them
    expect((await A.request({ t: "mailbox.write", inviteId: invite, slot: "offer", blob: blobOfSize(10), verifier: VER_A })).t).toBe("ok");
    expect((await B.request({ t: "mailbox.write", inviteId: invite, slot: "answer", blob: blobOfSize(10), verifier: VER_B })).t).toBe("ok");
    expect((await A.request({ t: "mailbox.write", inviteId: invite, slot: "confirm", blob: blobOfSize(10), cap: CAP_A })).t).toBe("ok");
    expect((await B.request({ t: "mailbox.write", inviteId: invite, slot: "sasOkB", blob: blobOfSize(10), cap: CAP_B })).t).toBe("ok");
    expect((await A.request({ t: "mailbox.write", inviteId: invite, slot: "sasOkA", blob: blobOfSize(10), cap: CAP_A })).t).toBe("ok");
    await A.request({ t: "mailbox.get", inviteId: invite });
    await A.request({ t: "mailbox.write", inviteId: invite, slot: "confirm", blob: blobOfSize(10), cap: CAP_B }); // a refused write with a capability
    await A.request({ t: "turn", token: T });
    await A.request({ t: "unsubscribe", tokens: [freshB16()] });
    await A.request({ t: "nope" });
    A.send("{broken");
    A.send('{"t":"ping"}');
    // the delete goes last: it removes the mailbox, so the dump below is taken before it
    const dumpOf = () =>
      runInDurableObject(stub(), async (inst: Rendezvous, state) => {
        const tables = [...state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%'")].map((r) => r.name as string);
        const rows: unknown[] = [];
        for (const t of tables) rows.push(t, [...state.storage.sql.exec(`SELECT * FROM "${t}"`)]);
        const kv = [...(await state.storage.list()).entries()];
        const sockets = state.getWebSockets().map((ws) => JSON.stringify(ws.deserializeAttachment()));
        const alarm = await state.storage.getAlarm();
        return { storage: JSON.stringify({ rows, kv, alarm, inst: Object.keys(inst) }), sockets };
      });
    await A.sync();
    await B.sync();
    const dump = await dumpOf();
    expect(await A.request({ t: "mailbox.delete", inviteId: invite, cap: CAP_A })).toMatchObject({ t: "ok" });
    await A.sync();

    expect(dump.storage).not.toContain(IP);
    expect(dump.storage).toContain("mailbox"); // the dump did see the table
    expect(dump.storage).toContain(invite); // ... and the row of the invite ID
    for (const secret of [CAP_A, CAP_B]) {
      expect(dump.storage, "capability in storage").not.toContain(secret);
      for (const a of dump.sockets) expect(a, "capability in an attachment").not.toContain(secret);
    }
    for (const a of dump.sockets) expect(a, "IP in an attachment").not.toContain(IP);
    // the connection ID is in no storage row, and in exactly one attachment: the one of its own connection
    expect(dump.storage).not.toContain(connIdA);
    expect(dump.sockets.filter((a) => a.includes(connIdA))).toHaveLength(1);
    for (const c of [A, B]) {
      const wire = JSON.stringify(c.frames);
      expect(wire, "IP in a frame").not.toContain(IP);
      expect(wire, "capability in a frame").not.toContain(CAP_A);
      expect(wire).not.toContain(CAP_B);
      expect(wire, "connection ID in a frame").not.toContain(connIdA);
    }
    expect(res.headers.get("x-ip-pseudonym")).toBeNull();
    const responseText = JSON.stringify([...res.headers.entries()]);
    for (const secret of [IP, CAP_A, CAP_B, connIdA]) expect(responseText).not.toContain(secret);
  });

  it("an HTTP response never carries the connection ID or a capability: a refused upgrade echoes nothing of the request", async () => {
    const secret = freshB16();
    const res = await worker.fetch(new Request(`http://localhost/v2/ws?c=${secret}`, { headers: { Upgrade: "websocket", Origin: "http://localhost:9", "CF-Connecting-IP": IP, "X-Cap": CAP_A } }), env);
    expect(res.status).toBe(403);
    const all = (await res.text()) + JSON.stringify([...res.headers.entries()]);
    for (const x of [secret, CAP_A, IP]) expect(all).not.toContain(x);
  });
});
