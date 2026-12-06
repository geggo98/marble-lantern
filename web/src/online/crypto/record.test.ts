/**
 * Record channel (spec criteria 37, 38; ADR "Records, limits and close").
 * Expected values: record layout, nonce `u8(dir) ‖ 00 00 00 ‖ u64(seq)`, AAD `01 17`, the limit 2^24 and the 24 h lifetime are the ADR's.
 * Hand-built records use Node.js `crypto` AES-256-GCM, an AES implementation independent of WebCrypto, so the nonce and AAD
 * rules are checked against a second AES, not against the channel's own output.
 * Limits: all tests use fixed keys; the key schedule that produces them is tested in handshake.test.ts.
 *
 * Coverage contribution: closes every branch of record.ts (each check of `open`, the limit branches, close handling, lifetime).
 */
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { concat, u64, type Bytes } from './bytes.ts';
import { RecordChannel, recordChannelAt, type CloseReason } from './record.ts';
import { expectOpaque, flipBit, pattern, same, toHex } from './testkit.ts';

const KEY_IR = pattern(32, 1);
const KEY_RI = pattern(32, 2);
const T0 = 1_000_000;
const LIMIT = 2 ** 24;
const mk = (role: 'initiator' | 'responder', sendSeq = 0, recvSeq = 0, openedAt = T0) => recordChannelAt({ keyIR: KEY_IR, keyRI: KEY_RI }, role, sendSeq, recvSeq, openedAt);
const pair = (iSend = 0, rRecv = 0, rSend = 0, iRecv = 0) => ({ i: mk('initiator', iSend, iRecv), r: mk('responder', rSend, rRecv) });

/** Record built by hand with Node.js AES-256-GCM: 01 17 ‖ ciphertext ‖ tag. */
function handRecord(key: Bytes, dir: 1 | 2, seq: number, inner: Bytes): Bytes {
  const nonce = concat(Uint8Array.of(dir, 0, 0, 0), u64(seq));
  const c = createCipheriv('aes-256-gcm', key, nonce);
  c.setAAD(Uint8Array.of(0x01, 0x17));
  const ct = Buffer.concat([c.update(inner), c.final()]);
  return concat(Uint8Array.of(0x01, 0x17), ct, c.getAuthTag());
}
function handOpen(key: Bytes, dir: 1 | 2, seq: number, record: Bytes): Bytes {
  const d = createDecipheriv('aes-256-gcm', key, concat(Uint8Array.of(dir, 0, 0, 0), u64(seq)));
  d.setAAD(record.subarray(0, 2));
  d.setAuthTag(record.subarray(record.length - 16));
  return new Uint8Array(Buffer.concat([d.update(record.subarray(2, record.length - 16)), d.final()]));
}
const body = (n: number, s = 0) => pattern(n, s);

describe('record format against an independent AES-256-GCM', () => {
  it('initiator records are key_IR with dir 1 and seq from 0; responder records are key_RI with dir 2', async () => {
    const { i, r } = pair();
    for (let s = 0; s < 3; s++) {
      expect(toHex(await i.seal(body(10, s), T0))).toBe(toHex(handRecord(KEY_IR, 1, s, concat(Uint8Array.of(1), body(10, s)))));
      expect(toHex(await r.seal(body(7, s), T0))).toBe(toHex(handRecord(KEY_RI, 2, s, concat(Uint8Array.of(1), body(7, s)))));
    }
  });
  it('the channel opens hand-built records of the other direction', async () => {
    const { i, r } = pair();
    expect(await r.open(handRecord(KEY_IR, 1, 0, concat(Uint8Array.of(1), body(5))), T0)).toEqual({ kind: 'app', body: body(5) });
    expect(await i.open(handRecord(KEY_RI, 2, 0, concat(Uint8Array.of(1), body(9))), T0)).toEqual({ kind: 'app', body: body(9) });
  });
  it('a sealed record decrypts with the independent AES to innerType 01 ‖ body, and the header is 01 17', async () => {
    const { i } = pair();
    const rec = await i.seal(body(4), T0);
    expect(rec[0]).toBe(1);
    expect(rec[1]).toBe(0x17);
    expect(toHex(handOpen(KEY_IR, 1, 0, rec))).toBe(toHex(concat(Uint8Array.of(1), body(4))));
  });
  it('overhead is 19 bytes; an empty body gives a 19-byte record; the largest body is 16,365 (record 16,384)', async () => {
    const { i, r } = pair();
    expect((await i.seal(new Uint8Array(0), T0)).length).toBe(19);
    expect((await i.seal(body(100), T0)).length).toBe(119);
    const big = await i.seal(body(16_365), T0);
    expect(big.length).toBe(16_384);
    await r.open(await mk('initiator').seal(new Uint8Array(0), T0), T0); // seq 0 for the fresh receiver
    const r2 = mk('responder', 0, 1);
    expect((await r2.open(big.length === 16_384 ? await mk('initiator', 1).seal(body(16_365), T0) : big, T0)).kind).toBe('app');
  });
  it('a body of 16,366 bytes is a RangeError and does not consume a counter', async () => {
    const { i, r } = pair();
    await expect(i.seal(body(16_366), T0)).rejects.toThrow(RangeError);
    expect(await r.open(await i.seal(body(3), T0), T0)).toEqual({ kind: 'app', body: body(3) }); // still seq 0
  });
});

