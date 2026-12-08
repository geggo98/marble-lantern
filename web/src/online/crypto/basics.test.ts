/**
 * Identity, bundle, invite, error class, worked examples and sizes
 * (spec criteria 12 to 16, 23, 38 (error shape), 43, 44).
 * Expected values: the worked examples are derived by hand in the ADR ("Conventions", "SAS", "Terms"); sizes are
 * the ADR table "Sizes at a glance"; the strict parser cases are the ADR list "Negative tests, Invite parser".
 *
 * Coverage contribution: closes the branches of bytes.ts (base64url, integer encoders), invite.ts, identity.ts and errors.ts.
 */
import { createHash, hkdfSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ascii, b64urlDecodeStrict, b64urlEncode, be64, compareBytes, concat, u16, u32, u64, u8 } from './bytes.ts';
import { OnlineCryptoError, fail, guarded } from './errors.ts';
import { BUNDLE_LENGTH, IDENTITY_LENGTH, encodeBundle, fingerprint, generateIdentity, generateIdentityDerand, loadIdentity, parseBundle, pinBundle, serialiseIdentity } from './identity.ts';
import { capVerifier, encodeInvite, inviteLink, mailboxId, parseInvite } from './invite.ts';
import { PREFIX, info, kdf, sha256 } from './primitives.ts';
import { sasCodes } from './pairing.ts';
import { utcDay } from './presence.ts';
import { expectOpaque, filled, flipBit, hex, pattern, same, testIdentity, toHex } from './testkit.ts';
import * as pkg from './index.ts';

describe('criterion 12: Info worked example', () => {
  it('info("presence", c, 16) with a 68-byte c is 00 10 ‖ 21 ‖ "marble-lantern/online/v1/presence" ‖ 44 ‖ c, 105 bytes', () => {
    const c = pattern(68, 1);
    const expected = concat(hex('0010'), hex('21'), ascii('marble-lantern/online/v1/presence'), hex('44'), c);
    expect(expected.length).toBe(105);
    expect(toHex(info('presence', c, 16))).toBe(toHex(expected));
  });
  it('PREFIX is the 25-byte string of the ADR', () => {
    expect(new TextDecoder().decode(PREFIX)).toBe('marble-lantern/online/v1/');
    expect(PREFIX.length).toBe(25);
  });
  it('label above 230 bytes and ctx above 255 bytes are caller errors; 230 and 255 are accepted', () => {
    expect(() => info('x'.repeat(231), new Uint8Array(0), 1)).toThrow(RangeError);
    expect(() => info('x', new Uint8Array(256), 1)).toThrow(RangeError);
    expect(info('x'.repeat(230), new Uint8Array(255), 1).length).toBe(2 + 1 + 25 + 230 + 1 + 255);
  });
  it('kdf agrees with the HKDF of Node.js (an implementation independent of WebCrypto in the browser) for the same info bytes', async () => {
    const ikm = pattern(32, 3);
    const salt = pattern(64, 9);
    const ctx = pattern(20, 5);
    const expected = new Uint8Array(hkdfSync('sha512', ikm, salt, info('some label', ctx, 77), 77));
    expect(toHex(await kdf(ikm, salt, 'some label', ctx, 77))).toBe(toHex(expected));
    // empty salt: RFC 5869 treats it as 64 zero bytes
    const empty = new Uint8Array(hkdfSync('sha512', ikm, new Uint8Array(0), info('l', ctx, 16), 16));
    expect(toHex(await kdf(ikm, new Uint8Array(0), 'l', ctx, 16))).toBe(toHex(empty));
  });
});

