import { describe, expect, it } from "vitest";
import { normaliseIp } from "../../src/ip";

// Source for every case: spec, section "Terms: IP pseudonym" (finding "IPv6 /64"): an IPv6 address
// is reduced to its /64 prefix, an IPv4-mapped IPv6 address to its IPv4 address. The text forms
// come from RFC 4291, section 2.2 (full, compressed, embedded IPv4) and 2.5.5.2 (IPv4-mapped).
// Contribution: closes the gap "normaliseIp has no test" (all branches of src/ip.ts).
const same = (a: string, b: string) => expect(normaliseIp(a)).toBe(normaliseIp(b));
const differ = (a: string, b: string) => expect(normaliseIp(a)).not.toBe(normaliseIp(b));

describe("normaliseIp", () => {
  it("keeps an IPv4 address as it is", () => {
    expect(normaliseIp("203.0.113.7")).toBe("203.0.113.7");
    differ("203.0.113.7", "203.0.113.8");
  });
  it("two IPv6 addresses in one /64 give one key, in different /64s two keys", () => {
    same("2001:db8:1:2::1", "2001:db8:1:2:ffff:ffff:ffff:ffff");
    same("2001:db8:1:2::1", "2001:db8:1:2::2");
    differ("2001:db8:1:2::1", "2001:db8:1:3::1");
    differ("2001:db8:1:2::1", "2001:db8:2:2::1");
    differ("2001:db8:1:2::1", "2001:db9:1:2::1");
  });
  it("the compressed, the full and the upper-case form of one address agree", () => {
    same("2001:db8::1", "2001:0db8:0000:0000:0000:0000:0000:0001");
    same("2001:db8::1", "2001:DB8:0:0:0:0:0:1");
    same("::1", "0:0:0:0:0:0:0:1");
    same("::", "0:0:0:0:0:0:0:0");
  });
  it("a '::' that reaches into the first 4 groups still counts as zeros", () => {
    same("2001:db8::5", "2001:db8:0:0:9:9:9:9");
    differ("::1", "1::");
  });
  it("an IPv4-mapped IPv6 address gives the key of its IPv4 address", () => {
    same("::ffff:198.51.100.9", "198.51.100.9");
    same("::ffff:c633:6409", "198.51.100.9"); // 0xc6.0x33.0x64.0x09 = 198.51.100.9
    same("0:0:0:0:0:ffff:198.51.100.9", "198.51.100.9");
    differ("::ffff:198.51.100.9", "198.51.100.10");
  });
  it("IPv6 with an embedded IPv4 tail outside ::ffff: is a normal IPv6 address", () => {
    same("2001:db8:1:2::198.51.100.9", "2001:db8:1:2::c633:6409");
  });
  it("anything that is not an address shares one key, and never throws", () => {
    for (const bad of ["unknown", "", "1.2.3", "1.2.3.4.5", "256.1.1.1", "01.2.3.4x", "2001:db8:::1", "1:2:3:4:5:6:7:8:9", "1:2:3:4:5:6:7", "g::1", "1::2::3", "12345::1"]) {
      expect(normaliseIp(bad), bad).toBe(normaliseIp("unknown"));
    }
    differ("unknown", "203.0.113.7");
  });
});
