// The raw WebSocket client of the edge checks P7-1 to P7-3 (signal/tools/raw-ws.mjs).
// Oracles: RFC 6455 (section 1.3 the accept key, section 5.7 the example frames) and spec, "Checks for phase P7", row P7-3: "a raw WebSocket client that never answers a Close frame".
import { createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { acceptKey, connect, createDecoder, encodeFrame, type Frame } from "../../tools/raw-ws.mjs";

const hex = (s: string) => Buffer.from(s.replace(/ /g, ""), "hex");
const MASK = hex("37fa213d");

describe("frames (RFC 6455, section 5.7)", () => {
  it("the accept key of section 1.3", () => {
    expect(acceptKey("dGhlIHNhbXBsZSBub25jZQ==")).toBe("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
  });
  it("the masked text frame Hello", () => {
    expect(encodeFrame(1, "Hello", MASK)).toEqual(hex("81 85 37 fa 21 3d 7f 9f 4d 51 58"));
  });
  it.each([
    [125, "827d", 2],
    [126, "827e007e", 4],
    [65535, "827effff", 4],
    [65536, "827f0000000000010000", 10],
  ])("a client frame of %i bytes has the length field of its size and the mask bit", (n, header, len) => {
    const f = encodeFrame(2, Buffer.alloc(n), Buffer.alloc(4));
    const expected = hex(header);
    expected[1] = expected[1]! | 0x80;
    expect(f.subarray(0, len)).toEqual(expected);
    expect(f.length).toBe(len + 4 + n);
  });
  it("the decoder reads server frames that arrive byte by byte, and two frames in one chunk", () => {
    const seen: Frame[] = [];
    const push = createDecoder((f) => seen.push(f));
    const long = Buffer.concat([hex("827e0100"), Buffer.alloc(256, 7)]);
    for (const b of Buffer.concat([hex("810548656c6c6f"), long])) push(Buffer.from([b]));
    push(Buffer.concat([hex("890548656c6c6f"), hex("880203eb")]));
    expect(seen.map((f) => [f.opcode, f.payload.length])).toEqual([[1, 5], [2, 256], [9, 5], [8, 2]]);
    expect(seen[0]!.payload.toString()).toBe("Hello");
  });
});

/** A server that answers the upgrade, records the client's frames and lets the test write server frames. */
function fakeServer(reply: (key: string) => string) {
  const frames: { first: number; masked: boolean; payload: Buffer }[] = [];
  const state = { request: "", clientEnded: false, socket: undefined as Socket | undefined };
  const server: Server = createServer({ allowHalfOpen: true }, (socket) => {
    state.socket = socket;
    let buf = Buffer.alloc(0);
    socket.on("end", () => (state.clientEnded = true));
    socket.on("error", () => {});
    socket.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      if (!state.request) {
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        state.request = buf.subarray(0, end).toString();
        buf = buf.subarray(end + 4);
        socket.write(reply(/^sec-websocket-key: (.*)$/im.exec(state.request)![1]!));
      }
      // Short frames only (the tests send fewer than 126 bytes).
      while (buf.length >= 6 && buf.length >= 6 + (buf[1]! & 0x7f)) {
        const n = buf[1]! & 0x7f;
        const mask = buf.subarray(2, 6);
        frames.push({ first: buf[0]!, masked: (buf[1]! & 0x80) !== 0, payload: Buffer.from(buf.subarray(6, 6 + n).map((b, i) => b ^ mask[i % 4]!)) });
        buf = buf.subarray(6 + n);
      }
    });
  });
  return { server, frames, state };
}
const upgradeOk = (key: string) => `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`;
const listen = (s: Server) => new Promise<number>((ok) => s.listen(0, "127.0.0.1", () => ok((s.address() as { port: number }).port)));
const until = async (p: () => boolean) => {
  for (let i = 0; i < 200 && !p(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(p()).toBe(true);
};

const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).forEach((c) => c()));

async function start(reply: (key: string) => string = upgradeOk) {
  const fake = fakeServer(reply);
  const port = await listen(fake.server);
  const conn = await connect(`ws://localhost:${port}/v2/ws`, { origin: "http://localhost:5173", timeoutMs: 2000 });
  closers.push(() => {
    conn.destroy();
    fake.state.socket?.destroy();
    fake.server.close();
  });
  return { ...fake, conn };
}

describe("connection", () => {
  it("sends the upgrade with the Origin, reads text messages and answers a ping with a masked pong", async () => {
    const { conn, state, frames } = await start();
    expect(conn.status).toBe(101);
    expect(state.request).toMatch(/^GET \/v2\/ws HTTP\/1\.1\r\n/);
    expect(state.request).toMatch(/^origin: http:\/\/localhost:5173$/im);
    expect(state.request).toMatch(/^sec-websocket-version: 13$/im);
    state.socket!.write(Buffer.concat([hex("810548656c6c6f"), hex("8900")]));
    expect(await conn.waitFor(() => conn.messages[0], 2000)).toBe("Hello");
    await until(() => frames.length === 1);
    expect(frames[0]).toMatchObject({ first: 0x8a, masked: true });
    expect(conn.pings).toBe(1);
  });

  it("never answers a Close frame, keeps the TCP connection open when the server ends its side, and can go on sending", async () => {
    const { conn, state, frames } = await start();
    state.socket!.end(hex("880203eb"));
    expect(await conn.waitFor(() => conn.closeCode ?? undefined, 2000)).toBe(1003);
    await conn.waitFor(() => conn.tcpEndedAt ?? undefined, 2000);
    expect(conn.tcpEndedAt).not.toBeNull();
    expect(conn.send("after the close")).toBe(true);
    await until(() => frames.length === 1);
    expect(frames[0]).toMatchObject({ first: 0x81, payload: Buffer.from("after the close") });
    expect(state.clientEnded, "the client sent no FIN").toBe(false);
  });

  it("a refused upgrade gives its status", async () => {
    const { conn } = await start(() => "HTTP/1.1 429 Too Many Requests\r\nRetry-After: 60\r\nContent-Length: 0\r\n\r\n");
    expect(conn.status).toBe(429);
  });

  it("a 101 with a wrong accept key is an error", async () => {
    await expect(start(() => "HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: AAAA\r\n\r\n")).rejects.toThrow("Sec-WebSocket-Accept");
  });

  it("waitFor gives undefined after its time", async () => {
    const { conn } = await start();
    expect(await conn.waitFor(() => conn.messages[0], 30)).toBeUndefined();
  });
});