describe('round trips and counters', () => {
  it('many records in both directions in order', async () => {
    const { i, r } = pair();
    for (let s = 0; s < 20; s++) {
      expect(await r.open(await i.seal(body(s + 1, s), T0), T0)).toEqual({ kind: 'app', body: body(s + 1, s) });
      expect(await i.open(await r.seal(body(s + 2, s), T0), T0)).toEqual({ kind: 'app', body: body(s + 2, s) });
    }
  });
  it('concurrent seal calls get distinct counters in call order', async () => {
    const { i, r } = pair();
    const recs = await Promise.all([i.seal(body(1, 1), T0), i.seal(body(1, 2), T0), i.seal(body(1, 3), T0)]);
    for (const [k, rec] of recs.entries()) expect(await r.open(rec, T0)).toEqual({ kind: 'app', body: body(1, k + 1) });
  });
  it('role is exposed; dataRecordsLeft counts down to the limit', async () => {
    const { i, r } = pair();
    expect([i.role, r.role]).toEqual(['initiator', 'responder']);
    expect(i.dataRecordsLeft).toBe(LIMIT - 1);
    await i.seal(body(1), T0);
    expect(i.dataRecordsLeft).toBe(LIMIT - 2);
    expect(mk('initiator', LIMIT - 1).dataRecordsLeft).toBe(0);
    expect(mk('initiator', LIMIT).dataRecordsLeft).toBe(0);
  });
  it('the same plaintext under different seq gives different records (no nonce reuse)', async () => {
    const { i } = pair();
    const a = await i.seal(body(8), T0);
    const b = await i.seal(body(8), T0);
    expect(same(a, b)).toBe(false);
  });
  it('the public constructor checks its inputs (caller errors)', () => {
    expect(() => new RecordChannel('initiator', pattern(31), KEY_RI, T0)).toThrow(RangeError);
    expect(() => new RecordChannel('initiator', KEY_IR, KEY_RI, -1)).toThrow(RangeError);
  });
});

