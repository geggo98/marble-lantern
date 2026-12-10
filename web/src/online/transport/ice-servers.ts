/**
 * The rule for ICE servers: which `RTCIceServer` lists the client passes to the browser.
 *
 * Origin: docs/plans/2026-12-08-online-transport.spec.md, "TURN credentials", bullet "Rule for ICE servers" (delegated decision of
 * 2026-12-09; abuse argument, finding B-NF-1). A list passes only if every URL has the scheme `stun:`, `turn:` or `turns:` and a host of
 * the list that the build fixes (default `stun.cloudflare.com` and `turn.cloudflare.com`; the build variable `VITE_ML_ICE_HOSTS`, a
 * comma-separated list, replaces it), holds at most 4 entries with 16 URLs in all (a `hello` list: 1 entry, no credential), and no
 * host is a loopback, private, link-local, unique-local or unspecified address or a name of the forms `localhost`, `*.local`, `*.internal`.
 * Rationale: a compromised or malicious service must not route a client's relayed traffic to a host of its choice, and must not make
 * the browser send STUN traffic into the player's own network.
 * Limits: a switch of the TURN backend needs a new build. The count limits are proposals of the spec. The check reads text only: it
 * resolves no name, so it cannot tell whether a pinned name points to a public address.
 */
import type { IceServer } from '../../../../signal/src/protocol.ts';

const DEFAULT_HOSTS = ['stun.cloudflare.com', 'turn.cloudflare.com'] as const;

/** `VITE_ML_ICE_HOSTS` is read at build time; an unset or empty value gives the default. */
function pinnedHosts(): readonly string[] {
  const raw: unknown = import.meta.env?.VITE_ML_ICE_HOSTS;
  if (typeof raw !== 'string') return DEFAULT_HOSTS;
  const list = raw.split(',').map((h) => h.trim().toLowerCase().replace(/\.$/, '')).filter((h) => h !== '');
  return list.length > 0 ? list : DEFAULT_HOSTS;
}
export const ICE_HOSTS: readonly string[] = pinnedHosts();
export const MAX_ICE_ENTRIES = 4;
export const MAX_ICE_URLS = 16;
export const MAX_HELLO_ENTRIES = 1;

/** True when the host is a loopback, private, link-local, unique-local or unspecified address, or a local name. */
export function isLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h.startsWith('[')) {
    const a = h.slice(1, -1);
    if (a === '::' || a === '::1' || /^f[cd]/.test(a) || /^fe[89ab]/.test(a)) return true;
    const mapped = /^::ffff:(?<v4>\d+\.\d+\.\d+\.\d+)$/.exec(a);
    return mapped?.groups === undefined ? false : isLocalHost(mapped.groups['v4']!);
  }
  const q = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (q === null) return /^[\d.]+$/.test(h) || !h.includes('.'); // a malformed number or a single-label name
  const [a, b] = [Number(q[1]), Number(q[2])];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

// matches:  stun:stun.cloudflare.com:3478   turns:turn.cloudflare.com:443?transport=tcp   stun:[2001:db8::1]:3478   turn:turn.cloudflare.com
const URL_FORM = /^(?<scheme>stun|turn|turns):(?<host>\[[^\]\s]*\]|[^:/?#@\s[\]]+)(?::(?<port>\d{1,5}))?(?<query>\?[^\s#]*)?$/i;

function urlAllowed(url: unknown): boolean {
  if (typeof url !== 'string') return false;
  const m = URL_FORM.exec(url);
  if (m?.groups === undefined) return false;
  const port = m.groups['port'];
  if (port !== undefined && Number(port) > 65_535) return false;
  const host = m.groups['host']!.toLowerCase().replace(/\.$/, '');
  return ICE_HOSTS.includes(host) && !isLocalHost(host);
}

/**
 * Returns the list when it passes the rule, otherwise null. `kind` `hello` is the `stun` list of a `hello` (one entry, no credential);
 * `turn` is the `iceServers` of a `turn` reply. The returned list is a copy that holds only the fields `urls`, `username`, `credential`.
 */
export function checkIceServers(v: unknown, kind: 'hello' | 'turn'): IceServer[] | null {
  if (!Array.isArray(v)) return null;
  if (v.length > (kind === 'hello' ? MAX_HELLO_ENTRIES : MAX_ICE_ENTRIES)) return null;
  const out: IceServer[] = [];
  let urls = 0;
  for (const e of v as unknown[]) {
    if (typeof e !== 'object' || e === null || Array.isArray(e)) return null;
    const o = e as { urls?: unknown; username?: unknown; credential?: unknown };
    const list = typeof o.urls === 'string' ? [o.urls] : o.urls;
    if (!Array.isArray(list) || list.length === 0 || !list.every(urlAllowed)) return null;
    urls += list.length;
    if (urls > MAX_ICE_URLS) return null;
    const hasUser = o.username !== undefined;
    const hasCred = o.credential !== undefined;
    if (hasUser && typeof o.username !== 'string') return null;
    if (hasCred && typeof o.credential !== 'string') return null;
    if (kind === 'hello' && (hasUser || hasCred)) return null;
    out.push({ urls: o.urls as string | string[], ...(hasUser ? { username: o.username as string } : {}), ...(hasCred ? { credential: o.credential as string } : {}) });
  }
  return out;
}
