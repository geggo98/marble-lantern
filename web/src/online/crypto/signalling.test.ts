/**
 * Signalling blob codec and DTLS fingerprint set (spec criteria 21 (structure), 30, 32, 38; ADR "Signalling blobs").
 * Expected values: sizes ("79 + payload", at most 16,384), the type table, the 300,000 ms window and the encoding of the
 * fingerprint set are the ADR's. Rejection cases are crafted by sealing a modified body under the right keys with `sealDerand`,
 * so that the AEAD layer passes and the stateless check under test is the one that fires; each has a control that is accepted.
 *
 * Coverage contribution: closes every branch of signalling.ts (header, length, AEAD, type, payload rules, UTF-8, skew; SDP parsing).
 */
import { describe, expect, it } from 'vitest';
import { ascii, compareBytes, concat, u32, u64, u8, type Bytes } from './bytes.ts';
import { dtlsFingerprintSet, isKnownSignalType, openSignal, sealSignal, sealSignalDerand, type PairKeys, type SignalMessage } from './signalling.ts';
import { pairContext } from './presence.ts';
import { sealDerand } from './seal.ts';
import { expectOpaque, flipBit, hex, oracleSeal, pattern, same, testIdentity, toHex } from './testkit.ts';

const idA = testIdentity(1);
const idB = testIdentity(2);
const secret = pattern(32, 60);
const keysA: PairKeys = { pairSecret: secret, fpSelf: idA.fp, fpPeer: idB.fp };
const keysB: PairKeys = { pairSecret: secret, fpSelf: idB.fp, fpPeer: idA.fp };
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const SID = pattern(16, 90);
const HDR = Uint8Array.of(0x01, 0x51);
const msg = (over: Partial<SignalMessage> = {}): SignalMessage => ({ type: 0x01, sessionId: SID, sentAt: NOW, seq: 0, payload: 'v=0', ...over });

/** Direction label of the sender, by the ADR rule (min fingerprint sends "signal low-high"). */
const dirOf = (senderFp: Bytes, otherFp: Bytes) => (compareBytes(senderFp, otherFp) < 0 ? 'signal low-high' : 'signal high-low');
/** A blob that A "sent", built by hand from a raw body. */
const rawFromA = (body: Bytes, salt = pattern(32, 1)) => sealDerand(secret, dirOf(idA.fp, idB.fp), pairContext(idA.fp, idB.fp), HDR, new Uint8Array(0), body, salt);
const bodyOf = (type: number, seq: number, payload: Bytes, sentAt = NOW) => concat(u8(type), SID, u64(sentAt), u32(seq), payload);

describe('seal and open of every type', () => {
  const types: [number, string, number][] = [
    [0x01, 'v=0\r\n', 5], [0x02, 'v=0\r\n', 7], [0x03, '{"candidate":"x"}', 3], [0x04, '', 0], [0x05, '', 9], [0x06, 'sdp', 2], [0x07, 'sdp', 4], [0x08, '', 1], [0x09, '', 0], [0x0a, '', 0], [0x10, 'challenge', 8], [0x1f, 'x', 1],
  ];
  it.each(types)('type 0x%s round trip (payload %j, seq %i)', async (type, payload, seq) => {
    const m = msg({ type, payload, seq });
    const blob = await sealSignal(keysA, m);
    expect(blob[0]).toBe(1);
    expect(blob[1]).toBe(0x51);
    expect(blob.length).toBe(79 + new TextEncoder().encode(payload).length);
    expect(await openSignal(keysB, blob, NOW)).toEqual(m);
  });
  it('a ping or a pong is exactly 79 bytes (ADR "Sizes at a glance")', async () => {
    expect((await sealSignal(keysA, msg({ type: 0x09, payload: '' }))).length).toBe(79);
    expect((await sealSignal(keysA, msg({ type: 0x0a, payload: '' }))).length).toBe(79);
  });
  it('payload is UTF-8: multi-byte characters survive', async () => {
    const m = msg({ payload: 'Grüße 日本 🎲' });
    expect(await openSignal(keysB, await sealSignal(keysA, m), NOW)).toEqual(m);
  });
  it('sealSignalDerand is a function of the salt; the production form draws a new salt every time', async () => {
    const a = await sealSignalDerand(keysA, msg(), pattern(32, 1));
    const b = await sealSignalDerand(keysA, msg(), pattern(32, 1));
    expect(same(a, b)).toBe(true);
    expect(same(await sealSignal(keysA, msg()), await sealSignal(keysA, msg()))).toBe(false);
  });
  it('the blob equals the hand-built layout: header 01 51 ‖ salt ‖ AEAD under the sender direction key', async () => {
    const salt = pattern(32, 5);
    const byLib = await sealSignalDerand(keysA, msg({ payload: 'abc' }), salt);
    const byHand = await rawFromA(bodyOf(0x01, 0, ascii('abc')), salt);
    expect(toHex(byLib)).toBe(toHex(byHand));
  });
  it('sealSignal is deterministic in the direction rule: the sender with the smaller fingerprint uses "signal low-high"', async () => {
    const blob = await rawFromA(bodyOf(0x01, 0, ascii('x')));
    expect(await openSignal(keysB, blob, NOW)).toBeDefined();
  });
});

