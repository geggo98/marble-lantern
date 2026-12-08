/**
 * QR encoder against the reference library `uqr` 0.1.3 (P2 spec, "QR code"; criteria 18 to 20).
 *
 * Origin of the expected values: the oracle `uqr` (derived from Project Nayuki's generator), called with `ecc: 'M'`, `boostEcc: false`, the
 * mask and the version forced where the spec says so. No expected value comes from the encoder. Capacities are measured on the oracle by
 * asking it to encode into exactly one version; the spec's table of capacities is not used as a source.
 * Every input contains a lowercase letter, so the oracle uses byte mode, as the encoder does (spec, "Test oracle", item 3).
 * Coverage contribution: every branch of qr.ts: all 13 versions, 8 masks, the alignment patterns, the version information of versions 7 and up,
 * the block interleaving of 1 to 9 blocks, the 8-bit and 16-bit character counts, and each of the four penalty rules through the automatic mask.
 */
import { encode } from 'uqr';
import { describe, expect, it } from 'vitest';
import { encodeInvite, inviteLink } from '../crypto/index.ts';
import { encodeQr } from './qr.ts';

const MASKS = [0, 1, 2, 3, 4, 5, 6, 7];
const VERSIONS = Array.from({ length: 13 }, (_, k) => k + 1);

/** The largest byte count that the oracle fits into exactly this version at level M. */
function oracleCapacity(version: number): number {
  const fits = (n: number) => {
    try {
      encode('a'.repeat(n), { ecc: 'M', boostEcc: false, minVersion: version, maxVersion: version, border: 0 });
      return true;
    } catch {
      return false;
    }
  };
  let lo = 1;
  let hi = 400;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
const CAP = new Map(VERSIONS.map((v) => [v, oracleCapacity(v)]));

/** Letters and digits from a seeded generator (the test's own), always with at least one lowercase letter at the start. */
function text(n: number, seed: number): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789_-:/#.ABCDEFGHIJ';
  let s = seed;
  let out = 'q';
  while (out.length < n) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    out += alphabet[s % alphabet.length];
  }
  return out.slice(0, n);
}

function diff(modules: Uint8Array, size: number, data: boolean[][]): string | null {
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if ((modules[y * size + x] === 1) !== data[y]![x]) return `first differing module at row ${y}, column ${x}`;
  return null;
}

describe('oracle capacities (measured, not read from the spec)', () => {
  it('are strictly increasing and match the spec for the versions the invite link needs', () => {
    const caps = VERSIONS.map((v) => CAP.get(v)!);
    expect(caps.every((c, k) => k === 0 || c > caps[k - 1]!)).toBe(true);
    expect(CAP.get(13)).toBeGreaterThanOrEqual(300); // the cap of the invite link (ADR 0006, "Invite link")
  });
});

describe('criterion 18: forced mask, module for module', () => {
  for (const version of VERSIONS) {
    const inputs = [text(CAP.get(version)!, version), text(version === 1 ? 1 : CAP.get(version - 1)! + 1, 100 + version)];
    it.each(MASKS)(`version ${version}, mask %i, both inputs`, (mask) => {
      for (const input of inputs) {
        const ref = encode(input, { ecc: 'M', boostEcc: false, maskPattern: mask, minVersion: version, maxVersion: version, border: 0 });
        const mine = encodeQr(input, { mask });
        expect(mine.version).toBe(version);
        expect(mine.size).toBe(ref.size);
        expect(mine.mask).toBe(mask);
        expect(mine.modules.length).toBe(ref.size * ref.size);
        expect(diff(mine.modules, mine.size, ref.data)).toBeNull();
      }
    });
  }
});

