// The throwaway Worker of signal/tools/jurisdiction-probe answers whether the account accepts a Durable Object in the jurisdiction `eu`.
// Oracle: signal/README.md, "Test whether the Free plan accepts eu": one result per namespace, `ok` when a write and read in the object succeed, else the error text.
import { describe, expect, it } from "vitest";
import worker, { Probe } from "../../tools/jurisdiction-probe/probe.mjs";

function namespace(label: string, fail?: string) {
  return {
    idFromName: (name: string) => `${label}:${name}`,
    get: (id: string) => ({
      fetch: async () => {
        if (fail !== undefined) throw new Error(fail);
        return new Response(`row of ${id}`);
      },
    }),
  };
}
const ask = async (env: unknown) => (await worker.fetch(new Request("http://localhost/"), env)).json();

describe("jurisdiction probe", () => {
  it("both namespaces work", async () => {
    const env = { PROBE: { ...namespace("plain"), jurisdiction: (j: string) => namespace(j) } };
    expect(await ask(env)).toEqual({ plain: "ok: row of plain:probe", eu: "ok: row of eu:probe" });
  });
  it("a refused jurisdiction shows its error, and the control without one still answers", async () => {
    const env = { PROBE: { ...namespace("plain"), jurisdiction: () => namespace("eu", "not on this plan") } };
    expect(await ask(env)).toEqual({ plain: "ok: row of plain:probe", eu: "failed: Error: not on this plan" });
  });
  it("a jurisdiction() call that throws shows its error", async () => {
    const env = {
      PROBE: {
        ...namespace("plain"),
        jurisdiction: () => {
          throw new Error("no jurisdiction here");
        },
      },
    };
    expect(await ask(env)).toEqual({ plain: "ok: row of plain:probe", eu: "failed: Error: no jurisdiction here" });
  });
  it("the object writes one row and returns it", async () => {
    const sql: string[] = [];
    const state = {
      storage: {
        sql: {
          exec: (q: string) => {
            sql.push(q.split(" ")[0]!);
            return { one: () => ({ n: 1 }) };
          },
        },
      },
    };
    expect(await (await new Probe(state).fetch()).text()).toBe("row 1");
    expect(sql).toEqual(["CREATE", "INSERT", "SELECT"]);
  });
});
