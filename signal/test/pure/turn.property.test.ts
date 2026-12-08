// Property-based tests of the TURN provider client (src/turn.ts).
// Oracles:
//  - the request: Cloudflare Realtime TURN docs, "Generate credentials" (as quoted in test/pure/turn.test.ts): POST to the
//    one URL below, header Authorization and Content-Type, body {"ttl": 600}; spec "TURN credentials" (redirects are
//    failures: redirect "manual").
//  - the answer: the W3C RTCIceServer dictionary (urls, username, credential) and spec goal c, O9: only these three
//    fields reach a client; anything else in the answer is dropped, and an answer that is not an array of such objects
//    is a failure (null).
//  - secrets: spec goal c, O8: nothing of the provider's error or text is returned; the caller gets null.
import { describe, expect, it } from "vitest";
import { requestIceServers, type FetchLike } from "../../src/turn";
import { fc, params } from "../support/prop";

const TOKEN = "tok-SECRET-0123456789";
const keyId = fc.stringMatching(/^[0-9a-zA-Z]{1,40}$/);

const answer = (status: number, body: string): FetchLike => async () => ({ ok: status >= 200 && status < 300, status, text: async () => body });

const url = fc.string({ minLength: 1, maxLength: 20 });
const extras = fc.dictionary(fc.string({ minLength: 1, maxLength: 5 }).map((k) => `x_${k}`), fc.jsonValue(), { maxKeys: 3 });
const validServer = fc.record(
  {
    urls: fc.oneof(url, fc.array(url, { minLength: 1, maxLength: 3 })),
    username: fc.string({ maxLength: 12 }),
    credential: fc.string({ maxLength: 12 }),
  },
  { requiredKeys: ["urls"] },
);