describe('direction labels against hand-built blobs (ADR "Pair keys and presence tokens", signalling key row)', () => {
  // Source: the label is the literal "signal low-high" for the sender with min(fp_A, fp_B), else "signal high-low"; the ctx is pairCtx.
  // Oracle: oracleSeal (node:crypto) with the label written out as a literal, so a typo in either label of the module fails here.
  // Coverage contribution: none new (regression pin on the direction branch of signalling.ts).
  const low = compareBytes(idA.fp, idB.fp) < 0 ? idA : idB;
  const high = low === idA ? idB : idA;
  it('the two test identities give one low and one high fingerprint', () => {
    expect(compareBytes(low.fp, high.fp)).toBeLessThan(0);
  });
  it.each([
    ['low to high', 'signal low-high', true],
    ['high to low', 'signal high-low', false],
  ] as const)('a blob from the %s sender equals the hand-built blob under label %j and opens at the receiver', async (_n, label, fromLow) => {
    const sender = fromLow ? low : high;
    const receiver = fromLow ? high : low;
    const ks: PairKeys = { pairSecret: secret, fpSelf: sender.fp, fpPeer: receiver.fp };
    const kr: PairKeys = { pairSecret: secret, fpSelf: receiver.fp, fpPeer: sender.fp };
    const salt = pattern(32, 8);
    const byHand = oracleSeal(secret, label, concat(low.fp, high.fp), HDR, new Uint8Array(0), bodyOf(0x01, 0, ascii('abc')), salt);
    expect(toHex(await sealSignalDerand(ks, msg({ payload: 'abc' }), salt))).toBe(toHex(byHand));
    expect(await openSignal(kr, byHand, NOW)).toEqual(msg({ payload: 'abc' }));
  });
});