describe('criterion 37: the receiver fails closed on', () => {
  it('a record sent twice (replay)', async () => {
    const { i, r } = pair();
    const rec = await i.seal(body(5), T0);
    await r.open(rec, T0);
    await expectOpaque(() => r.open(rec, T0));
  });
  it('a skipped record', async () => {
    const { i, r } = pair();
    await i.seal(body(1), T0);
    await expectOpaque(async () => r.open(await i.seal(body(2), T0), T0));
  });
  it('two records swapped', async () => {
    const { i, r } = pair();
    const a = await i.seal(body(1), T0);
    const b = await i.seal(body(2), T0);
    await expectOpaque(() => r.open(b, T0));
    const r2 = mk('responder');
    void a;
    await expect(r2.open(a, T0)).resolves.toBeDefined(); // control: the right order opens
  });
  it('a record reflected to its sender', async () => {
    const { i } = pair();
    await expectOpaque(async () => i.open(await i.seal(body(5), T0), T0));
    const r = mk('responder');
    await expectOpaque(async () => r.open(await r.seal(body(5), T0), T0));
  });
  it('a record from a channel with other keys', async () => {
    const other = recordChannelAt({ keyIR: pattern(32, 9), keyRI: KEY_RI }, 'initiator', 0, 0, T0);
    await expectOpaque(async () => mk('responder').open(await other.seal(body(2), T0), T0));
  });
  it('a changed header byte (version, type) and a flipped bit anywhere', async () => {
    const rec = await mk('initiator').seal(body(6), T0);
    for (const i of [0, 1, 2, 3, 10, rec.length - 1]) await expectOpaque(() => mk('responder').open(flipBit(rec, i), T0));
    expect((await mk('responder').open(rec, T0)).kind).toBe('app'); // control
  });
  it('a record of 16,385 bytes, of 18 bytes, and of 0 bytes; 19 and 16,384 are fine', async () => {
    const good = await mk('initiator').seal(body(1), T0);
    expect(good.length).toBe(20);
    await expectOpaque(() => mk('responder').open(new Uint8Array(16_385).fill(1), T0));
    await expectOpaque(() => mk('responder').open(good.subarray(0, 18), T0));
    await expectOpaque(() => mk('responder').open(new Uint8Array(0), T0));
    const nineteen = await mk('initiator').seal(new Uint8Array(0), T0);
    expect((await mk('responder').open(nineteen, T0)).kind).toBe('app');
    const max = await mk('initiator').seal(body(16_365), T0);
    expect((await mk('responder').open(max, T0)).kind).toBe('app');
  });
  it('a record of 16,385 bytes that is validly encrypted is rejected by the length check', async () => {
    const rec = handRecord(KEY_IR, 1, 0, concat(Uint8Array.of(1), body(16_366)));
    expect(rec.length).toBe(16_385);
    await expectOpaque(() => mk('responder').open(rec, T0));
    const ok = handRecord(KEY_IR, 1, 0, concat(Uint8Array.of(1), body(16_365)));
    expect(ok.length).toBe(16_384);
    expect((await mk('responder').open(ok, T0)).kind).toBe('app');
  });
  it('an unknown inner type (0x00, 0x03)', async () => {
    for (const t of [0, 3]) await expectOpaque(() => mk('responder').open(handRecord(KEY_IR, 1, 0, Uint8Array.of(t, 1, 2)), T0));
  });
  it('a close body that is not exactly one byte from 0 to 3', async () => {
    for (const inner of [Uint8Array.of(2), Uint8Array.of(2, 4), Uint8Array.of(2, 0, 0), Uint8Array.of(2, 255)]) await expectOpaque(() => mk('responder').open(handRecord(KEY_IR, 1, 0, inner), T0));
    for (const reason of [0, 1, 2, 3] as CloseReason[]) expect(await mk('responder').open(handRecord(KEY_IR, 1, 0, Uint8Array.of(2, reason)), T0)).toEqual({ kind: 'close', reason });
  });
  it('a data record at seq 2^24 - 1 (hand-built), a close with another reason there; a close with reason 1 is accepted', async () => {
    const at = LIMIT - 1;
    await expectOpaque(() => mk('responder', 0, at).open(handRecord(KEY_IR, 1, at, concat(Uint8Array.of(1), body(3))), T0));
    await expectOpaque(() => mk('responder', 0, at).open(handRecord(KEY_IR, 1, at, Uint8Array.of(2, 0)), T0));
    await expectOpaque(() => mk('responder', 0, at).open(handRecord(KEY_IR, 1, at, Uint8Array.of(2, 3)), T0));
    expect(await mk('responder', 0, at).open(handRecord(KEY_IR, 1, at, Uint8Array.of(2, 1)), T0)).toEqual({ kind: 'close', reason: 1 });
    // control: a data record one below the limit is fine
    expect((await mk('responder', 0, at - 1).open(handRecord(KEY_IR, 1, at - 1, concat(Uint8Array.of(1), body(3))), T0)).kind).toBe('app');
  });
  it('any record at seq 2^24, even one that is validly encrypted', async () => {
    await expectOpaque(() => mk('responder', 0, LIMIT).open(handRecord(KEY_IR, 1, LIMIT, Uint8Array.of(2, 1)), T0));
    await expectOpaque(() => mk('responder', 0, LIMIT).open(handRecord(KEY_IR, 1, LIMIT, concat(Uint8Array.of(1), body(2))), T0));
  });
  it('the receiver counter passes the limit by one step only through a close: after the close at 2^24 - 1 any record fails', async () => {
    const at = LIMIT - 1;
    const r = mk('responder', 0, at);
    await r.open(handRecord(KEY_IR, 1, at, Uint8Array.of(2, 1)), T0);
    await expectOpaque(() => r.open(handRecord(KEY_IR, 1, LIMIT, Uint8Array.of(2, 1)), T0));
  });
  it('any record after a close (received), and any call except destroy after a close (sent)', async () => {
    const { i, r } = pair();
    await r.open(await i.sealClose(0, T0), T0);
    await expectOpaque(async () => r.open(handRecord(KEY_IR, 1, 1, concat(Uint8Array.of(1), body(2))), T0));
    await expectOpaque(() => i.seal(body(1), T0));
    await expectOpaque(() => i.sealClose(0, T0));
    await expectOpaque(() => i.open(handRecord(KEY_RI, 2, 0, concat(Uint8Array.of(1), body(2))), T0));
    expect(() => i.destroy()).not.toThrow();
  });
  it('a failed open kills the channel: the next valid record fails too', async () => {
    const { i, r } = pair();
    const good = await i.seal(body(5), T0);
    await expectOpaque(() => r.open(flipBit(good, 5), T0));
    await expectOpaque(() => r.open(good, T0));
    await expectOpaque(() => r.seal(body(1), T0));
    await expectOpaque(() => r.sealClose(0, T0));
  });
});