describe("requestIceServers, generated provider answers", () => {
  // Oracle: RTCIceServer. Contribution: drives `typeof o.credential !== "string"`, the non-object and null element branches and the empty `urls` array of cleanIceServer.
  it("a valid answer reaches the caller with only urls, username and credential, in order, whatever else the provider adds", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.tuple(validServer, extras), { minLength: 1, maxLength: 4 }), extras, async (list, top) => {
        const body = JSON.stringify({ ...top, iceServers: list.map(([s, x]) => ({ ...x, ...s })) });
        const got = await requestIceServers({ TURN_KEY_ID: "k1", TURN_KEY_API_TOKEN: TOKEN }, 600, 5000, answer(201, body));
        expect(got).toEqual(list.map(([s]) => s));
        for (const s of got!) expect(Object.keys(s).every((k) => ["urls", "username", "credential"].includes(k))).toBe(true);
      }),
      params(300),
    );
  });

  it("one bad element makes the whole answer a failure: wrong type of urls, username or credential, an empty urls array, a non-object element", async () => {
    const bad = fc.oneof(
      fc.record({ urls: fc.oneof(fc.integer(), fc.constant(null), fc.constant([]), fc.array(fc.integer(), { minLength: 1, maxLength: 2 }), fc.dictionary(fc.string(), fc.string(), { maxKeys: 1 })) }),
      fc.record({ urls: url, username: fc.oneof(fc.integer(), fc.constant(null), fc.boolean(), fc.array(fc.string(), { maxLength: 1 })) }),
      fc.record({ urls: url, credential: fc.oneof(fc.integer(), fc.constant(null), fc.boolean(), fc.array(fc.string(), { maxLength: 1 })) }),
      fc.oneof(fc.integer(), fc.string(), fc.constant(null), fc.boolean(), fc.array(fc.string(), { maxLength: 2 })),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(validServer, { maxLength: 3 }), bad, fc.nat(3), async (good, b, at) => {
        const list: unknown[] = [...good];
        list.splice(Math.min(at, list.length), 0, b);
        expect(await requestIceServers({ TURN_KEY_ID: "k1", TURN_KEY_API_TOKEN: TOKEN }, 600, 5000, answer(201, JSON.stringify({ iceServers: list })))).toBeNull();
      }),
      params(400),
    );
  });

  it("an answer whose iceServers is missing, empty or no array, or whose top level is no object, is a failure", async () => {
    const notList = fc.oneof(fc.constant(undefined), fc.constant([]), fc.constant(null), fc.integer(), fc.string(), fc.boolean(), fc.dictionary(fc.string({ maxLength: 4 }), fc.jsonValue(), { maxKeys: 3 }));
    await fc.assert(
      fc.asyncProperty(notList, async (v) => {
        const body = JSON.stringify({ iceServers: v });
        expect(await requestIceServers({ TURN_KEY_ID: "k1", TURN_KEY_API_TOKEN: TOKEN }, 600, 5000, answer(201, body))).toBeNull();
      }),
      params(200),
    );
    for (const top of ["null", "3", '"s"', "true", "[]", '[{"urls":"a"}]']) {
      expect(await requestIceServers({ TURN_KEY_ID: "k1", TURN_KEY_API_TOKEN: TOKEN }, 600, 5000, answer(201, top)), top).toBeNull();
    }
  });

  it("O9: an ICE server whose urls sits only under an own '__proto__' key is no ICE server", async () => {
    const body = '{"iceServers":[{"__proto__":{"urls":"turn:localhost:3478"}}]}';
    expect(await requestIceServers({ TURN_KEY_ID: "k1", TURN_KEY_API_TOKEN: TOKEN }, 600, 5000, answer(201, body))).toBeNull();
    const top = '{"__proto__":{"iceServers":[{"urls":"turn:localhost:3478"}]}}';
    expect(await requestIceServers({ TURN_KEY_ID: "k1", TURN_KEY_API_TOKEN: TOKEN }, 600, 5000, answer(201, top))).toBeNull();
    expect(({} as Record<string, unknown>).urls).toBeUndefined(); // nothing was polluted
  });

  it("never throws and never returns the provider's text: any body, any status, any rejection gives null or a clean list", async () => {
    const bodies = fc.oneof(fc.string({ unit: "binary", maxLength: 100 }), fc.jsonValue().map((v) => JSON.stringify(v)), fc.json());
    await fc.assert(
      fc.asyncProperty(bodies, fc.constantFrom(200, 201, 204, 301, 302, 400, 403, 404, 429, 500, 503), async (body, status) => {
        const got = await requestIceServers({ TURN_KEY_ID: "k1", TURN_KEY_API_TOKEN: TOKEN }, 600, 5000, answer(status, body));
        if (got !== null) {
          expect(status >= 200 && status < 300).toBe(true);
          expect(got.length).toBeGreaterThan(0);
        }
      }),
      params(500),
    );
  });

  // Oracle: spec "Failure modes" and goal c: a non-2xx status is a provider failure even when its body looks like a valid answer (an error page must not be taken for credentials).
  it("a valid-looking body with any non-2xx status gives null", async () => {
    const body = JSON.stringify({ iceServers: [{ urls: "turn:localhost:3478", username: "u", credential: "c" }] });
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.integer({ min: 100, max: 199 }), fc.integer({ min: 300, max: 599 })), async (status) => {
        expect(await requestIceServers({ TURN_KEY_ID: "k1", TURN_KEY_API_TOKEN: TOKEN }, 600, 5000, answer(status, body))).toBeNull();
      }),
      params(200),
    );
    for (const status of [200, 201, 204, 299]) expect(await requestIceServers({ TURN_KEY_ID: "k1", TURN_KEY_API_TOKEN: TOKEN }, 600, 5000, answer(status, body)), `${status}`).not.toBeNull();
  });

  // Oracle: spec goal c, O8. Provider failures that carry the API token: rejection, 403 body, 302 with Location. One call each, null result.
  it("O8: a rejection or an answer that contains the API token gives null, one provider call, and the token appears in nothing returned", async () => {
    const cases: { name: string; f: () => FetchLike }[] = [
      { name: "reject with the token in the message", f: () => async () => { throw new Error(`Authorization: Bearer ${TOKEN}`); } },
      { name: "reject with a non-Error value", f: () => async () => { throw TOKEN; } }, // eslint-disable-line no-throw-literal
      { name: "403 with the token in the body", f: () => answer(403, `{"error":"bad token ${TOKEN}"}`) },
      { name: "302 with a Location", f: () => async () => ({ ok: false, status: 302, text: async () => TOKEN }) },
      { name: "text() rejects", f: () => async () => ({ ok: true, status: 201, text: async () => { throw new Error(TOKEN); } }) },
    ];
    for (const c of cases) {
      let calls = 0;
      const inner = c.f();
      const f: FetchLike = (u, i) => { calls++; return inner(u, i); };
      const got = await requestIceServers({ TURN_KEY_ID: "k1", TURN_KEY_API_TOKEN: TOKEN }, 600, 5000, f);
      expect(got, c.name).toBeNull();
      expect(calls, c.name).toBe(1);
      expect(JSON.stringify(got)).not.toContain(TOKEN);
    }
  });

  // Contribution: closes the `text.length > MAX_ANSWER_CHARS` true outcome. Oracle: the module's documented bound of 65,536 characters (src/turn.ts) is the stated cost bound of spec goal a; ON point 65,536 accepted, OFF point 65,537 refused.
  it("ON and OFF point of the answer size: 65,536 characters are read, 65,537 are a failure", async () => {
    const base = JSON.stringify({ iceServers: [{ urls: "turn:localhost:3478" }] });
    const padded = (n: number) => base + " ".repeat(n - base.length);
    expect(await requestIceServers({ TURN_KEY_ID: "k1", TURN_KEY_API_TOKEN: TOKEN }, 600, 5000, answer(201, padded(65_536)))).toEqual([{ urls: "turn:localhost:3478" }]);
    expect(await requestIceServers({ TURN_KEY_ID: "k1", TURN_KEY_API_TOKEN: TOKEN }, 600, 5000, answer(201, padded(65_537)))).toBeNull();
  });
});

