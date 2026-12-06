/**
 * Signalling blob codec and the DTLS fingerprint set (ADR 0006, "Signalling blobs"; spec "Signalling").
 *
 * Origin: a blob is a `seal` output with `root = pairSecret`, `label` = the sender's direction, `ctx = pairCtx`,
 * header `01 51`, empty `extraAad`; the body is `u8(type) ‖ sessionId(16) ‖ u64(sentAt) ‖ u32(seq) ‖ UTF-8(payload)`.
 * Rationale: the codec holds every key and byte layout, so P4 never handles a key. Only the stateless checks live here.
 * Limits: the rules that need state (seen-set, live session, seq monotony, challenge window, daily offer limit,
 * probes, glare) belong to P4. A 300 s skew window is the only freshness proof of `openSignal`.
 */
import { ascii, be64, compareBytes, concat, equalBytes, readU32, u32, u64, u8, type Bytes } from './bytes.ts';
import { fail, guarded, guardedSync } from './errors.ts';
import { pairContext } from './presence.ts';
import { openSealed, sealDerand, seal } from './seal.ts';

export interface PairKeys {
  pairSecret: Bytes;
  fpSelf: Bytes;
  fpPeer: Bytes;
}
export interface SignalMessage {
  type: number;
  sessionId: Bytes; // 16
  sentAt: number;
  seq: number;
  payload: string;
}

export const MAX_SIGNAL_BLOB = 16_384;
export const MAX_SKEW_MS = 300_000;
const HEADER = Uint8Array.of(0x01, 0x51);
const FIXED = 29; // type 1 + sessionId 16 + sentAt 8 + seq 4
const NO_PAYLOAD = new Set([0x04, 0x05, 0x08, 0x09, 0x0a]);
const NO_SEQ = new Set([0x09, 0x0a]);
const DECODER = new TextDecoder('utf-8', { fatal: true });
const ENCODER = new TextEncoder();

export function isKnownSignalType(t: number): boolean {
  return (t >= 0x01 && t <= 0x0a) || (t >= 0x10 && t <= 0x1f);
}

/** `dir` is "signal low-high" if the sender's fingerprint is `min(fp_A, fp_B)`, else "signal high-low". */
function direction(senderFp: Bytes, receiverFp: Bytes): string {
  return compareBytes(senderFp, receiverFp) < 0 ? 'signal low-high' : 'signal high-low';
}

function checkKeys(keys: PairKeys): Bytes {
  if (keys.pairSecret.length !== 32 || keys.fpSelf.length !== 32 || keys.fpPeer.length !== 32) throw new RangeError('pair keys have the wrong length');
  if (equalBytes(keys.fpSelf, keys.fpPeer)) throw new RangeError('own and peer fingerprint must differ');
  return pairContext(keys.fpSelf, keys.fpPeer);
}

function encodeBody(msg: SignalMessage): Bytes {
  if (!isKnownSignalType(msg.type)) throw new RangeError('unknown signalling type');
  if (msg.sessionId.length !== 16) throw new RangeError('sessionId must be 16 bytes');
  if (!Number.isSafeInteger(msg.sentAt) || msg.sentAt < 0) throw new RangeError('sentAt must be a non-negative safe integer');
  if (!Number.isInteger(msg.seq) || msg.seq < 0 || msg.seq > 0xffffffff) throw new RangeError('seq must fit in u32');
  if (NO_PAYLOAD.has(msg.type) && msg.payload !== '') throw new RangeError('this type carries no payload');
  if (NO_SEQ.has(msg.type) && msg.seq !== 0) throw new RangeError('seq must be 0 for ping and pong');
  return concat(u8(msg.type), msg.sessionId, u64(msg.sentAt), u32(msg.seq), ENCODER.encode(msg.payload));
}

function checkSize(blob: Bytes): Bytes {
  if (blob.length > MAX_SIGNAL_BLOB) throw new RangeError('signalling blob longer than 16,384 bytes');
  return blob;
}