describe('criterion 37: limits and close on the sending side', () => {
  it('seal at the data limit (seq 2^24 - 1) throws RangeError; the close with reason 1 can be sent and is accepted', async () => {
    const at = LIMIT - 1;
    const i = mk('initiator', at);
    await expect(i.seal(body(1), T0)).rejects.toThrow(RangeError);
    const rec = await i.sealClose(1, T0);
    expect(toHex(rec)).toBe(toHex(handRecord(KEY_IR, 1, at, Uint8Array.of(2, 1))));
    expect(await mk('responder', 0, at).open(rec, T0)).toEqual({ kind: 'close', reason: 1 });
  });
  it('seal one below the limit works and leaves exactly the close', async () => {
    const i = mk('initiator', LIMIT - 2);
    expect(i.dataRecordsLeft).toBe(1);
    await i.seal(body(1), T0);
    expect(i.dataRecordsLeft).toBe(0);
    await expect(i.seal(body(1), T0)).rejects.toThrow(RangeError);
  });
  it('a close with another reason at the limit, and any send past the limit, is a RangeError', async () => {
    await expect(mk('initiator', LIMIT - 1).sealClose(0, T0)).rejects.toThrow(RangeError);
    await expect(mk('initiator', LIMIT).sealClose(1, T0)).rejects.toThrow(RangeError);
    await expect(mk('initiator', LIMIT).seal(body(1), T0)).rejects.toThrow(RangeError);
    await expect(mk('initiator').sealClose(4 as CloseReason, T0)).rejects.toThrow(RangeError);
  });
  it('close records of every reason round trip and use the same nonce/AAD rules (hand-opened with the independent AES)', async () => {
    for (const reason of [0, 1, 2, 3] as CloseReason[]) {
      const i = mk('initiator');
      const rec = await i.sealClose(reason, T0);
      expect(rec.length).toBe(19 + 1);
      expect(toHex(handOpen(KEY_IR, 1, 0, rec))).toBe(toHex(Uint8Array.of(2, reason)));
      expect(await mk('responder').open(rec, T0)).toEqual({ kind: 'close', reason });
    }
  });
});

