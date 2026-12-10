// Criterion 49 (owner's decision of 2026-12-08, D3; spec "Decided", row "Committed defaults"): a deploy of the committed wrangler.jsonc, without the values of phase P7, refuses every upgrade.
// Oracle: the spec rows named above, never the value of the file under test: the origin list is the empty string, and every namespace_id is a placeholder that the comment of the file names.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const text = readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8");
const comments = text.split("\n").filter((l) => /^\s*\/\//.test(l)).join("\n");
const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, "")) as { vars: Record<string, unknown>; ratelimits: { name: string; namespace_id: string }[] };

describe("criterion 49: committed defaults of signal/wrangler.jsonc", () => {
  it("vars.ALLOWED_ORIGINS is the empty string", () => {
    expect(config.vars.ALLOWED_ORIGINS).toBe("");
  });
  it("the file has the three ratelimit bindings, and each namespace_id is a placeholder that the comment of the file names as such", () => {
    expect(config.ratelimits.map((r) => r.name)).toEqual(["RL_CONNECT", "RL_TURN", "RL_MAILBOX"]);
    const named = comments.match(/placeholder[^\n]*?namespace_id[^\n]*/gi)?.join("\n") ?? "";
    expect(named, "the comment names the namespace_id placeholders").not.toBe("");
    for (const r of config.ratelimits) expect(comments, `placeholder ${r.namespace_id} of ${r.name}`).toContain(r.namespace_id);
    expect(new Set(config.ratelimits.map((r) => r.namespace_id)).size, "distinct placeholders").toBe(3);
  });
  // Spec, "Decided", row `RELAY_MODE`: "The committed `signal/wrangler.jsonc` holds `turn`, the owner's decision D9 of 2026-12-09, until the owner decides".
  it("vars.RELAY_MODE is turn (owner decision D9: the committed default follows the TURN cap until the owner decides on `ws`)", () => {
    expect(config.vars.RELAY_MODE).toBe("turn");
  });
  it("the committed file names no local origin as a default", () => {
    expect(text).not.toMatch(/localhost/);
  });
});