describe('criterion 30: openSignal rejects', () => {
  it('an own blob reflected back (own direction key)', async () => {
    await expectOpaque(async () => openSignal(keysA, await sealSignal(keysA, msg()), NOW));
    await expectOpaque(async () => openSignal(keysB, await sealSignal(keysB, msg()), NOW));
  });
  it('sentAt at +-300,000 ms accepted and +-300,001 ms rejected', async () => {
    for (const [delta, ok] of [[300_000, true], [-300_000, true], [300_001, false], [-300_001, false], [0, true]] as const) {
      const blob = await sealSignal(keysA, msg({ sentAt: NOW + delta }));
      if (ok) expect((await openSignal(keysB, blob, NOW)).sentAt).toBe(NOW + delta);
      else await expectOpaque(() => openSignal(keysB, blob, NOW));
    }
  });
  it('a blob of another pair: another pairSecret, another peer fingerprint, swapped own fingerprint', async () => {
    const blob = await sealSignal(keysA, msg());
    await expectOpaque(() => openSignal({ ...keysB, pairSecret: pattern(32, 61) }, blob, NOW));
    await expectOpaque(() => openSignal({ ...keysB, fpPeer: testIdentity(3).fp }, blob, NOW));
    await expectOpaque(() => openSignal({ ...keysB, fpSelf: testIdentity(3).fp }, blob, NOW));
  });
  it('an unknown type (0x00, 0x0B..0x0F, 0x20, 0xFF)', async () => {
    expect((await openSignal(keysB, await rawFromA(bodyOf(0x01, 0, new Uint8Array(0))), NOW)).type).toBe(1); // control
    for (const t of [0x00, 0x0b, 0x0f, 0x20, 0xff]) await expectOpaque(async () => openSignal(keysB, await rawFromA(bodyOf(t, 0, new Uint8Array(0))), NOW));
  });
  it('a payload on a type that forbids it (0x04, 0x05, 0x08, 0x09, 0x0A)', async () => {
    for (const t of [0x04, 0x05, 0x08, 0x09, 0x0a]) {
      expect((await openSignal(keysB, await rawFromA(bodyOf(t, 0, new Uint8Array(0))), NOW)).type).toBe(t); // control
      await expectOpaque(async () => openSignal(keysB, await rawFromA(bodyOf(t, 0, ascii('x'))), NOW));
    }
  });
  it('a non-zero seq on 0x09 or 0x0A; a non-zero seq on other types is fine here (state belongs to P4)', async () => {
    for (const t of [0x09, 0x0a]) await expectOpaque(async () => openSignal(keysB, await rawFromA(bodyOf(t, 1, new Uint8Array(0))), NOW));
    expect((await openSignal(keysB, await rawFromA(bodyOf(0x03, 4_000_000_000, ascii('{}'))), NOW)).seq).toBe(4_000_000_000);
  });
  it('invalid UTF-8 in the payload (fatal decoding)', async () => {
    await expectOpaque(async () => openSignal(keysB, await rawFromA(bodyOf(0x01, 0, Uint8Array.of(0xff, 0xfe))), NOW));
    await expectOpaque(async () => openSignal(keysB, await rawFromA(bodyOf(0x01, 0, Uint8Array.of(0xc3))), NOW)); // truncated sequence
    await expectOpaque(async () => openSignal(keysB, await rawFromA(bodyOf(0x01, 0, Uint8Array.of(0xed, 0xa0, 0x80))), NOW)); // a lone surrogate
  });
  it('a body shorter than 29 bytes (sealed validly)', async () => {
    await expectOpaque(async () => openSignal(keysB, await rawFromA(bodyOf(0x01, 0, new Uint8Array(0)).subarray(0, 28)), NOW));
  });
  it('a sentAt above Number.MAX_SAFE_INTEGER', async () => {
    await expectOpaque(async () => openSignal(keysB, await rawFromA(concat(u8(1), SID, u64(2n ** 63n), u32(0))), NOW));
  });
  it('the blob length: 78 bytes (below the minimum), 16,384 accepted, 16,385 rejected', async () => {
    const good = await sealSignal(keysA, msg({ payload: '' }));
    expect(good.length).toBe(79);
    await expectOpaque(() => openSignal(keysB, good.subarray(0, 78), NOW));
    // the largest payload: 16,305 bytes gives a blob of 16,384
    const big = await sealSignal(keysA, msg({ payload: 'a'.repeat(16_305) }));
    expect(big.length).toBe(16_384);
    expect((await openSignal(keysB, big, NOW)).payload.length).toBe(16_305);
    const over = await rawFromA(bodyOf(0x01, 0, ascii('a'.repeat(16_306))));
    expect(over.length).toBe(16_385);
    await expectOpaque(() => openSignal(keysB, over, NOW));
  });
  it('a wrong header (version, kind) and a flipped bit in every region', async () => {
    const blob = await sealSignal(keysA, msg());
    for (const i of [0, 1, 2, 33, 34, 40, blob.length - 1]) await expectOpaque(() => openSignal(keysB, flipBit(blob, i), NOW));
    await expectOpaque(() => openSignal(keysB, blob.subarray(0, blob.length - 1), NOW));
    await expectOpaque(() => openSignal(keysB, concat(blob, new Uint8Array(1)), NOW));
  });
  it('a blob sealed under a header of another kind is rejected even if the AEAD would pass', async () => {
    const wrong = await sealDerand(secret, dirOf(idA.fp, idB.fp), pairContext(idA.fp, idB.fp), Uint8Array.of(0x01, 0x52), new Uint8Array(0), bodyOf(1, 0, ascii('x')), pattern(32, 2));
    await expectOpaque(() => openSignal(keysB, wrong, NOW));
  });
  it('local-input errors: bad keys and bad now are RangeError', async () => {
    const blob = await sealSignal(keysA, msg());
    await expect(openSignal({ ...keysB, pairSecret: pattern(31) }, blob, NOW)).rejects.toThrow(RangeError);
    await expect(openSignal(keysB, blob, -1)).rejects.toThrow(RangeError);
    await expect(openSignal({ ...keysB, fpPeer: idB.fp }, blob, NOW)).rejects.toThrow(RangeError); // own fp equals peer fp
  });
});

