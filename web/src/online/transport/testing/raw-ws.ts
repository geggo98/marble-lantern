/**
 * A minimal WebSocket client over `node:http`, for the one test that a real client cannot do: keep sending after the server's Close frame
 * and never answer it (P3 spec, "Connections", "Drop"; owner decision D1). Node's own `WebSocket` answers a Close frame at once.
 *
 * Origin: RFC 6455, sections 5.2 (frame layout), 5.3 (a client masks every frame) and 1.3 (the opening handshake).
 * Rationale: the frame codec is 60 lines and only text frames and the Close frame matter here.
 * Limits: no fragmentation, no extensions, no ping handling; frames above 2^31 bytes are not supported. Test helper.
 */
import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import type { Socket } from 'node:net';

export interface RawFrame { opcode: number; payload: Buffer }
export interface RawSocket {
  readonly frames: RawFrame[];
  /** The code of the first Close frame that arrived, or null. */
  closeCode(): number | null;
  sendText(text: string): void;
  /** Waits until `pred` holds over the frames received so far (checked at each arrival and every 20 ms). */
  until(pred: (frames: RawFrame[]) => boolean, ms: number): Promise<boolean>;
  /** The texts of all text frames received so far. */
  texts(): string[];
  /** Answers nothing, just ends the TCP connection. */
  destroy(): void;
}

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export function encodeClientFrame(opcode: number, payload: Buffer): Buffer {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | opcode, 0x80 | n]) : n < 65536 ? Buffer.from([0x80 | opcode, 0x80 | 126, n >> 8, n & 255]) : Buffer.alloc(10);
  if (n >= 65536) {
    head[0] = 0x80 | opcode;
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  const mask = randomBytes(4);
  const body = Buffer.from(payload);
  for (let i = 0; i < n; i++) body[i] = body[i]! ^ mask[i % 4]!;
  return Buffer.concat([head, mask, body]);
}

/** Parses as many complete server frames (never masked) as `buf` holds; returns them and the rest. */
export function decodeServerFrames(buf: Buffer): { frames: RawFrame[]; rest: Buffer } {
  const frames: RawFrame[] = [];
  let o = 0;
  for (;;) {
    if (buf.length - o < 2) break;
    const opcode = buf[o]! & 0x0f;
    let len = buf[o + 1]! & 0x7f;
    let h = 2;
    if (len === 126) {
      if (buf.length - o < 4) break;
      len = buf.readUInt16BE(o + 2);
      h = 4;
    } else if (len === 127) {
      if (buf.length - o < 10) break;
      len = Number(buf.readBigUInt64BE(o + 2));
      h = 10;
    }
    if (buf.length - o < h + len) break;
    frames.push({ opcode, payload: buf.subarray(o + h, o + h + len) });
    o += h + len;
  }
  return { frames, rest: buf.subarray(o) };
}

export function openRaw(url: string, origin: string, extra: Record<string, string> = {}): Promise<RawSocket> {
  return new Promise((resolve, reject) => {
    const u = new URL(url.replace(/^ws:/, 'http:'));
    const key = randomBytes(16).toString('base64');
    const req = request({
      host: u.hostname, port: u.port, path: u.pathname,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key, Origin: origin, ...extra },
    });
    req.once('response', (res) => reject(new Error(`upgrade refused: HTTP ${res.statusCode}`)));
    req.once('error', reject);
    req.once('upgrade', (res, socket: Socket, head) => {
      const expect = createHash('sha1').update(key + GUID).digest('base64');
      if (res.headers['sec-websocket-accept'] !== expect) return reject(new Error('bad Sec-WebSocket-Accept'));
      const frames: RawFrame[] = [];
      let rest: Buffer = Buffer.alloc(0);
      const waiters = new Set<() => void>();
      const feed = (chunk: Buffer): void => {
        const d = decodeServerFrames(Buffer.concat([rest, chunk]));
        rest = d.rest;
        for (const f of d.frames) frames.push({ opcode: f.opcode, payload: Buffer.from(f.payload) });
        for (const w of [...waiters]) w();
      };
      socket.on('data', feed);
      socket.on('error', () => undefined);
      if (head.length > 0) feed(head);
      resolve({
        frames,
        closeCode: () => {
          const c = frames.find((f) => f.opcode === 8);
          return c === undefined ? null : c.payload.length >= 2 ? c.payload.readUInt16BE(0) : 1005;
        },
        sendText: (text) => void socket.write(encodeClientFrame(1, Buffer.from(text, 'utf8'))),
        texts: () => frames.filter((f) => f.opcode === 1).map((f) => f.payload.toString('utf8')),
        until: (pred, ms) =>
          new Promise<boolean>((done) => {
            const check = (): void => {
              if (pred(frames)) {
                clearInterval(iv);
                clearTimeout(to);
                waiters.delete(check);
                done(true);
              }
            };
            const iv = setInterval(check, 20);
            const to = setTimeout(() => {
              clearInterval(iv);
              waiters.delete(check);
              done(pred(frames));
            }, ms);
            waiters.add(check);
            check();
          }),
        destroy: () => socket.destroy(),
      });
    });
    req.end();
  });
}