describe('criterion 13: SAS worked example (both slices of the MAC)', () => {
  const zeros = (n: number) => new Uint8Array(n);
  it('a MAC whose bytes 0 to 7 are FF gives sas_A = 551615; a MAC whose bytes 8 to 15 are FF gives sas_B = 551615', () => {
    // be64(FF..FF) = 18,446,744,073,709,551,615; mod 1,000,000 = 551,615 (derived by hand in the ADR, "SAS")
    expect(sasCodes(concat(filled(8, 0xff), zeros(56))).sasA).toBe('551615');
    expect(sasCodes(concat(zeros(8), filled(8, 0xff), zeros(48))).sasB).toBe('551615');
  });
  it('the two slices are independent: FF in one slice leaves the other code 000000', () => {
    expect(sasCodes(concat(filled(8, 0xff), zeros(56))).sasB).toBe('000000');
    expect(sasCodes(concat(zeros(8), filled(8, 0xff), zeros(48))).sasA).toBe('000000');
  });
  it('leading zeros are kept: 8 zero bytes give 000000, a value of 5 gives 000005, in both slices', () => {
    expect(sasCodes(zeros(64))).toEqual({ sasA: '000000', sasB: '000000' });
    expect(sasCodes(concat(u64(5), u64(7), zeros(48)))).toEqual({ sasA: '000005', sasB: '000007' });
  });
  it('a value above 2^53 is computed without loss in both slices: 2^53 + 1 mod 1,000,000 = 740,993', () => {
    // 2^53 = 9,007,199,254,740,992; plus 1 = ...740,993. A Number would round 2^53 + 1 down to 2^53 and give 740,992.
    expect(sasCodes(concat(u64(2n ** 53n + 1n), u64(2n ** 53n + 1n), zeros(48)))).toEqual({ sasA: '740993', sasB: '740993' });
  });
});

describe('criterion 14: UTC day', () => {
  it('2026-12-06T00:00:00.000Z is day 20,793 and 2026-12-05T23:59:59.999Z is 20,792', () => {
    expect(utcDay(Date.UTC(2026, 11, 6, 0, 0, 0, 0))).toBe(20793);
    expect(utcDay(Date.UTC(2026, 11, 5, 23, 59, 59, 999))).toBe(20792);
  });
  it('day 20,793 is 0x00005139 (ADR "Terms")', () => {
    expect(toHex(u32(20793))).toBe('00005139');
  });
  it('rejects a negative, fractional or unsafe time (caller error)', () => {
    expect(() => utcDay(-1)).toThrow(RangeError);
    expect(() => utcDay(1.5)).toThrow(RangeError);
    expect(() => utcDay(2 ** 53)).toThrow(RangeError);
  });
});

describe('integer and byte helpers', () => {
  it('u8, u16, u32, u64 encode big-endian and reject out-of-range values', () => {
    expect(toHex(u8(255))).toBe('ff');
    expect(toHex(u16(0x0102))).toBe('0102');
    expect(toHex(u32(0x01020304))).toBe('01020304');
    expect(toHex(u64(0x0102030405060708n))).toBe('0102030405060708');
    expect(toHex(u64(2 ** 40))).toBe('0000010000000000');
    for (const f of [() => u8(256), () => u8(-1), () => u16(65536), () => u32(2 ** 32), () => u64(-1), () => u64(2n ** 64n), () => u8(1.5)]) expect(f).toThrow(RangeError);
    expect(u64(2n ** 64n - 1n).every((b) => b === 255)).toBe(true);
  });
  it('be64 decodes without loss above 2^53', () => {
    expect(be64(hex('ffffffffffffffff'))).toBe(18446744073709551615n);
    expect(be64(hex('0020000000000001'))).toBe(2n ** 53n + 1n);
  });
  it('compareBytes orders bytewise, then by length', () => {
    expect(compareBytes(hex('01'), hex('02'))).toBe(-1);
    expect(compareBytes(hex('02'), hex('01'))).toBe(1);
    expect(compareBytes(hex('01'), hex('0100'))).toBe(-1);
    expect(compareBytes(hex('0100'), hex('01'))).toBe(1);
    expect(compareBytes(hex('0100'), hex('0100'))).toBe(0);
  });
});

describe('base64url (RFC 4648 section 5)', () => {
  // RFC 4648 section 10 test vectors, with the URL-safe alphabet and no padding
  const rfc4648: [string, string][] = [['', ''], ['f', 'Zg'], ['fo', 'Zm8'], ['foo', 'Zm9v'], ['foob', 'Zm9vYg'], ['fooba', 'Zm9vYmE'], ['foobar', 'Zm9vYmFy']];
  it.each(rfc4648)('encode and strict decode of %j', (plain, enc) => {
    expect(b64urlEncode(ascii(plain))).toBe(enc);
    expect(new TextDecoder().decode(b64urlDecodeStrict(enc))).toBe(plain);
  });
  it('uses - and _ for the characters 62 and 63', () => {
    expect(b64urlEncode(hex('fbff'))).toBe('-_8');
    expect(toHex(b64urlDecodeStrict('-_8'))).toBe('fbff');
  });
  it('strict decoder rejects: padding, "+" and "/", whitespace, a length of 4n+1, non-canonical last character, non-ASCII', () => {
    for (const bad of ['Zg==', 'Zm9v+', 'Zm/v', 'Zm 9v', 'Z', 'Zm9vY', 'Zh', 'Zm9vYh', 'Zm9é', 'Ām9v']) expect(() => b64urlDecodeStrict(bad)).toThrow(OnlineCryptoError);
  });
  it('round trip of 0 to 70 pseudo-random lengths', () => {
    for (let n = 0; n <= 70; n++) expect(same(b64urlDecodeStrict(b64urlEncode(pattern(n, n))), pattern(n, n))).toBe(true);
  });
});