describe('sealSignal caller errors', () => {
  it('an unknown type, a payload where the type forbids it, a non-zero seq for 0x09 and 0x0A, a bad sessionId, a bad sentAt or seq', async () => {
    await expect(sealSignal(keysA, msg({ type: 0x0b }))).rejects.toThrow(RangeError);
    await expect(sealSignal(keysA, msg({ type: 0x20 }))).rejects.toThrow(RangeError);
    await expect(sealSignal(keysA, msg({ type: 0x04, payload: 'x' }))).rejects.toThrow(RangeError);
    await expect(sealSignal(keysA, msg({ type: 0x09, payload: '', seq: 1 }))).rejects.toThrow(RangeError);
    await expect(sealSignal(keysA, msg({ type: 0x0a, payload: '', seq: 1 }))).rejects.toThrow(RangeError);
    await expect(sealSignal(keysA, msg({ sessionId: pattern(15) }))).rejects.toThrow(RangeError);
    await expect(sealSignal(keysA, msg({ sentAt: -1 }))).rejects.toThrow(RangeError);
    await expect(sealSignal(keysA, msg({ seq: 2 ** 32 }))).rejects.toThrow(RangeError);
    await expect(sealSignal(keysA, msg({ seq: 1.5 }))).rejects.toThrow(RangeError);
    await expect(sealSignal({ ...keysA, pairSecret: pattern(31) }, msg())).rejects.toThrow(RangeError);
  });
  it('a blob above 16,384 bytes (payload of 16,306 bytes) is a RangeError; 16,305 is accepted', async () => {
    await expect(sealSignal(keysA, msg({ payload: 'a'.repeat(16_306) }))).rejects.toThrow(RangeError);
    await expect(sealSignal(keysA, msg({ payload: 'a'.repeat(16_305) }))).resolves.toHaveLength(16_384);
  });
  it('type classification: 0x01-0x0A and 0x10-0x1F only', () => {
    const known = Array.from({ length: 256 }, (_, i) => i).filter(isKnownSignalType);
    expect(known).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31]);
  });
});

// ------------------------------------------------------------------------------------------------ DTLS

const D32 = Array.from({ length: 32 }, (_, i) => i);
const colon = (bytes: number[], upper = false) => bytes.map((b) => (upper ? b.toString(16).toUpperCase() : b.toString(16)).padStart(2, '0')).join(':');
const line = (alg: string, bytes: number[], upper = true) => `a=fingerprint:${alg} ${colon(bytes, upper)}`;
const entry = (alg: string, bytes: number[]) => concat(u8(alg.length), ascii(alg), u8(bytes.length), Uint8Array.from(bytes));

