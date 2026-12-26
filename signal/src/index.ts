// Entry point: HTTP routing, Origin allow-list, per-IP connect limit, then hand-over to the
// Durable Object. Spec: docs/plans/2026-12-06-signal-worker.spec.md, sections "HTTP responses
// before the upgrade", "Rate limits" and "Privacy constraints".
import { normaliseIp } from "./ip";
import { b64urlEncode, parseRelayMode } from "./protocol";
import { RATE_LIMIT_PERIOD_SECONDS } from "./limits";
import { checkLimit, isValidJurisdiction, rendezvousStub, type Env } from "./rendezvous";

export { Rendezvous } from "./rendezvous";
export type { Env } from "./rendezvous";

/** Header that carries the IP pseudonym from the Worker to the Durable Object. */
const PSEUDONYM_HEADER = "X-Ip-Pseudonym";

const encoder = new TextEncoder();

/** HMAC-SHA-256(pepper, normalised ip), truncated to 16 bytes, base64url. */
async function ipPseudonym(pepper: string, ip: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(pepper), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(ip)));
  return b64urlEncode(mac.slice(0, 16));
}

function allowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const status = (code: number, headers?: Record<string, string>) => new Response(null, { status: code, headers });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/v2/ws" || request.method !== "GET") return status(404);
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return status(426);

    const origin = request.headers.get("Origin");
    if (origin === null || !allowedOrigins(env).includes(origin)) return status(403);

    // Without the pepper the per-IP key cannot be formed without the raw IP: refuse. The same for a relay mode that is not exactly `turn`, `ws` or `both`
    // (spec, "HTTP responses before the upgrade", row 4; checked before any rate limiter is asked). A DO_JURISDICTION other than unset or `eu` refuses too.
    if (!env.RL_PEPPER || parseRelayMode(env.RELAY_MODE) === null || !isValidJurisdiction(env.DO_JURISDICTION)) return status(500);

    // A missing header only happens outside Cloudflare's edge; all such requests share one key.
    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    // The limits key on the normalised address: an IPv6 /64 is one key (spec, "Terms: IP pseudonym").
    const pseudonym = await ipPseudonym(env.RL_PEPPER, normaliseIp(ip));
    if (!(await checkLimit(env.RL_CONNECT, pseudonym))) {
      return status(429, { "Retry-After": String(RATE_LIMIT_PERIOD_SECONDS) });
    }

    // Forward only what the WebSocket handshake needs. The four IP headers and everything else
    // are left behind; the pseudonym takes the place of the address.
    const forward = new Headers();
    for (const [name, value] of request.headers) {
      if (name === "upgrade" || name === "connection" || name.startsWith("sec-websocket-")) forward.set(name, value);
    }
    forward.set(PSEUDONYM_HEADER, pseudonym);
    return rendezvousStub(env).fetch(new Request(`${url.origin}/v2/ws`, { method: "GET", headers: forward }));
  },
};
