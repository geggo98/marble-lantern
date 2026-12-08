// Property-based tests of the IP normalisation (src/ip.ts).
// Oracle: RFC 4291 (IPv6 text forms, section 2.2; IPv4-mapped addresses, section 2.5.5.2) and spec
// docs/plans/2026-12-06-signal-worker.spec.md, section "Terms: IP pseudonym": IPv4 stays, a mapped address is its IPv4
// address, any other IPv6 address is keyed by its first 64 bits, anything else is the shared key "unknown".
// The test builds each text form itself from the 16-bit groups (full form and the longest-run "::" form); it never asks
// the code under test what a form means.
import { describe, expect, it } from "vitest";
import { normaliseIp } from "../../src/ip";
import { fc, params } from "../support/prop";

const group = fc.integer({ min: 0, max: 0xffff });
const octet = fc.integer({ min: 0, max: 255 });
const hex = (g: number) => g.toString(16);

/** Full form, e.g. 2001:db8:0:0:0:0:0:1 */
const full = (g: number[]) => g.map(hex).join(":");

/** RFC 5952 compression of the longest run of zero groups (length at least 2), written by hand here. */
function compressed(g: number[]): string {
  let bestAt = -1;
  let bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (g[i] !== 0) { i++; continue; }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen) { bestAt = i; bestLen = j - i; }
    i = j;
  }
  if (bestLen < 2) return full(g);
  return `${g.slice(0, bestAt).map(hex).join(":")}::${g.slice(bestAt + bestLen).map(hex).join(":")}`;
}

const isMapped = (g: number[]) => g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff;
const groups8 = fc.array(group, { minLength: 8, maxLength: 8 }).filter((g) => !isMapped(g));
/** Groups with zero runs likely, so that "::" forms occur. */
const sparseGroups8 = fc
  .array(fc.oneof({ weight: 3, arbitrary: fc.constant(0) }, { weight: 2, arbitrary: group }), { minLength: 8, maxLength: 8 })
  .filter((g) => !isMapped(g));

describe("normaliseIp (spec, 'Terms: IP pseudonym'; RFC 4291)", () => {
  it("never throws, and answers an IPv4 text, a /64 key or 'unknown', for any text", () => {
    fc.assert(
      fc.property(fc.oneof(fc.string({ unit: "binary", maxLength: 50 }), fc.stringMatching(/^[0-9a-fA-F:.]{0,45}$/)), (s) => {
        const key = normaliseIp(s);
        expect(key === "unknown" || /^\d{1,3}(\.\d{1,3}){3}$/.test(key) || /^[0-9a-f]{1,4}(:[0-9a-f]{1,4}){3}::\/64$/.test(key)).toBe(true);
      }),
      params(1000),
    );
  });

  it("an IPv4 address keeps its four octets", () => {
    fc.assert(
      fc.property(octet, octet, octet, octet, (a, b, c, d) => {
        expect(normaliseIp(`${a}.${b}.${c}.${d}`)).toBe(`${a}.${b}.${c}.${d}`);
      }),
      params(300),
    );
  });

  it("an octet above 255 is no address: key 'unknown'", () => {
    fc.assert(
      fc.property(fc.integer({ min: 256, max: 999 }), fc.integer({ min: 0, max: 3 }), (big, at) => {
        const o = [1, 2, 3, 4].map(String);
        o[at] = String(big);
        expect(normaliseIp(o.join("."))).toBe("unknown");
      }),
      params(100),
    );
  });

  it("an IPv4-mapped IPv6 address (dotted and hex tail) has the key of its IPv4 address", () => {
    fc.assert(
      fc.property(octet, octet, octet, octet, (a, b, c, d) => {
        const v4 = `${a}.${b}.${c}.${d}`;
        expect(normaliseIp(`::ffff:${v4}`)).toBe(v4);
        expect(normaliseIp(`0:0:0:0:0:ffff:${v4}`)).toBe(v4);
        expect(normaliseIp(`::ffff:${hex(a * 256 + b)}:${hex(c * 256 + d)}`)).toBe(v4);
      }),
      params(300),
    );
  });

  it("two IPv6 addresses share a key exactly when their first 64 bits are equal, in any written form", () => {
    fc.assert(
      fc.property(sparseGroups8, sparseGroups8, fc.boolean(), (x, y, sharePrefix) => {
        const yy = sharePrefix ? [...x.slice(0, 4), ...y.slice(4)] : y;
        if (isMapped(yy)) return;
        const samePrefix = x.slice(0, 4).every((v, i) => v === yy[i]);
        for (const fx of [full(x), compressed(x), full(x).toUpperCase()]) {
          for (const fy of [full(yy), compressed(yy)]) {
            expect(normaliseIp(fx) === normaliseIp(fy), `${fx} vs ${fy}`).toBe(samePrefix);
          }
        }
      }),
      params(500),
    );
  });

  // Oracle: RFC 4291 section 2.5.5.2: only ::ffff:a.b.c.d (the first 80 bits zero, then ffff) is IPv4-mapped; any non-zero group among the first five makes an ordinary /64 address.
  it("an address of the mapped shape with a non-zero group among the first five is an ordinary IPv6 address, keyed by its first 64 bits", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 4 }), fc.integer({ min: 1, max: 0xffff }), octet, octet, (at, v, a, b) => {
        const g = [0, 0, 0, 0, 0, 0xffff, a * 256 + b, 1];
        g[at] = v;
        const key = normaliseIp(full(g));
        expect(key).toBe(`${g.slice(0, 4).map(hex).join(":")}::/64`);
        expect(normaliseIp(compressed(g))).toBe(key);
      }),
      params(300),
    );
  });

  // Contribution: reaches the `head.length + tail.length > 7` true outcome of parseIpv6 (a "::" that stands for no group is no valid address).
  it("a text with '::' and 8 or more explicit groups is no address", () => {
    fc.assert(
      fc.property(fc.array(group, { minLength: 8, maxLength: 9 }), fc.nat(8), (g, at) => {
        const cut = Math.min(at, g.length);
        const text = `${g.slice(0, cut).map(hex).join(":")}::${g.slice(cut).map(hex).join(":")}`;
        expect(normaliseIp(text)).toBe("unknown");
      }),
      params(200),
    );
  });

  it("more than one '::', 9 groups, a group above 4 hex digits and a non-hex group are no address", () => {
    for (const bad of ["1::2::3", "1:2:3:4:5:6:7:8:9", "12345::1", "g::1", "1:2:3:4:5:6:7", ":", ":::", "::1.2.3", "::1.2.3.4.5", ""]) {
      expect(normaliseIp(bad), bad).toBe("unknown");
    }
  });
});