/** Derandomized form for tests and the layer C generator. */
export async function sealSignalDerand(keys: PairKeys, msg: SignalMessage, salt: Bytes): Promise<Bytes> {
  const ctx = checkKeys(keys);
  const body = encodeBody(msg);
  return checkSize(await sealDerand(keys.pairSecret, direction(keys.fpSelf, keys.fpPeer), ctx, HEADER, new Uint8Array(0), body, salt));
}

export async function sealSignal(keys: PairKeys, msg: SignalMessage): Promise<Bytes> {
  const ctx = checkKeys(keys);
  const body = encodeBody(msg);
  return checkSize(await seal(keys.pairSecret, direction(keys.fpSelf, keys.fpPeer), ctx, HEADER, new Uint8Array(0), body));
}

/** Decrypts under the peer's direction key and runs the stateless checks. Any failure is OnlineCryptoError. */
export async function openSignal(keys: PairKeys, blob: Bytes, now: number): Promise<SignalMessage> {
  const ctx = checkKeys(keys);
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError('now must be a non-negative safe integer');
  return guarded(async () => {
    if (blob.length < 79 || blob.length > MAX_SIGNAL_BLOB || blob[0] !== 0x01 || blob[1] !== 0x51) fail();
    const { body } = await openSealed(keys.pairSecret, direction(keys.fpPeer, keys.fpSelf), ctx, new Uint8Array(0), blob);
    if (body.length < FIXED) fail();
    const type = body[0]!;
    if (!isKnownSignalType(type)) fail();
    const sentAtBig = be64(body, 17);
    const seq = readU32(body, 25);
    if (NO_PAYLOAD.has(type) && body.length !== FIXED) fail();
    if (NO_SEQ.has(type) && seq !== 0) fail();
    const payload = DECODER.decode(body.subarray(FIXED)); // fatal: throws on invalid UTF-8
    if (sentAtBig > BigInt(Number.MAX_SAFE_INTEGER)) fail();
    const sentAt = Number(sentAtBig);
    if (Math.abs(now - sentAt) > MAX_SKEW_MS) fail();
    return { type, sessionId: body.slice(1, 17), sentAt, seq, payload };
  });
}

const FP_LINE = /^a=fingerprint:(\S+) ([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2})*)$/;
const DIGEST_LENGTH = new Map<string, number>([
  ['sha-256', 32],
  ['sha-384', 48],
  ['sha-512', 64],
]);

/**
 * Every `a=fingerprint:` line of the SDP (session and media level, RFC 8122): hash name lower-cased, digest decoded
 * from colon-separated hex (case-insensitive), duplicates removed, entries sorted bytewise, encoded as
 * `u8(n) ‖ entry_1 ‖ … ‖ entry_n`, `entry = u8(len(alg)) ‖ alg ‖ u8(len(digest)) ‖ digest`.
 */
export function dtlsFingerprintSet(sdp: string): Bytes {
  return guardedSync(() => {
    if (typeof sdp !== 'string') fail();
    const entries: Bytes[] = [];
    for (const raw of sdp.split(/\r\n|\n/)) {
      if (!raw.startsWith('a=fingerprint:')) continue;
      const m = FP_LINE.exec(raw);
      if (!m) fail();
      const alg = m[1]!.toLowerCase();
      const want = DIGEST_LENGTH.get(alg);
      if (want === undefined) fail();
      const digest = Uint8Array.from(m[2]!.split(':').map((h) => parseInt(h, 16)));
      if (digest.length !== want) fail();
      const algBytes = ascii(alg);
      entries.push(concat(u8(algBytes.length), algBytes, u8(digest.length), digest));
    }
    entries.sort(compareBytes);
    const unique = entries.filter((e, i) => i === 0 || compareBytes(entries[i - 1]!, e) !== 0);
    if (unique.length === 0 || unique.length > 255) fail();
    return concat(u8(unique.length), ...unique);
  });
}

