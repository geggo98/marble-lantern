import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

describe("installed node_modules tree", () => {
  // N2; expected value from package.json "overrides" and package-lock.json (spec: docs/supply-chain.md, "Overrides for security fixes"); contribution: no code branch, guards the install state.
  it("installs the ws version that the override and the lockfile pin", () => {
    const pinned = json("../../package.json").overrides.ws;
    expect(json("../../package-lock.json").packages["node_modules/ws"].version).toBe(pinned);
    expect(json("../../node_modules/ws/package.json").version).toBe(pinned);
  });
});
