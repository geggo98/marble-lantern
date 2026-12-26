// DO_JURISDICTION selects the jurisdiction of the one Durable Object (ADR 0005, "Requirements for P7", condition 4; signal/README.md, "Decision: jurisdiction of the Durable Object").
// Oracle: that README section: unset addresses the object named v2 without a jurisdiction, `eu` addresses it through env.RENDEZVOUS.jurisdiction("eu"), any other value refuses every upgrade with 500.
// Local workerd implements no jurisdiction, so a recording stand-in takes the place of the namespace; no production code is changed or hooked.
import { describe, expect, it } from "vitest";
import worker from "../../src/index";
import { rendezvousStub, type Env } from "../../src/rendezvous";

function fakeEnv(jurisdiction: string | undefined) {
  const calls: string[] = [];
  const namespace = (label: string) => ({
    idFromName: (name: string) => `${label}:${name}`,
    get: (id: string) => ({
      fetch: async () => {
        calls.push(`fetch ${id}`);
        return new Response(null, { status: 204 });
      },
    }),
    jurisdiction: (j: string) => {
      calls.push(`${label}.jurisdiction ${j}`);
      return namespace(j);
    },
  });
  let limiterAsked = 0;
  const env = {
    RENDEZVOUS: namespace("plain"),
    RL_CONNECT: { limit: async () => ({ success: ++limiterAsked > 0 }) },
    ALLOWED_ORIGINS: "http://localhost:5173",
    RELAY_MODE: "ws",
    STUN_URLS: "",
    RL_PEPPER: "pepper-for-this-test",
    ...(jurisdiction === undefined ? {} : { DO_JURISDICTION: jurisdiction }),
  } as unknown as Env;
  return { env, calls, limiterAsked: () => limiterAsked };
}

const upgrade = () => new Request("http://localhost/v2/ws", { headers: { Upgrade: "websocket", Origin: "http://localhost:5173" } });

describe("DO_JURISDICTION", () => {
  it("unset: the object named v2, without a jurisdiction", async () => {
    const { env, calls } = fakeEnv(undefined);
    expect((await worker.fetch(upgrade(), env)).status).toBe(204);
    expect(calls).toEqual(["fetch plain:v2"]);
  });

  it("eu: the object ID comes from the namespace of jurisdiction eu", async () => {
    const { env, calls } = fakeEnv("eu");
    expect((await worker.fetch(upgrade(), env)).status).toBe(204);
    expect(calls).toEqual(["plain.jurisdiction eu", "fetch eu:v2"]);
  });

  it.each(["", "EU", "eu ", " eu", "us", "fedramp", "none"])("%j: 500 before the rate limiter and the object, and no stub", async (value) => {
    const { env, calls, limiterAsked } = fakeEnv(value);
    expect((await worker.fetch(upgrade(), env)).status, `DO_JURISDICTION ${JSON.stringify(value)} must refuse the upgrade`).toBe(500);
    expect(limiterAsked()).toBe(0);
    expect(() => rendezvousStub(env)).toThrow("DO_JURISDICTION");
    expect(calls).toEqual([]);
  });
});
