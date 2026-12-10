import { describe, expect, it } from "vitest";
import { requestIceServers, type FetchLike } from "../../src/turn";

// Source for the request: Cloudflare Realtime TURN docs, "Generate credentials" (read 2026-12-06):
// POST https://rtc.live.cloudflare.com/v1/turn/keys/{key_id}/credentials/generate-ice-servers,
// header Authorization: Bearer <API token>, body {"ttl": <seconds>}, answer 201 {"iceServers": [...]}.
// Source for the 600 s lifetime and the 5 s timeout: spec, section "TURN credentials" and "Failure modes".
const ENV = { TURN_KEY_ID: "key-1", TURN_KEY_API_TOKEN: "secret-token-xyz" };
const ICE = [
  { urls: ["stun:stun.cloudflare.com:3478"] },
  { urls: ["turn:localhost:3478?transport=udp"], username: "u", credential: "c" },
];
const reply = (status: number, body: string): FetchLike => async () => ({ ok: status >= 200 && status < 300, status, text: async () => body });

describe("requestIceServers", () => {
  it("calls the API once with key ID, bearer token and ttl 600, and returns the ICE servers", async () => {
    const calls: { url: string; init: Parameters<FetchLike>[1] }[] = [];
    const f: FetchLike = async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 201, text: async () => JSON.stringify({ iceServers: ICE }) };
    };
    expect(await requestIceServers(ENV, 600, 5000, f)).toEqual(ICE);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://rtc.live.cloudflare.com/v1/turn/keys/key-1/credentials/generate-ice-servers");
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.headers.Authorization).toBe("Bearer secret-token-xyz");
    expect(calls[0]!.init.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(calls[0]!.init.body ?? "")).toEqual({ ttl: 600 });
  });

  it("returns null without a request when a secret is missing or empty", async () => {
    let n = 0;
    const f: FetchLike = async () => { n++; return { ok: true, status: 201, text: async () => "{}" }; };
    expect(await requestIceServers({ TURN_KEY_API_TOKEN: "x" }, 600, 5000, f)).toBeNull();
    expect(await requestIceServers({ TURN_KEY_ID: "x" }, 600, 5000, f)).toBeNull();
    expect(await requestIceServers({ TURN_KEY_ID: "", TURN_KEY_API_TOKEN: "x" }, 600, 5000, f)).toBeNull();
    expect(n).toBe(0);
  });

  it("returns null on HTTP 500 with a body", async () => {
    expect(await requestIceServers(ENV, 600, 5000, reply(500, '{"error":"secret-token-xyz leaked"}'))).toBeNull();
  });

  it("returns null for a non-2xx status even when the body has the documented shape", async () => {
    for (const status of [500, 404, 401, 302]) {
      expect(await requestIceServers(ENV, 600, 5000, reply(status, JSON.stringify({ iceServers: ICE }))), String(status)).toBeNull();
    }
  });

  it("returns null when the fetch throws", async () => {
    const f: FetchLike = async () => { throw new Error("network down"); };
    expect(await requestIceServers(ENV, 600, 5000, f)).toBeNull();
  });

  it("returns null when the provider does not answer within the timeout, and aborts the request", async () => {
    let aborted = false;
    const f: FetchLike = (_u, init) => new Promise((_res, rej) => { init.signal.addEventListener("abort", () => { aborted = true; rej(new Error("aborted")); }); });
    const t0 = Date.now();
    expect(await requestIceServers(ENV, 600, 50, f)).toBeNull();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(45);
    expect(aborted).toBe(true);
  });

  it("returns null when the provider ignores the abort and never answers", async () => {
    const f: FetchLike = () => new Promise(() => {});
    expect(await requestIceServers(ENV, 600, 30, f)).toBeNull();
  });

  it("returns null for answers that are not the documented shape", async () => {
    for (const body of ["", "not json", "null", "[]", "{}", '{"iceServers":{}}', '{"iceServers":[]}', '{"iceServers":[{"urls":5}]}', '{"iceServers":[{"urls":["a"],"username":5}]}', '{"iceServers":[{}]}']) {
      expect(await requestIceServers(ENV, 600, 5000, reply(201, body)), body).toBeNull();
    }
  });

  it("copies only the documented fields and drops unknown ones", async () => {
    const body = JSON.stringify({ iceServers: [{ urls: "turn:localhost:3478", username: "u", credential: "c", extra: "x" }], other: 1 });
    expect(await requestIceServers(ENV, 600, 5000, reply(201, body))).toEqual([{ urls: "turn:localhost:3478", username: "u", credential: "c" }]);
  });
});
