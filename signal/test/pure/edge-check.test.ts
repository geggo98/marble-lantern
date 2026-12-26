// The checks of signal/tools/edge-check.mjs must not report success for a case they did not exercise.
// Oracles: spec, "Checks for phase P7", row P7-3 (the first 101 of a ninth upgrade shows the end of a dropped socket; step 3 sends
// 1 frame a second for the whole time; step 4 sends a claim on A's socket) and spec, "Connections": with 8 connections of one
// IP pseudonym open, a ninth upgrade gets 429.
// The server here is a stand-in with exactly the behaviour that each case names; it is not the signalling Worker.
import { execFile } from "node:child_process";
import { createServer, type Server, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { acceptKey } from "../../tools/raw-ws.mjs";

const script = fileURLToPath(new URL("../../tools/edge-check.mjs", import.meta.url));

interface Behaviour {
  /** Connections that may be open at once; a dropped one frees its place only if `dropEnds`. */
  cap?: number;
  /** The server ends the TCP stream after its Close frame. */
  dropEnds?: boolean;
  /** The server ends the TCP stream of a dropped connection only when another frame arrives on it. */
  endsOnLateFrame?: boolean;
}

const servers: { server: Server; sockets: Set<Socket> }[] = [];
afterEach(() => {
  for (const { server, sockets } of servers.splice(0)) {
    sockets.forEach((s) => s.destroy());
    server.close();
  }
});

const text = (value: unknown) => {
  const data = Buffer.from(JSON.stringify(value));
  return Buffer.concat([Buffer.from([0x81, data.length]), data]);
};
const close = (code: number) => Buffer.from([0x88, 2, code >> 8, code & 0xff]);

async function serve({ cap = Infinity, dropEnds = false, endsOnLateFrame = false }: Behaviour): Promise<string> {
  const sockets = new Set<Socket>();
  const counted = new Set<Socket>();
  const claims = new Map<string, Socket>();
  const dropped = new Set<Socket>();
  const drop = (socket: Socket, code: number) => {
    dropped.add(socket);
    socket.write(close(code));
    if (!dropEnds) return;
    counted.delete(socket);
    // The first case of P7-3 step 3: the platform gives the dropped socket up. A claim-replaced socket is only half closed.
    if (code === 1003) socket.destroy();
    else socket.end();
  };
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    let buf = Buffer.alloc(0);
    let upgraded = false;
    socket.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      if (!upgraded) {
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        const key = /^sec-websocket-key: (.*)$/im.exec(buf.subarray(0, end).toString())![1]!;
        buf = buf.subarray(end + 4);
        upgraded = true;
        if (counted.size >= cap) return void socket.end("HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\n\r\n");
        counted.add(socket);
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`);
        socket.write(text({ t: "hello", wait: 0 }));
      }
      // Client frames are masked; these cases send fewer than 126 bytes.
      while (buf.length >= 6 && buf.length >= 6 + (buf[1]! & 0x7f)) {
        const n = buf[1]! & 0x7f;
        const opcode = buf[0]! & 0x0f;
        const mask = buf.subarray(2, 6);
        const payload = Buffer.from(buf.subarray(6, 6 + n).map((b, i) => b ^ mask[i % 4]!));
        buf = buf.subarray(6 + n);
        if (opcode === 2) drop(socket, 1003);
        // The frames of a dropped connection are ignored (spec, "Connections").
        if (endsOnLateFrame && opcode === 1 && dropped.has(socket)) socket.end();
        if (opcode !== 1 || dropped.has(socket)) continue;
        const message = JSON.parse(payload.toString()) as { t: string; id?: number; connId?: string };
        if (message.t === "claim") {
          const holder = claims.get(message.connId!);
          if (holder === socket) continue;
          if (holder !== undefined) drop(holder, 4000);
          claims.set(message.connId!, socket);
        }
        if (message.id !== undefined) socket.write(text({ t: "ok", id: message.id }));
      }
    });
  });
  servers.push({ server, sockets });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return `ws://localhost:${(server.address() as { port: number }).port}/v2/ws`;
}

async function run(behaviour: Behaviour, command: string, ...options: string[]) {
  const url = await serve(behaviour);
  return new Promise<{ code: number; out: string }>((resolve) => {
    execFile(process.execPath, [script, command, url, "http://localhost:5173", ...options], { timeout: 15000 }, (error, stdout) =>
      resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, out: stdout }),
    );
  });
}

describe("edge-check.mjs", { timeout: 20000 }, () => {
  const p73a = ["--minutes", "0.05", "--interval", "0.2"];

  it("p7-3a passes when the cap holds 8 connections and the dropped ones end", async () => {
    const { code, out } = await run({ cap: 8, dropEnds: true }, "p7-3a", ...p73a);
    expect(out).toContain("first 101");
    expect(code).toBe(0);
  });

  it("p7-3a fails when a ninth upgrade is not refused before the drop: a later 101 would say nothing", async () => {
    const { code, out } = await run({}, "p7-3a", ...p73a);
    expect(out).toMatch(/FAIL p7-3a: .*429/);
    expect(out).not.toContain("first 101");
    expect(code).toBe(1);
  });

  it("p7-3b passes when all frames are written", async () => {
    const { code, out } = await run({}, "p7-3b", "--minutes", "0.05");
    expect(out).toContain("3 of 3 frames written");
    expect(code).toBe(0);
  });

  it("p7-3b is inconclusive when the socket is gone before all frames are written", async () => {
    const { code, out } = await run({ dropEnds: true }, "p7-3b", "--minutes", "0.05");
    expect(out).toMatch(/FAIL p7-3b: inconclusive/);
    expect(code).toBe(1);
  });

  it("p7-3c passes when A's socket is still open and B stays", async () => {
    const { code, out } = await run({}, "p7-3c", "--idle", "0.5");
    expect(out).toContain("B stays open");
    expect(code).toBe(0);
  });

  it("p7-3c is inconclusive when the server ended A's TCP stream: the second claim cannot arrive", async () => {
    const { code, out } = await run({ dropEnds: true }, "p7-3c", "--idle", "0.5");
    expect(out).toMatch(/FAIL p7-3c: inconclusive/);
    expect(out).not.toContain("B stays open");
    expect(code).toBe(1);
  });

  it("p7-3c is inconclusive when the stream ends in answer to the second claim", async () => {
    const { code, out } = await run({ endsOnLateFrame: true }, "p7-3c", "--idle", "0.5");
    expect(out).toMatch(/FAIL p7-3c: inconclusive/);
    expect(code).toBe(1);
  });
});
