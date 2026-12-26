// A minimal WebSocket client (RFC 6455) on node:net and node:tls, for the edge checks (tools/edge-check.mjs).
// Node's own WebSocket answers a Close frame by itself. This one never does: it records the code, sends no Close frame and no FIN,
// and can go on sending. It answers pings, reads unfragmented frames only and negotiates no extension.
import { createHash, randomBytes } from "node:crypto";
import { connect as tcpConnect } from "node:net";
import { connect as tlsConnect } from "node:tls";

export const acceptKey = (key) => createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");

/** One final, masked client frame. */
export function encodeFrame(opcode, payload, mask = randomBytes(4)) {
  const data = Buffer.from(payload);
  const n = data.length;
  const head = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
  head[0] = 0x80 | opcode;
  if (n < 126) head[1] = 0x80 | n;
  else if (n < 65536) {
    head[1] = 0x80 | 126;
    head.writeUInt16BE(n, 2);
  } else {
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  for (let i = 0; i < n; i++) data[i] ^= mask[i % 4];
  return Buffer.concat([head, mask, data]);
}

/** Returns a function that takes chunks of server frames (unmasked) and calls `onFrame` for each complete one. */
export function createDecoder(onFrame) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      let n = buf[1] & 0x7f;
      const start = n < 126 ? 2 : n === 126 ? 4 : 10;
      if (buf.length < start) return;
      if (n === 126) n = buf.readUInt16BE(2);
      else if (n === 127) n = Number(buf.readBigUInt64BE(2));
      if (buf.length < start + n) return;
      const frame = { opcode: buf[0] & 0x0f, payload: Buffer.from(buf.subarray(start, start + n)) };
      buf = buf.subarray(start + n);
      onFrame(frame);
    }
  };
}

/**
 * Sends the upgrade request. Resolves with the connection when the server answered, whatever the status; rejects on a network error,
 * a timeout or a wrong accept key. `waitFor(probe, ms)` resolves with the first value of `probe()` that is not undefined, else undefined.
 */
export function connect(url, { origin, timeoutMs = 15000 }) {
  const u = new URL(url);
  const secure = u.protocol === "wss:";
  const port = Number(u.port || (secure ? 443 : 80));
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const socket = secure
    ? tlsConnect({ host, port, servername: host, ALPNProtocols: ["http/1.1"], allowHalfOpen: true })
    : tcpConnect({ host, port, allowHalfOpen: true });

  const waiters = new Set();
  const wake = () => waiters.forEach((w) => w());
  const write = (opcode, payload) => {
    if (socket.destroyed || !socket.writable) return false;
    socket.write(encodeFrame(opcode, payload));
    return true;
  };
  const conn = {
    status: 0,
    messages: [],
    pings: 0,
    closeCode: null,
    tcpEndedAt: null,
    send: (text) => write(1, text),
    sendBinary: (data) => write(2, data),
    sendClose: (code) => write(8, Buffer.from([code >> 8, code & 0xff])),
    waitFor: (probe, ms) =>
      new Promise((resolve) => {
        const done = (value) => {
          clearTimeout(timer);
          waiters.delete(check);
          resolve(value);
        };
        const check = () => {
          const value = probe();
          if (value !== undefined) done(value);
        };
        const timer = setTimeout(() => done(undefined), ms);
        waiters.add(check);
        check();
      }),
    destroy: () => socket.destroy(),
  };

  const decode = createDecoder((frame) => {
    if (frame.opcode === 1) conn.messages.push(frame.payload.toString());
    else if (frame.opcode === 8) conn.closeCode = frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1005;
    else if (frame.opcode === 9) {
      conn.pings++;
      write(10, frame.payload);
    }
    wake();
  });

  const ended = () => {
    conn.tcpEndedAt ??= Date.now();
    wake();
  };
  socket.on("end", ended);
  socket.on("close", ended);

  return new Promise((resolve, reject) => {
    const key = randomBytes(16).toString("base64");
    let head = Buffer.alloc(0);
    const fail = (error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };
    const timer = setTimeout(() => fail(new Error(`no answer to the upgrade within ${timeoutMs} ms`)), timeoutMs);
    // After the answer, an error only ends the connection; "close" follows and records the time.
    socket.on("error", (e) => (conn.status === 0 ? fail(e) : undefined));
    socket.on("close", () => conn.status === 0 && fail(new Error("closed before the answer to the upgrade")));
    socket.on("data", (chunk) => {
      if (conn.status !== 0) return decode(chunk);
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) return;
      const lines = head.subarray(0, end).toString("latin1");
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(lines)?.[1] ?? 0);
      if (status === 0) return fail(new Error("the answer is not HTTP/1.1"));
      if (status === 101 && /^sec-websocket-accept:\s*(\S+)/im.exec(lines)?.[1] !== acceptKey(key)) return fail(new Error("wrong Sec-WebSocket-Accept"));
      clearTimeout(timer);
      conn.status = status;
      resolve(conn);
      if (status === 101) decode(head.subarray(end + 4));
      else socket.destroy();
    });
    socket.once(secure ? "secureConnect" : "connect", () => {
      const path = `${u.pathname}${u.search}`;
      socket.write(
        `GET ${path} HTTP/1.1\r\nHost: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nOrigin: ${origin}\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
    });
  });
}