describe('invite string and link', () => {
  const fp = pattern(32, 1);
  const secret = pattern(32, 100);
  it('encodeInvite: "v1." and 86 characters, 89 in total (ADR "Invite link")', () => {
    const s = encodeInvite(fp, secret);
    expect(s.length).toBe(89);
    expect(s.startsWith('v1.')).toBe(true);
  });
  it('parseInvite returns fp and inviteSecret of a round trip', () => {
    const p = parseInvite(encodeInvite(fp, secret));
    expect(same(p.fp, fp)).toBe(true);
    expect(same(p.inviteSecret, secret)).toBe(true);
  });
  it('encodeInvite rejects values of the wrong length (caller error)', () => {
    expect(() => encodeInvite(fp.subarray(1), secret)).toThrow(RangeError);
    expect(() => encodeInvite(fp, secret.subarray(1))).toThrow(RangeError);
  });
});

describe('criterion 23: invite parser rejects (ADR "Negative tests")', () => {
  const good = encodeInvite(pattern(32, 1), pattern(32, 100));
  const payload = good.slice(3);
  const cases: [string, string][] = [
    ['missing v1.', payload],
    ['v2.', 'v2.' + payload],
    ['upper-case V', 'V1.' + payload],
    ['63 decoded bytes (84 characters)', 'v1.' + b64urlEncode(pattern(63))],
    ['65 decoded bytes (87 characters)', 'v1.' + b64urlEncode(pattern(65))],
    ['a character outside base64url (+)', 'v1.' + payload.slice(0, 40) + '+' + payload.slice(41)],
    ['a character outside base64url (/)', 'v1.' + payload.slice(0, 40) + '/' + payload.slice(41)],
    ['padding =', 'v1.' + payload + '='],
    ['padding replacing characters', 'v1.' + payload.slice(0, 84) + '=='],
    ['non-canonical last character (B: unused bits set)', 'v1.' + payload.slice(0, 85) + 'B'],
    ['empty payload', 'v1.'],
    ['empty string', ''],
    ['leading whitespace', ' ' + good],
    ['trailing whitespace', good + ' '],
    ['trailing newline', good + '\n'],
    ['inner whitespace', 'v1.' + payload.slice(0, 40) + ' ' + payload.slice(40)],
    ['a non-string', undefined as unknown as string],
  ];
  it.each(cases)('rejects %s', (_name, value) => {
    expect(() => parseInvite(value)).toThrow(OnlineCryptoError);
  });
  it('the non-canonical case really differs from the good one only in unused bits of the last character', () => {
    // last character carries 2 payload bits and 4 unused bits; 'A' (0) vs the good value's last character
    const last = payload[85]!;
    expect('AQgw'.includes(last)).toBe(true); // the canonical characters for 2 data bits are A, Q, g, w
  });
});

describe('criterion 16: invite link', () => {
  it('a 55-character app URL ending in / gives 152 bytes', () => {
    const app = 'https://a.example/' + 'x'.repeat(55 - 18 - 1) + '/';
    expect(app.length).toBe(55);
    const link = inviteLink(app, encodeInvite(pattern(32), pattern(32)));
    expect(ascii(link).length).toBe(152); // 55 + "join/#i=" (8) + 89
  });
  it('an app URL without / is a RangeError; a link above 300 bytes is a RangeError, 300 is accepted', () => {
    const inv = encodeInvite(pattern(32), pattern(32));
    expect(() => inviteLink('https://a.example', inv)).toThrow(RangeError);
    const base = 300 - 8 - 89;
    expect(ascii(inviteLink('h'.repeat(base - 1) + '/', inv)).length).toBe(300);
    expect(() => inviteLink('h'.repeat(base) + '/', inv)).toThrow(RangeError);
  });
});

