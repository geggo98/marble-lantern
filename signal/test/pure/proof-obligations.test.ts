// Claim A, W-L1 at the level of the provider client: the one outbound request keeps its host, scheme and path structure, whatever the key ID holds.
// Oracle: RFC 3986, section 3.3 (a path segment holds no "/", "?" or "#" that was not percent-encoded) and spec "TURN credentials" bullet 4 (the request carries the key ID in
// its URL; the provider host is fixed): ADR 0005, "Switching the backend". The key ID is the owner's binding, not a client value, so this is a guard against a mistyped or hostile
// binding (cost: a request to a wrong path), not against an outsider.
// Contribution: the `encodeURIComponent(keyId)` of requestIceServers, which the property test of turn.property.test.ts leaves out (it draws key IDs of letters and digits only).
// Determinism: the seed of fast-check is fixed and logged (test/support/prop.ts).
import { describe, expect, it } from "vitest";
import { requestIceServers, type FetchLike } from "../../src/turn";
import { fc, params } from "../support/prop";

const okBody = JSON.stringify({ iceServers: [{ urls: ["turn:localhost:3478"], username: "u", credential: "c" }] });

describe("W-L1: the provider URL keeps its structure for every key ID", () => {
  it("for any key ID the request goes to https://rtc.live.cloudflare.com, the path has the seven segments of the documented form, and the key ID decodes back to itself", async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 40, unit: "binary" }), async (keyId) => {
        const urls: string[] = [];
        const f: FetchLike = async (url) => (urls.push(url), { ok: true, status: 201, text: async () => okBody });
        await requestIceServers({ TURN_KEY_ID: keyId, TURN_KEY_API_TOKEN: "t" }, 600, 5000, f);
        for (const raw of urls) {
          const u = new URL(raw);
          expect(u.origin).toBe("https://rtc.live.cloudflare.com");
          expect([u.search, u.hash, u.username, u.password]).toEqual(["", "", "", ""]);
          const parts = u.pathname.split("/");
          expect(parts, raw).toHaveLength(7);
          expect([parts[1], parts[2], parts[3], parts[5], parts[6]]).toEqual(["v1", "turn", "keys", "credentials", "generate-ice-servers"]);
          expect(decodeURIComponent(parts[4]!)).toBe(keyId);
        }
      }),
      params(300),
    );
  });
  it("positive control: a key ID with a slash, a question mark and a hash makes one request, and none of the three splits the path", async () => {
    const urls: string[] = [];
    const f: FetchLike = async (url) => (urls.push(url), { ok: true, status: 201, text: async () => okBody });
    await requestIceServers({ TURN_KEY_ID: "a/b?c#d", TURN_KEY_API_TOKEN: "t" }, 600, 5000, f);
    expect(urls).toEqual(["https://rtc.live.cloudflare.com/v1/turn/keys/a%2Fb%3Fc%23d/credentials/generate-ice-servers"]);
  });
});
