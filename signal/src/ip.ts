// Normalises a client IP address before it is hashed into the IP pseudonym.
// Spec: docs/plans/2026-12-06-signal-worker.spec.md, section "Terms: IP pseudonym".
// Pure code: no imports and no Cloudflare APIs.

/** The one key for everything that is not an IP address (for example a request outside Cloudflare's edge). */
const UNKNOWN = "unknown";

const IPV4_RE = /^(?<a>\d{1,3})\.(?<b>\d{1,3})\.(?<c>\d{1,3})\.(?<d>\d{1,3})$/;

/** Parses dotted-quad IPv4 into 4 octets, or null. */
function parseIpv4(s: string): number[] | null {
  const m = IPV4_RE.exec(s);
  if (!m?.groups) return null;
  const octets = [m.groups.a, m.groups.b, m.groups.c, m.groups.d].map((x) => Number(x));
  return octets.every((o) => o <= 255) ? octets : null;
}

const HEX_GROUP_RE = /^[0-9a-fA-F]{1,4}$/;

/** Parses the groups of one side of "::" (or of a whole address) into 16-bit numbers; an IPv4 tail gives two groups. */
function parseGroups(part: string, allowV4Tail: boolean): number[] | null {
  if (part === "") return [];
  const items = part.split(":");
  const out: number[] = [];
  for (const [i, item] of items.entries()) {
    if (i === items.length - 1 && allowV4Tail && item.includes(".")) {
      const v4 = parseIpv4(item);
      if (v4 === null) return null;
      out.push(v4[0]! * 256 + v4[1]!, v4[2]! * 256 + v4[3]!);
    } else if (HEX_GROUP_RE.test(item)) {
      out.push(parseInt(item, 16));
    } else {
      return null;
    }
  }
  return out;
}

/** Parses an IPv6 text form (RFC 4291, section 2.2) into 8 groups of 16 bits, or null. */
function parseIpv6(s: string): number[] | null {
  const halves = s.split("::");
  if (halves.length > 2) return null;
  if (halves.length === 1) {
    const all = parseGroups(s, true);
    return all !== null && all.length === 8 ? all : null;
  }
  const head = parseGroups(halves[0]!, false);
  const tail = parseGroups(halves[1]!, true);
  if (head === null || tail === null || head.length + tail.length > 7) return null;
  return [...head, ...new Array<number>(8 - head.length - tail.length).fill(0), ...tail];
}

/**
 * The key that the per-IP limits use. IPv4 stays as it is. An IPv4-mapped IPv6 address
 * (RFC 4291, section 2.5.5.2) becomes its IPv4 address. Any other IPv6 address becomes its
 * first 64 bits, because one host usually controls a whole /64 and each address in it would
 * otherwise get a fresh budget. Anything else becomes the shared key "unknown".
 */
export function normaliseIp(ip: string): string {
  const v4 = parseIpv4(ip);
  if (v4 !== null) return v4.join(".");
  const g = parseIpv6(ip);
  if (g === null) return UNKNOWN;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return [g[6]! >> 8, g[6]! & 255, g[7]! >> 8, g[7]! & 255].join(".");
  }
  return `${g.slice(0, 4).map((x) => x.toString(16)).join(":")}::/64`;
}
