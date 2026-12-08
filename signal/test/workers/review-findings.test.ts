// Regression tests of the review findings F-B1, F-B2 and F-B3 (security argument of 2026-12-08). They were red against the code of commit 588b248
// (skill `testing`, "Gate" item 4) and turned green with the revision of 2026-12-08 (owner's decision D1). Each test names its oracle and the finding.
import { runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import { closeAll, connect, freshB16, setClock, stub, type Client } from "../support/client";

afterEach(async () => {
  closeAll();
  vi.restoreAllMocks();
  await setClock(null);
});

type Probe = { totalConnections: number; pseudonyms: Map<string, unknown>; claimed: Map<string, unknown> };
const probe = (inst: Rendezvous) => inst as unknown as Probe;
const serverSocketOf = (state: DurableObjectState, c: Client): WebSocket => {
  const ws = state.getWebSockets().find((w) => (w.deserializeAttachment() as { c?: string } | null)?.c === c.connId);
  if (!ws) throw new Error("server socket not found");
  return ws;
};

describe("FINDING F-B1 (goal b): 32 MiB frame (spec 'Close codes': 1009 above 32,768 bytes; goal a, 'no second copy of the frame')", () => {
  // Oracle: goal (b) and goal (a) obligations of the review of 2026-12-08: "a text frame of 32 MiB closes with 1009 without the handler allocating a second copy
  // of the frame (the size check rejects on string length before any encoding)"; a string longer than 32,768 characters has more than 32,768 bytes.
  // Before 2026-12-08: webSocketMessage called frameByteLength(message), which ran TextEncoder.encode over the whole message. Spec "Transport", row "Frame size", now compares the length first.
  // Contribution: the new branch `message.length > LIMITS.frame` (criterion 46).
  it("a frame of 16,385 two-byte characters (16,385 code units, 32,770 bytes) closes with 1009; a frame of exactly 32,768 ASCII characters is handled (criterion 46)", async () => {
    // Oracle: spec "Transport", row "Frame size", and criterion 46: both limits count bytes; the cheap length check must not refuse a valid frame of 32,768 ASCII characters.
    const A = await connect();
    const pad = " ".repeat(32768 - JSON.stringify({ t: "unsubscribe", tokens: [freshB16()], id: 7 }).length);
    const ok = JSON.stringify({ t: "unsubscribe", tokens: [freshB16()], id: 7 }).slice(0, -1) + pad + "}";
    expect(ok.length).toBe(32768);
    expect(await (async () => { A.send(ok); return A.waitFor((f) => f.id === 7); })()).toEqual({ t: "ok", id: 7 });
    const B = await connect();
    B.send("é".repeat(16385));
    expect((await B.waitClosed()).code).toBe(1009);
  });

  it("closes with 1009 and TextEncoder.encode is not called on a string longer than 32,768 characters", async () => {
    await setClock(Date.now());
    const c = await connect();
    const encoded: number[] = [];
    const original = TextEncoder.prototype.encode;
    const spy = vi.spyOn(TextEncoder.prototype, "encode").mockImplementation(function (this: TextEncoder, s?: string) {
      encoded.push((s ?? "").length);
      return original.call(this, s);
    });
    c.send("a".repeat(32 * 1024 * 1024));
    expect((await c.waitClosed(15000)).code).toBe(1009);
    spy.mockRestore();
    expect(Math.max(0, ...encoded), "longest string passed to TextEncoder.encode").toBeLessThanOrEqual(32768);
  }, 30000);
});

describe("FINDING F-B2 (goal b): a message handled after the close event re-creates a counted connection", () => {
  // Oracle: goal (b) obligation: "A message event handled for a socket after its close or error event does not create a counted connection or a pseudonym entry
  // (today it does: totalConnections 1 with 0 platform sockets)"; spec "Connections": the caps count open connections.
  // Before 2026-12-08: webSocketMessage called this.count(c) for a socket whose forget() already freed its slot. Spec "Connections" now ends a connection for good (criterion 45).
  it("webSocketClose, then webSocketMessage of the same socket: totalConnections and the pseudonym table stay where the close left them", async () => {
    const A = await connect();
    await A.sync();
    await runInDurableObject(stub(), async (inst: Rendezvous, state) => {
      const ws = serverSocketOf(state, A);
      const total = probe(inst).totalConnections;
      const names = probe(inst).pseudonyms.size;
      await inst.webSocketClose(ws, 1000);
      expect(probe(inst).totalConnections, "after the close").toBe(total - 1);
      await inst.webSocketMessage(ws, JSON.stringify({ t: "unsubscribe", tokens: [freshB16()] }));
      expect(probe(inst).totalConnections, "after a message on the closed socket").toBe(total - 1);
      expect(probe(inst).pseudonyms.size, "pseudonym entries").toBeLessThanOrEqual(names - 1);
    });
  });
});

describe("FINDING F-B3 (goal b): serializeAttachment that throws inside error() for a rate_limited reply leaves the handler", () => {
  // Oracle: goal (b) obligation "serializeAttachment that throws inside error() for a rate_limited reply does not leave the handler (wrap or assert)"; spec goal (c), C5:
  // "no exception leaves the handler". The rate-limit refusal path (`return this.error(...)`) is outside the try block of webSocketMessage.
  it("a refused frame whose attachment cannot be saved does not reject webSocketMessage", async () => {
    const A = await connect();
    await runInDurableObject(stub(), async (inst: Rendezvous, state) => {
      (inst as { now: () => number }).now = () => 1_800_000_000_000; // clock held still: the bucket empties
      const ws = serverSocketOf(state, A);
      const frame = JSON.stringify({ t: "unsubscribe", tokens: [freshB16()] });
      for (let i = 0; i < 20; i++) await inst.webSocketMessage(ws, frame); // the clock jump refilled the bucket: 20 pass, the 21st is refused
      (ws as unknown as { serializeAttachment: () => void }).serializeAttachment = () => {
        throw new Error("attachment failed");
      };
      const sent: string[] = [];
      (ws as unknown as { send: (s: string) => void }).send = (s) => { sent.push(s); };
      await expect(inst.webSocketMessage(ws, frame)).resolves.toBeUndefined();
      expect(sent.map((s) => JSON.parse(s).code), "the reply that was already sent").toEqual(["rate_limited"]); // criterion 47
      expect(ws.readyState, "the connection stays open").toBe(WebSocket.OPEN);
    });
  });
});

describe("goal b: an exception inside a handler leaves every other connection open and the tables intact", () => {
  // Oracle: goal (b) obligation (asserted today only by a throwaway probe); spec 'Failure modes' and goal (c), C5.
  it("a handler that throws in the dispatch gives server_error to its client; the others stay open and still exchange relays", async () => {
    const [A, B, C] = [await connect(), await connect(), await connect()] as [Client, Client, Client];
    const T = freshB16();
    for (const c of [A, B]) await c.request({ t: "subscribe", tokens: [T] });
    await runInDurableObject(stub(), (inst: Rendezvous) => {
      const original = (inst as unknown as { relay: unknown }).relay;
      (inst as unknown as { relay: () => void }).relay = () => {
        (inst as unknown as { relay: unknown }).relay = original; // throw once
        throw new Error("boom");
      };
    });
    expect(await A.request({ t: "relay", token: T, blob: "AA" })).toMatchObject({ t: "error", code: "server_error" });
    expect(A.closed).toBeNull();
    expect(B.closed).toBeNull();
    expect(C.closed).toBeNull();
    expect((await A.request({ t: "relay", token: T, blob: "AQ" })).t).toBe("ok");
    expect((await B.waitFor((f) => f.t === "relay" && f.blob === "AQ")).token).toBe(T);
  });

  it("a handler that throws before its try block (in the connection bookkeeping) does not close the other connections or lose their tokens", async () => {
    const [A, B, C] = [await connect(), await connect(), await connect()] as [Client, Client, Client];
    const T = freshB16();
    for (const c of [B, C]) await c.request({ t: "subscribe", tokens: [T] });
    await runInDurableObject(stub(), (inst: Rendezvous) => {
      const original = (inst as unknown as { count: unknown }).count;
      (inst as unknown as { count: () => void }).count = () => {
        (inst as unknown as { count: unknown }).count = original;
        throw new Error("boom");
      };
    });
    A.send({ t: "unsubscribe", tokens: [freshB16()] });
    await new Promise((r) => setTimeout(r, 100));
    expect(B.closed).toBeNull();
    expect(C.closed).toBeNull();
    expect((await B.request({ t: "relay", token: T, blob: "AA" })).t).toBe("ok");
    expect((await C.waitFor((f) => f.t === "relay")).token).toBe(T);
  });

  it("a handler that throws in the connection bookkeeping does not reject webSocketMessage (spec, goal c, C5: no exception leaves the message handler)", async () => {
    const A = await connect();
    await runInDurableObject(stub(), async (inst: Rendezvous, state) => {
      const ws = state.getWebSockets().find((w) => (w.deserializeAttachment() as { c?: string } | null)?.c === A.connId)!;
      const original = (inst as unknown as { count: unknown }).count;
      (inst as unknown as { count: () => void }).count = () => {
        throw new Error("boom");
      };
      try {
        await expect(inst.webSocketMessage(ws, JSON.stringify({ t: "unsubscribe", tokens: [freshB16()] }))).resolves.toBeUndefined();
      } finally {
        (inst as unknown as { count: unknown }).count = original;
      }
    });
  });

  it("a webSocketClose that throws leaves the other connections open", async () => {
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
    await B.request({ t: "subscribe", tokens: [T] });
    await runInDurableObject(stub(), (inst: Rendezvous) => {
      const original = (inst as unknown as { forget: unknown }).forget;
      (inst as unknown as { forget: () => void }).forget = () => {
        (inst as unknown as { forget: unknown }).forget = original;
        throw new Error("boom");
      };
    });
    A.close();
    await new Promise((r) => setTimeout(r, 150)); // the throwing handler never answers the client's close; only the other connections are checked
    expect(B.closed).toBeNull();
    expect((await B.request({ t: "unsubscribe", tokens: [T] })).t).toBe("ok");
  });
});