describe('criterion 32: dtlsFingerprintSet', () => {
  const sdp = (...lines: string[]) => ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', ...lines, 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', ''].join('\r\n');
  it('a single sha-256 line gives u8(1) ‖ u8(7) ‖ "sha-256" ‖ u8(32) ‖ digest (hand-built)', () => {
    expect(toHex(dtlsFingerprintSet(sdp(line('sha-256', D32))))).toBe(toHex(concat(u8(1), entry('sha-256', D32))));
  });
  it('the hash name is lower-cased, the digest hex is case-insensitive', () => {
    const a = dtlsFingerprintSet(sdp(line('SHA-256', D32, true)));
    const b = dtlsFingerprintSet(sdp(line('sha-256', D32, false)));
    expect(same(a, b)).toBe(true);
  });
  it('the same bytes for lines in another order and with duplicates (session and media level)', () => {
    const d2 = D32.map((x) => 255 - x);
    const one = dtlsFingerprintSet(sdp(line('sha-256', D32), line('sha-256', d2)));
    const two = dtlsFingerprintSet(sdp(line('sha-256', d2), line('sha-256', D32), line('sha-256', D32)));
    expect(same(one, two)).toBe(true);
    expect(one[0]).toBe(2);
    const media = ['v=0', 's=-', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', line('sha-256', d2), line('sha-256', D32)].join('\n');
    expect(same(dtlsFingerprintSet(media), one)).toBe(true); // media level, LF line ends
  });
  it('entries are sorted bytewise ascending', () => {
    const lo = Array(32).fill(1);
    const hi = Array(32).fill(2);
    expect(toHex(dtlsFingerprintSet(sdp(line('sha-256', hi), line('sha-256', lo))))).toBe(toHex(concat(u8(2), entry('sha-256', lo), entry('sha-256', hi))));
  });
  it('sha-384 and sha-512 are accepted with 48 and 64 byte digests; sorting puts the shorter algorithm name first', () => {
    const d48 = Array(48).fill(7);
    const d64 = Array(64).fill(9);
    expect(toHex(dtlsFingerprintSet(sdp(line('sha-512', d64), line('sha-384', d48))))).toBe(toHex(concat(u8(2), entry('sha-384', d48), entry('sha-512', d64))));
  });
  it('rejects an SDP without a fingerprint line', () => {
    expect(() => dtlsFingerprintSet(sdp())).toThrow(Error);
    return expectOpaque(() => dtlsFingerprintSet(sdp()));
  });
  it('rejects sha-1 (even with a 20-byte digest), md5 and unknown names', async () => {
    await expectOpaque(() => dtlsFingerprintSet(sdp(line('sha-1', Array(20).fill(3)))));
    await expectOpaque(() => dtlsFingerprintSet(sdp(line('md5', Array(16).fill(3)))));
    await expectOpaque(() => dtlsFingerprintSet(sdp(line('constructor', D32))));
    await expectOpaque(() => dtlsFingerprintSet(sdp(line('sha-224', Array(28).fill(3)))));
  });
  it('rejects a digest of the wrong length: 31 or 33 bytes for sha-256, 32 for sha-384, 48 for sha-512', async () => {
    await expectOpaque(() => dtlsFingerprintSet(sdp(line('sha-256', D32.slice(1)))));
    await expectOpaque(() => dtlsFingerprintSet(sdp(line('sha-256', [...D32, 0]))));
    await expectOpaque(() => dtlsFingerprintSet(sdp(line('sha-384', D32))));
    await expectOpaque(() => dtlsFingerprintSet(sdp(line('sha-512', Array(48).fill(1)))));
  });
  it('rejects a malformed line: bad hex, missing colons, no space, trailing text, empty digest', async () => {
    for (const bad of ['a=fingerprint:sha-256 ZZ:' + colon(D32.slice(1)), 'a=fingerprint:sha-256 ' + D32.map((b) => b.toString(16).padStart(2, '0')).join(''), 'a=fingerprint:sha-256' + colon(D32), 'a=fingerprint:sha-256 ' + colon(D32) + ' x', 'a=fingerprint:sha-256 ', 'a=fingerprint:sha-256  ' + colon(D32)])
      await expectOpaque(() => dtlsFingerprintSet(sdp(bad)));
  });
  it('a bad line fails the whole set even if another line is good', async () => {
    await expectOpaque(() => dtlsFingerprintSet(sdp(line('sha-256', D32), line('sha-1', Array(20).fill(3)))));
  });
  it('lines that merely contain "fingerprint" elsewhere are ignored', () => {
    expect(dtlsFingerprintSet(sdp(line('sha-256', D32), 'a=x-fingerprint:sha-1 00', 'a=ice-ufrag:fingerprint'))[0]).toBe(1);
  });
  it('a non-string argument fails opaquely', async () => {
    await expectOpaque(() => dtlsFingerprintSet(undefined as unknown as string));
  });
  it('a changed DTLS set changes the encoding (the input of T0)', () => {
    expect(same(dtlsFingerprintSet(sdp(line('sha-256', D32))), dtlsFingerprintSet(sdp(line('sha-256', D32.map((x, i) => (i === 31 ? 99 : x))))))).toBe(false);
    void hex;
  });
});