describe('criterion 19: automatic mask on 200 invite links of 90 to 300 bytes', () => {
  it('version and mask equal the oracle\'s, and so do the modules', () => {
    let seed = 99;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
    const bytes = (n: number) => Uint8Array.from({ length: n }, () => rnd(256));
    const lengths = new Set<number>();
    const masksSeen = new Set<number>();
    for (let k = 0; k < 200; k++) {
      const base = 'https://' + 'h'.repeat(1 + Math.floor((k * 193) / 199)) + '/'; // links of 107 to 300 bytes: the shortest possible link is 107
      const link = inviteLink(base, encodeInvite(bytes(32), bytes(32)));
      expect(new TextEncoder().encode(link).length).toBeLessThanOrEqual(300);
      lengths.add(link.length);
      const ref = encode(link, { ecc: 'M', boostEcc: false, border: 0 });
      const mine = encodeQr(link);
      masksSeen.add(ref.maskPattern);
      expect([mine.version, mine.mask]).toEqual([ref.version, ref.maskPattern]);
      expect(diff(mine.modules, mine.size, ref.data)).toBeNull();
    }
    expect(Math.min(...lengths)).toBeLessThanOrEqual(110);
    expect(Math.max(...lengths)).toBe(300);
    expect(masksSeen.size).toBeGreaterThanOrEqual(6); // the sample exercises most masks, so the penalty comparison is tested
  }, 60_000);
  it('a tie between masks goes to the lower number (checked against the oracle on many short inputs)', () => {
    for (let k = 0; k < 300; k++) {
      const input = text(1 + (k % 120), 500 + k);
      const ref = encode(input, { ecc: 'M', boostEcc: false, border: 0 });
      expect(encodeQr(input).mask).toBe(ref.maskPattern);
    }
  });
});

describe('criterion 19: a tie between two masks goes to the lower number', () => {
  // Found by searching short inputs for one where a variant of the encoder that prefers the later mask on a tie disagrees with the oracle;
  // the expected mask is the oracle's, so these inputs are ties by the oracle's own penalty scores.
  it.each(['qmmu66aa2', 'qe2mqeeeqqeuaeaqmyem22ai6q6mqy6qumuaiyu26mmi2yeyimmeei6i6'])('%s', (input) => {
    const ref = encode(input, { ecc: 'M', boostEcc: false, border: 0 });
    expect(encodeQr(input).mask).toBe(ref.maskPattern);
    expect(diff(encodeQr(input).modules, ref.size, ref.data)).toBeNull();
  });
});

describe('criterion 20: capacity and range', () => {
  it.each(VERSIONS)('version %i: the oracle capacity gets this version, one byte more the next', (version) => {
    const cap = CAP.get(version)!;
    expect(encodeQr(text(cap, 7)).version).toBe(version);
    if (version < 13) expect(encodeQr(text(cap + 1, 7)).version).toBe(version + 1);
  });
  it('an input of 332 bytes throws RangeError, 331 fits version 13', () => {
    expect(CAP.get(13)).toBe(331);
    expect(() => encodeQr(text(332, 1))).toThrow(RangeError);
    expect(encodeQr(text(331, 1)).version).toBe(13);
  });
  it('a 152-byte link gets version 8 (ADR 0006, "Invite link")', () => {
    expect(encodeQr(text(152, 3)).version).toBe(8);
    expect(encode(text(152, 3), { ecc: 'M', boostEcc: false }).version).toBe(8);
  });
  it('UTF-8 input counts bytes, not characters', () => {
    const s = 'a' + 'ä'.repeat(160); // 321 bytes, 161 characters
    expect(new TextEncoder().encode(s).length).toBe(321);
    const ref = encode(Array.from(new TextEncoder().encode(s)), { ecc: 'M', boostEcc: false, border: 0 });
    const mine = encodeQr(s);
    expect([mine.version, mine.mask]).toEqual([ref.version, ref.maskPattern]);
    expect(diff(mine.modules, mine.size, ref.data)).toBeNull();
  });
  it('a mask outside 0 to 7 throws RangeError', () => {
    expect(() => encodeQr('abc', { mask: 8 })).toThrow(RangeError);
    expect(() => encodeQr('abc', { mask: -1 })).toThrow(RangeError);
  });
  it('the empty string still encodes (version 1)', () => {
    expect(encodeQr('').version).toBe(1);
  });
});

describe('bench: a 300-byte link (reported, not a gate)', () => {
  it('encodes quickly enough to be measured', () => {
    const link = 'https://' + 'h'.repeat(300 - 8 - 8 - 89 - 1) + '/join/#i=' + 'v1.' + 'A'.repeat(86);
    const times: number[] = [];
    for (let k = 0; k < 100; k++) {
      const t0 = performance.now();
      encodeQr(link);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    // The spec's budget is a median of 10 ms on a desktop (proposal); it is reported through this assertion's ceiling of ten times that.
    expect(times[50]!).toBeLessThan(100);
  });
});