describe('mailbox ID and capability verifier', () => {
  it('mailboxId is KDF(inviteSecret, "", "mailbox id", "", 32) (the independent HKDF of Node.js)', async () => {
    const s = pattern(32, 7);
    const expected = new Uint8Array(hkdfSync('sha512', s, new Uint8Array(0), info('mailbox id', new Uint8Array(0), 32), 32));
    expect(toHex(await mailboxId(s))).toBe(toHex(expected));
    expect(b64urlEncode(await mailboxId(s)).length).toBe(43); // ADR: 43 characters on the wire
  });
  it('capVerifier is SHA-256 of the capability (Node.js crypto as the second implementation)', async () => {
    const cap = pattern(32, 4);
    expect(toHex(await capVerifier(cap))).toBe(createHash('sha256').update(cap).digest('hex'));
    expect(toHex(sha256(cap))).toBe(createHash('sha256').update(cap).digest('hex'));
  });
  it('mailboxId rejects an inviteSecret of the wrong length', () => {
    expect(() => mailboxId(pattern(31))).toThrow(RangeError);
  });
});

describe('identity, bundle and fingerprint (criteria 15, 43, 44)', () => {
  const id = testIdentity(1);
  it('sizes: bundle 2,651; sk 89; installSecret 32; fp 32; stored identity 2,773', () => {
    expect([id.bundle.length, id.sk.length, id.installSecret.length, id.fp.length]).toEqual([2651, 89, 32, 32]);
    expect(serialiseIdentity(id).length).toBe(2773);
    expect(BUNDLE_LENGTH).toBe(2651);
    expect(IDENTITY_LENGTH).toBe(2773);
  });
  it('bundle layout: version 01, suite 01, then the composite public key', () => {
    expect(id.bundle[0]).toBe(1);
    expect(id.bundle[1]).toBe(1);
    expect(encodeBundle(id.bundle.subarray(2))).toEqual(id.bundle);
  });
  it('fp = SHA-512/256(PREFIX ‖ "fingerprint" ‖ bundle) (the SHA-512/256 vectors pass in primitives.test.ts); a bundle bit flip changes it', () => {
    expect(same(fingerprint(id.bundle), id.fp)).toBe(true);
    expect(same(fingerprint(flipBit(id.bundle, 100)), id.fp)).toBe(false);
  });
  it('generateIdentityDerand is a function of its three named inputs', () => {
    const again = generateIdentityDerand({ mldsaSeed: pattern(32, 11), edSK: pattern(57, 12), installSecret: pattern(32, 13) });
    expect(same(again.bundle, id.bundle)).toBe(true);
    expect(same(again.sk, concat(pattern(32, 11), pattern(57, 12)))).toBe(true);
    expect(() => generateIdentityDerand({ mldsaSeed: pattern(31), edSK: pattern(57), installSecret: pattern(32) })).toThrow(RangeError);
  });
  it('production generateIdentity draws fresh keys each time', async () => {
    const a = await generateIdentity();
    const b = await generateIdentity();
    expect(same(a.bundle, b.bundle)).toBe(false);
    expect(a.sk.length).toBe(89);
    expect(a.bundle.length).toBe(2651);
  });

  it('criterion 43: serialise and load round trip give the same fp, sk and installSecret', () => {
    const back = loadIdentity(serialiseIdentity(id));
    expect(same(back.fp, id.fp)).toBe(true);
    expect(same(back.sk, id.sk)).toBe(true);
    expect(same(back.installSecret, id.installSecret)).toBe(true);
    expect(same(back.bundle, id.bundle)).toBe(true);
  });
  it('criterion 43: a flipped byte in sk or in the bundle, a wrong length or another version throws OnlineCryptoError', async () => {
    const s = serialiseIdentity(id);
    for (const idx of [1, 20, 32, 33, 89, 122, 123, 500, 2772]) {
      // 90 to 121 is installSecret: nothing checks it (spec "Stored identity", Limits), so it is excluded below
      if (idx >= 90 && idx < 122) continue;
      await expectOpaque(() => loadIdentity(flipBit(s, idx)));
    }
    await expectOpaque(() => loadIdentity(s.subarray(0, 2772)));
    await expectOpaque(() => loadIdentity(concat(s, new Uint8Array(1))));
    await expectOpaque(() => loadIdentity(new Uint8Array(0)));
    for (const v of [0x00, 0x02, 0xff]) await expectOpaque(() => loadIdentity(concat(u8(v), s.subarray(1))));
  });
  it('criterion 43 limit: a flipped byte in installSecret is not detected (documented in the spec)', () => {
    const back = loadIdentity(flipBit(serialiseIdentity(id), 100));
    expect(same(back.installSecret, id.installSecret)).toBe(false);
    expect(same(back.fp, id.fp)).toBe(true);
  });

  it('criterion 44: parseBundle rejects 2,650 and 2,652 bytes, version 0x02 and suite 0x02', async () => {
    await expectOpaque(() => parseBundle(id.bundle.subarray(0, 2650)));
    await expectOpaque(() => parseBundle(concat(id.bundle, new Uint8Array(1))));
    await expectOpaque(() => parseBundle(concat(hex('02'), id.bundle.subarray(1))));
    await expectOpaque(() => parseBundle(concat(hex('0102'), id.bundle.subarray(2))));
    expect(parseBundle(id.bundle).compSigPk.length).toBe(2649);
  });
  it('criterion 44: pinBundle rejects a valid bundle with another fingerprint and accepts the right one', async () => {
    expect(pinBundle(id.bundle, id.fp).bytes).toEqual(id.bundle);
    await expectOpaque(() => pinBundle(id.bundle, testIdentity(2).fp));
    await expectOpaque(() => pinBundle(id.bundle, flipBit(id.fp, 31, 7)));
  });
  it('encodeBundle rejects a public key of the wrong length (caller error)', () => {
    expect(() => encodeBundle(new Uint8Array(2648))).toThrow(RangeError);
  });
});

