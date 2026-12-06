import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = new URL("../..", import.meta.url).pathname;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (["node_modules", "spike-teavm", ".wrangler", "package-lock.json"].includes(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const files = walk(ROOT);
const text = (p: string) => readFileSync(p, "utf8");

describe("criterion 21: static checks (plan; ADR 0005)", () => {
  it("the check sees the files it should (filter validation: count first)", () => {
    const rel = files.map((f) => relative(ROOT, f));
    expect(rel).toContain("wrangler.jsonc");
    expect(rel).toContain("src/index.ts");
    expect(rel).toContain("src/rendezvous.ts");
    expect(rel).toContain("src/protocol.ts");
    expect(rel.filter((f) => f.startsWith("src/")).length).toBeGreaterThanOrEqual(5);
    expect(rel.some((f) => f.includes("spike-teavm"))).toBe(false);
  });

  it("the wrangler configuration disables observability", () => {
    const cfg = text(join(ROOT, "wrangler.jsonc")).replace(/^\s*\/\/.*$/gm, "");
    expect(JSON.parse(cfg).observability).toEqual({ enabled: false });
  });

  it("signal/src contains no console call", () => {
    const src = files.filter((f) => relative(ROOT, f).startsWith("src/"));
    expect(src.length).toBeGreaterThan(0);
    for (const f of src) expect(text(f), f).not.toMatch(/\bconsole\s*\./);
  });

  it("no hostname other than localhost, Cloudflare's STUN host and the TURN API host", () => {
    const allowed = new Set(["localhost", "stun.cloudflare.com", "rtc.live.cloudflare.com"]);
    // matches:  https://rtc.live.cloudflare.com/v1/...   wss://host   stun:stun.cloudflare.com:3478   turn:localhost:3478
    const re = /\b(?:https?|wss?):\/\/(?<h1>[A-Za-z0-9.-]+)|\b(?:stuns?|turns?):(?<h2>[A-Za-z0-9.-]+)/g;
    let seen = 0;
    for (const f of files) {
      if (!/\.(ts|jsonc?|md|toml|d\.ts)$/.test(f) || relative(ROOT, f).startsWith("test/pure/static")) continue;
      for (const m of text(f).matchAll(re)) {
        seen++;
        const host = m.groups!.h1 ?? m.groups!.h2!;
        expect(allowed.has(host), `${relative(ROOT, f)}: ${m[0]}`).toBe(true);
      }
    }
    expect(seen).toBeGreaterThan(5); // the scan found URLs at all
  });

  it("the scanner flags a foreign host (self-check of the filter)", () => {
    const re = /\b(?:https?|wss?):\/\/(?<h1>[A-Za-z0-9.-]+)/g;
    expect([..."see https://example.org/x".matchAll(re)].map((m) => m.groups!.h1)).toEqual(["example.org"]);
  });

  it("the wrangler configuration holds no account ID, secret or real route", () => {
    const cfg = text(join(ROOT, "wrangler.jsonc"));
    expect(cfg).not.toMatch(/account_id|routes?"|zone_|TURN_KEY_API_TOKEN"\s*:|RL_PEPPER"\s*:/);
    expect(cfg).not.toMatch(/\b[0-9a-f]{32}\b/);
  });
});