describe('criterion 37: lifetime of 24 hours', () => {
  const END = T0 + 86_400_000;
  it('seal and open work at exactly openedAt + 86,400,000 and fail 1 ms later', async () => {
    const { i, r } = pair();
    expect((await r.open(await i.seal(body(2), END), END)).kind).toBe('app');
    await expectOpaque(() => i.seal(body(2), END + 1));
    const r2 = mk('responder');
    const rec = await mk('initiator').seal(body(2), T0);
    await expectOpaque(() => r2.open(rec, END + 1));
  });
  it('a seal that failed on the lifetime did not consume a counter and did not kill the channel: the close with reason 2 follows', async () => {
    const { i, r } = pair();
    await expectOpaque(() => i.seal(body(1), END + 1));
    const close = await i.sealClose(2, END + 1);
    expect(toHex(close)).toBe(toHex(handRecord(KEY_IR, 1, 0, Uint8Array.of(2, 2)))); // seq 0: nothing was consumed
    expect(await r.open(close, END)).toEqual({ kind: 'close', reason: 2 });
  });
  it('open past the lifetime kills the channel', async () => {
    const { i, r } = pair();
    const rec = await i.seal(body(1), T0);
    await expectOpaque(() => r.open(rec, END + 1));
    await expectOpaque(() => r.open(rec, T0));
  });
});

describe('destroy', () => {
  it('after destroy every call throws OnlineCryptoError', async () => {
    const { i, r } = pair();
    const rec = await i.seal(body(1), T0);
    r.destroy();
    await expectOpaque(() => r.open(rec, T0));
    await expectOpaque(() => r.seal(body(1), T0));
    await expectOpaque(() => r.sealClose(0, T0));
    expect(() => r.destroy()).not.toThrow();
  });
});

/**
 * Concurrent calls (review finding: `open` and `seal` re-check no state after their first await).
 * Source: ADR 0006 "Records" ("A replayed, dropped or reordered record fails", "A receiver MUST fail on any record after it")
 * and spec criteria 37 and 38; the spec's concurrency model lets calls start without awaiting the previous one (`seal` reserves
 * its seq before the first await). Oracle: no record may be delivered after a failure or a close, however the calls interleave.
 * Coverage contribution: none new (regression pin on covered branches of `open` and `#encrypt`).
 */
describe('concurrent calls without awaiting in between', () => {
  const settle = <T>(p: Promise<T>) => p.then((v) => ({ ok: true as const, v }), (e: unknown) => ({ ok: false as const, e }));
  it('a bad record n and the genuine record n+1, opened at once: n+1 is not delivered', async () => {
    const { i, r } = pair();
    const n = await i.seal(body(3, 1), T0);
    const n1 = await i.seal(body(3, 2), T0);
    const [a, b] = await Promise.all([settle(r.open(flipBit(n, 5), T0)), settle(r.open(n1, T0))]);
    expect(a.ok).toBe(false);
    expect(b.ok).toBe(false);
  });
  it('the same with warm keys', async () => {
    const { i, r } = pair();
    await r.open(await i.seal(body(1), T0), T0); // caches the CryptoKeys
    const n = await i.seal(body(3, 1), T0);
    const n1 = await i.seal(body(3, 2), T0);
    const [a, b] = await Promise.all([settle(r.open(flipBit(n, 5), T0)), settle(r.open(n1, T0))]);
    expect(a.ok).toBe(false);
    expect(b.ok).toBe(false);
  });
  it('a close record and a data record opened at once: the data record is not delivered', async () => {
    const { i, r } = pair();
    const close = await i.sealClose(3, T0);
    const data = handRecord(KEY_IR, 1, 1, concat(Uint8Array.of(1), body(4)));
    const [a, b] = await Promise.all([settle(r.open(close, T0)), settle(r.open(data, T0))]);
    expect(a).toEqual({ ok: true, v: { kind: 'close', reason: 3 } });
    expect(b.ok).toBe(false);
  });
  it('a seal in flight when destroy runs returns no record', async () => {
    const { i } = pair();
    await i.seal(body(1), T0); // warm keys
    const p = settle(i.seal(body(2), T0));
    i.destroy();
    expect((await p).ok).toBe(false);
  });
});