describe("requestIceServers, the request", () => {
  // Oracle: Cloudflare docs request form. Hostile TURN_KEY_ID values (path segments, query, fragment) must not change host, path shape or method.
  it("O7: one call with the constant origin and path shape, POST, two headers, body {ttl}, redirect 'manual'; a key ID cannot add a path segment or a query", async () => {
    const hostile = fc.oneof(keyId, fc.string({ unit: "binary", minLength: 1, maxLength: 30 }).filter((s) => s !== "." && s !== ".." && !/[\ud800-\udfff]/.test(s)));
    await fc.assert(
      fc.asyncProperty(hostile, fc.integer({ min: 1, max: 86400 }), async (kid, ttl) => {
        const calls: { url: string; init: Parameters<FetchLike>[1] }[] = [];
        const f: FetchLike = async (u, init) => { calls.push({ url: u, init }); return { ok: true, status: 201, text: async () => '{"iceServers":[{"urls":"a"}]}' }; };
        await requestIceServers({ TURN_KEY_ID: kid, TURN_KEY_API_TOKEN: TOKEN }, ttl, 5000, f);
        expect(calls).toHaveLength(1);
        const c = calls[0]!;
        const u = new URL(c.url);
        expect(u.origin).toBe("https://rtc.live.cloudflare.com");
        expect(u.search).toBe("");
        expect(u.hash).toBe("");
        // /v1/turn/keys/<one segment>/credentials/generate-ice-servers
        const segs = u.pathname.split("/");
        expect(segs).toHaveLength(7);
        expect([segs[1], segs[2], segs[3], segs[5], segs[6]]).toEqual(["v1", "turn", "keys", "credentials", "generate-ice-servers"]);
        expect(decodeURIComponent(segs[4]!)).toBe(kid);
        expect(c.init.method).toBe("POST");
        expect(c.init.redirect).toBe("manual");
        expect(Object.keys(c.init.headers).sort()).toEqual(["Authorization", "Content-Type"]);
        expect(c.init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
        expect(c.init.body).toBe(`{"ttl":${ttl}}`);
        expect(c.url).not.toContain(TOKEN);
      }),
      params(300),
    );
  });

  it("a missing or empty secret makes no call at all", async () => {
    const maybe = fc.oneof(fc.constant(undefined), fc.constant(""));
    await fc.assert(
      fc.asyncProperty(maybe, maybe, fc.boolean(), async (a, b, which) => {
        let n = 0;
        const f: FetchLike = async () => { n++; return { ok: true, status: 201, text: async () => "{}" }; };
        const env = which ? { TURN_KEY_ID: a, TURN_KEY_API_TOKEN: "x" } : { TURN_KEY_ID: "x", TURN_KEY_API_TOKEN: b };
        expect(await requestIceServers(env, 600, 5000, f)).toBeNull();
        expect(n).toBe(0);
      }),
      params(50),
    );
  });
});
