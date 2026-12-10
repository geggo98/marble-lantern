import { describe, expect, it } from "vitest";
import { requestIceServers, revokeCredential, type FetchInit, type FetchLike } from "../../src/turn";

// Oracle: spec, "Terms" (TURN provider) and "TURN credentials" (Secrets, Revoke): the revoke request is
// POST https://rtc.live.cloudflare.com/v1/turn/keys/<TURN_KEY_ID>/credentials/<username>/revoke, with the API token in `Authorization`,
// no body, `redirect: "manual"`, a timeout of 5 s, no retry. Cloudflare docs, "Generate Credentials", read 2026-12-09 (as the spec cites it).
const ENV = { TURN_KEY_ID: "key-1", TURN_KEY_API_TOKEN: "secret-token-xyz" };
type Call = { url: string; init: FetchInit };
const recorder = (status = 204): { calls: Call[]; f: FetchLike } => {
  const calls: Call[] = [];
  return { calls, f: async (url, init) => { calls.push({ url, init }); return { ok: status >= 200 && status < 300, status, text: async () => "" }; } };
};

describe("revokeCredential", () => {
  it("sends one POST with the key ID and the user name in the path, the API token in Authorization, no body and no redirect following", async () => {
    const r = recorder();
    expect(await revokeCredential(ENV, "user-1", 5000, r.f)).toBe(true);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.url).toBe("https://rtc.live.cloudflare.com/v1/turn/keys/key-1/credentials/user-1/revoke");
    expect(r.calls[0]!.init.method).toBe("POST");
    expect(r.calls[0]!.init.headers).toEqual({ Authorization: "Bearer secret-token-xyz" });
    expect(r.calls[0]!.init.body).toBeUndefined();
    expect(r.calls[0]!.init.redirect).toBe("manual");
  });
  it("escapes the user name in the path, so that it cannot add a path segment or a query", async () => {
    const r = recorder();
    await revokeCredential(ENV, "a/b?c=d#e", 5000, r.f);
    expect(r.calls[0]!.url).toBe("https://rtc.live.cloudflare.com/v1/turn/keys/key-1/credentials/a%2Fb%3Fc%3Dd%23e/revoke");
  });
  it("makes no request when a secret is missing or empty", async () => {
    const r = recorder();
    expect(await revokeCredential({ TURN_KEY_API_TOKEN: "x" }, "u", 5000, r.f)).toBe(false);
    expect(await revokeCredential({ TURN_KEY_ID: "x" }, "u", 5000, r.f)).toBe(false);
    expect(await revokeCredential({ TURN_KEY_ID: "", TURN_KEY_API_TOKEN: "x" }, "u", 5000, r.f)).toBe(false);
    expect(r.calls).toHaveLength(0);
  });
  it("answers false, and never throws, on a non-2xx status, a thrown error and a missing answer", async () => {
    expect(await revokeCredential(ENV, "u", 5000, recorder(500).f)).toBe(false);
    expect(await revokeCredential(ENV, "u", 5000, recorder(404).f)).toBe(false);
    expect(await revokeCredential(ENV, "u", 5000, async () => { throw new Error("network down"); })).toBe(false);
    expect(await revokeCredential(ENV, "u", 30, () => new Promise(() => {}))).toBe(false);
  });
  it("aborts the request at the timeout", async () => {
    let aborted = false;
    const f: FetchLike = (_u, init) => new Promise((_res, rej) => { init.signal.addEventListener("abort", () => { aborted = true; rej(new Error("aborted")); }); });
    const t0 = Date.now();
    expect(await revokeCredential(ENV, "u", 50, f)).toBe(false);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(45);
    expect(aborted).toBe(true);
  });
});

describe("requestIceServers: the issue request still has the body {\"ttl\":600} and now sends a body (the revoke has none)", () => {
  it("keeps its shape", async () => {
    const calls: Call[] = [];
    const f: FetchLike = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 201, text: async () => JSON.stringify({ iceServers: [{ urls: "turn:localhost:3478", username: "u", credential: "c" }] }) }; };
    await requestIceServers(ENV, 600, 5000, f);
    expect(calls[0]!.init.body).toBe('{"ttl":600}');
  });
});
