// What the Worker hands to the Durable Object, and the Origin list when ALLOWED_ORIGINS is absent. Added by the manual mutation check (skill `testing`).
// The entry point is called with a recording stand-in for the Durable Object namespace: no production code is changed or hooked.
import { describe, expect, it } from "vitest";
import worker from "../../src/index";
import type { Env } from "../../src/index";

const PEPPER = "pepper-for-this-test";
const IP = "198.51.100.7";

/** HMAC-SHA-256(pepper, ip) truncated to 16 bytes, base64url without padding: written here with WebCrypto, independently of src/index.ts (spec, "Terms: IP pseudonym"). */
async function expectedPseudonym(ip: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(PEPPER), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(ip))).slice(0, 16);
  return btoa(String.fromCharCode(...mac)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fakeEnv(overrides: Partial<Record<keyof Env, unknown>> = {}) {
  const seen: { name: string; request: Request }[] = [];
  const env = {
    RENDEZVOUS: {
      idFromName: (name: string) => name,
      get: (id: string) => ({
        fetch: async (request: Request) => {
          seen.push({ name: id, request });
          return new Response(null, { status: 204 });
        },
      }),
    },
    RL_CONNECT: { limit: async () => ({ success: true }) },
    RL_TURN: { limit: async () => ({ success: true }) },
    RL_MAILBOX: { limit: async () => ({ success: true }) },
    ALLOWED_ORIGINS: "http://localhost:5173",
    RELAY_MODE: "both",
    STUN_URLS: "stun:stun.cloudflare.com:3478",
    RL_PEPPER: PEPPER,
    ...overrides,
  } as unknown as Env;
  return { env, seen };
}

const upgrade = (extra: Record<string, string> = {}, query = "") =>
  new Request(`http://localhost/v2/ws${query}`, {
    headers: { Upgrade: "websocket", Origin: "http://localhost:5173", "CF-Connecting-IP": IP, ...extra },
  });

describe("L2: the request that reaches the Durable Object (spec, 'Security goals' d, 'Privacy constraints'; goal d, O2)", () => {
  // Oracle: spec, 'Privacy constraints' and goal (d), obligation O2: the Durable Object gets exactly the headers upgrade, connection, sec-websocket-* and x-ip-pseudonym, a URL without query, and the pseudonym HMAC-SHA-256(RL_PEPPER, normalised IP) truncated to 16 bytes, never a client value.
  // Contribution: kills the mutants X_fwd_ws (no sec-websocket-* header forwarded), X_fwd_forged (a client X-Ip-Pseudonym kept), X_fwd_query (the request URL with its query forwarded), X_fwd_origin (Origin forwarded).
  it("forwards exactly the handshake headers and the pseudonym, to the object named v2, with a URL without query", async () => {
    const { env, seen } = fakeEnv();
    const res = await worker.fetch(
      upgrade(
        {
          Connection: "Upgrade",
          "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Protocol": "chat",
          "Sec-WebSocket-Extensions": "permessage-deflate",
          "X-Forwarded-For": "203.0.113.9",
          "X-Real-IP": "203.0.113.9",
          "True-Client-IP": "203.0.113.9",
          Cookie: "session=secret",
          Authorization: "Bearer secret",
          "User-Agent": "marker-agent",
          "X-Ip-Pseudonym": "forged-by-the-client",
        },
        "?marker=<script>alert(1)</script>",
      ),
      env,
    );
    expect(res.status).toBe(204);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.name).toBe("v2");
    const forwarded = seen[0]!.request;
    expect(forwarded.method).toBe("GET");
    expect(forwarded.url).toBe("http://localhost/v2/ws");
    expect([...forwarded.headers.keys()].sort()).toEqual(
      ["connection", "sec-websocket-extensions", "sec-websocket-key", "sec-websocket-protocol", "sec-websocket-version", "upgrade", "x-ip-pseudonym"],
    );
    expect(forwarded.headers.get("x-ip-pseudonym")).toBe(await expectedPseudonym(IP));
    expect(forwarded.headers.get("sec-websocket-protocol")).toBe("chat");
  });
});

describe("Origin list when the variable is absent (spec, 'Origin policy': an Origin that the list does not name gets 403)", () => {
  // Oracle: spec, 'Origin policy': the Origin must equal an entry of ALLOWED_ORIGINS exactly; with no entry nothing is allowed (fail closed), and `*` is no wildcard.
  // Contribution: kills the mutant `env.ALLOWED_ORIGINS ?? "*"` in allowedOrigins.
  it("without ALLOWED_ORIGINS, an Origin of `*` gets 403 and the object is not called", async () => {
    const { env, seen } = fakeEnv({ ALLOWED_ORIGINS: undefined });
    const res = await worker.fetch(upgrade({ Origin: "*" }), env);
    expect(res.status).toBe(403);
    expect(seen).toHaveLength(0);
  });
});