describe('criterion 38 (error shape): OnlineCryptoError', () => {
  it('constant message, no cause, no own enumerable keys, name on the prototype', () => {
    const a = new OnlineCryptoError();
    expect(a.message).toBe('online crypto failure');
    expect('cause' in a).toBe(false);
    expect(Object.keys(a)).toEqual([]);
    expect(Object.getOwnPropertyNames(a).sort()).toEqual(['message', 'stack']);
    expect(a.name).toBe('OnlineCryptoError');
    expect(a instanceof Error).toBe(true);
    expect(JSON.stringify(a)).toBe('{}');
  });
  it('guarded discards the original exception, including its message', async () => {
    let caught: unknown;
    try {
      await guarded(() => {
        throw new TypeError('secret detail');
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(OnlineCryptoError);
    expect(String((caught as Error).message)).not.toContain('secret');
    await expectOpaque(() => fail());
  });
});

describe('package API surface (spec "Module boundaries", row "Package API")', () => {
  it('index.ts exports the production names and the constants, and no Derand function, raw primitive or test factory', () => {
    const names = Object.keys(pkg).sort();
    for (const n of names) {
      expect(n).not.toMatch(/Derand/);
    }
    for (const forbidden of ['sealDerand', 'recordChannelAt', 'compSignDerand', 'compEncapsDerand', 'seal', 'kdf', 'mac', 'aeadSeal', 'compSign', 'compEncaps', 'RecordChannel']) {
      expect(names).not.toContain(forbidden);
    }
    expect(names).toEqual(
      expect.arrayContaining([
        'OnlineCryptoError', 'generateIdentity', 'serialiseIdentity', 'loadIdentity', 'encodeBundle', 'parseBundle', 'fingerprint', 'pinBundle',
        'encodeInvite', 'inviteLink', 'parseInvite', 'mailboxId', 'capVerifier', 'createInvite', 'answerOffer', 'confirmAnswer', 'finishPairing', 'confirmSas', 'sealSasOk', 'openSasOk', 'activateContact',
        'utcDay', 'pairContext', 'presenceToken', 'connectionId', 'subscriptionSet', 'sealSignal', 'openSignal', 'dtlsFingerprintSet',
        'InitiatorHandshake', 'ResponderHandshake', 'REPLY_DELAY_MS', 'HANDSHAKE_TIMEOUT_MS', 'MAX_SKEW_MS', 'SESSION_LIFETIME_MS', 'MAX_MESSAGE_BYTES',
      ]),
    );
  });
  it('the constants have the values of the ADR', () => {
    expect([pkg.REPLY_DELAY_MS, pkg.HANDSHAKE_TIMEOUT_MS, pkg.MAX_SKEW_MS, pkg.SESSION_LIFETIME_MS, pkg.MAX_MESSAGE_BYTES]).toEqual([300, 15_000, 300_000, 86_400_000, 16_384]);
  });
});
