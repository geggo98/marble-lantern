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

  const wrangler = () => JSON.parse(text(join(ROOT, "wrangler.jsonc")).replace(/^\s*\/\/.*$/gm, "")) as Record<string, unknown>;

  it("the wrangler configuration disables observability", () => {
    expect(wrangler().observability).toEqual({ enabled: false });
  });

  // Spec, "Decided", row "Public routes": a deploy from signal/ publishes no workers.dev hostname and no preview URL.
  it("the wrangler configuration publishes no workers.dev hostname and no preview URL", () => {
    expect(wrangler().workers_dev).toBe(false);
    expect(wrangler().preview_urls).toBe(false);
  });

  it("signal/src contains no console call", () => {
    const src = files.filter((f) => relative(ROOT, f).startsWith("src/"));
    expect(src.length).toBeGreaterThan(0);
    for (const f of src) expect(text(f), f).not.toMatch(/\bconsole\s*\./);
  });

  // G2-8: expected hosts from criterion 21 of the signal-worker spec; the scan failed on a link in signal/README.md (contribution: the foreign-host branch).
  it("no hostname other than localhost,Cloudflare's STUN host and the TURN API host", () => {
    const allowed = new Set(["localhost", "stun.cloudflare.com", "rtc.live.cloudflare.com"]);
    // matches:  https://rtc.live.cloudflare.com/v1/...   wss://host   stun:stun.cloudflare.com:3478   turn:localhost:3478
    const re = /\b(?:https?|wss?):\/\/(?<h1>[A-Za-z0-9.-]+)|\b(?:stuns?|turns?):(?<h2>[A-Za-z0-9.-]+)/g;
    let seen = 0;
    for (const f of files) {
      if (!/\.(ts|json|jsonc|md|toml)$/.test(f) || relative(ROOT, f).startsWith("test/pure/static")) continue;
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

// Criterion 40 (proposal), spec section "Security goals", bounds C1 and C2: signal/src/ runs no code that a
// request supplies, and imports at run time only its own modules and `cloudflare:workers`.
// The expected rule comes from the spec; the self-check below proves that the scanner can find each violation.
/**
 * Removes comments but keeps string and template literals, so a comment marker inside a string cannot hide code.
 * A quote string ends at its closing quote or, if unterminated, at the line end (so a quote inside a regular
 * expression literal cannot swallow later lines).
 */
const noComments = (src: string): string => {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    const next = src[i + 1];
    if (c === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 2;
      out += " ";
    } else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && (c === "`" || src[j] !== "\n")) j += src[j] === "\\" ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
};

/** Returns one line per violation of C1 or C2 in a TypeScript source text. */
export function violations(source: string): string[] {
  const src = noComments(source);
  const found: string[] = [];
  // Any mention of the names counts, not only a call: `const e = eval`, `eval?.(x)`, `new F(x)` after `F = Function`.
  if (/\beval\b|["'`]eval["'`]/.test(src)) found.push("eval");
  // `.constructor` and `["constructor"]` reach the Function constructor of any function; a class `constructor(` declaration stays allowed.
  if (/\bFunction\b|\.\s*constructor\b|\[\s*["'`]constructor["'`]\s*\]/.test(src)) found.push("Function constructor");
  if (/\bimport\s*\(/.test(src)) found.push("dynamic import");
  if (/\bset(?:Timeout|Interval)\s*\(\s*(["'`])/.test(src)) found.push("timer with string");
  // matches:  import { a } from "./a";   import type { X } from "cloudflare:workers";   export * from "pkg";   import "side";
  const re = /\b(?:import|export)\b(?:[^;"'`]*?\bfrom\s*|\s*)(["'])(?<spec>[^"'`]*)\1/g;
  for (const m of src.matchAll(re)) {
    const spec = m.groups!.spec!;
    if (!/^\.\/[A-Za-z0-9_-]+$/.test(spec) && spec !== "cloudflare:workers") found.push(`import ${spec}`);
  }
  // matches:  import fs = require("node:fs");   const _ = require("lodash");   require(name)
  const req = /\brequire\s*\(\s*(?:(["'])(?<spec>[^"'`]*)\1)?/g;
  for (const m of src.matchAll(req)) {
    const spec = m.groups!.spec;
    if (spec === undefined) found.push("require with a computed name");
    else if (!/^\.\/[A-Za-z0-9_-]+$/.test(spec) && spec !== "cloudflare:workers") found.push(`import ${spec}`);
  }
  return found;
}

describe("criterion 40: no code that a request supplies, no npm package at run time (spec, goal c, C1 and C2)", () => {
  const src = files.filter((f) => /^src\/[^/]+\.ts$/.test(relative(ROOT, f)));
  it("the scan sees the source files (count first)", () => {
    expect(src.length).toBeGreaterThanOrEqual(6);
  });
  it("signal/src has no violation", () => {
    for (const f of src) expect(violations(text(f)), relative(ROOT, f)).toEqual([]);
  });
  it("the scanner finds each violation (self-check of the filter)", () => {
    expect(violations('eval("1")')).toEqual(["eval"]);
    expect(violations('const f = new Function("a", "return a");')).toEqual(["Function constructor"]);
    expect(violations('const f = Function("return 1");')).toEqual(["Function constructor"]);
    expect(violations('const m = await import("x");')).toEqual(["dynamic import"]);
    expect(violations('setTimeout("run()", 1);')).toEqual(["timer with string"]);
    expect(violations("setInterval(`run()`, 1);")).toEqual(["timer with string"]);
    expect(violations('import _ from "lodash";')).toEqual(["import lodash"]);
    expect(violations('import "side-effect";')).toEqual(["import side-effect"]);
    expect(violations('export * from "pkg";')).toEqual(["import pkg"]);
    expect(violations('import {\n  a,\n  b,\n} from "node:fs";')).toEqual(["import node:fs"]);
    expect(violations('import { a } from "../up";')).toEqual(["import ../up"]);
  });
  // N3: expected value from spec C1 and criterion 40 ("no eval, no Function constructor"); contribution: the reference forms of eval and Function, which the call patterns missed.
  it("the scanner finds eval and Function when they are referenced without a direct call", () => {
    for (const code of [
      "const e = eval; e(x);",
      "eval?.(x);",
      "globalThis[\"eval\"](x);",
      "globalThis.eval(x);",
      "const F = Function; new F(x)();",
      "Reflect.construct(Function, [x]);",
      "(function () {}).constructor(x)();",
      "x[\"constructor\"](y);",
    ]) expect(violations(code), code).not.toEqual([]);
  });
  // RR-C2: expected value from spec C2 and criterion 40 ("imports only its own modules and cloudflare:workers"); contribution: the TypeScript form `import x = require(...)` and a require() call, which the `from`/quote import pattern missed.
  it("the scanner finds an npm package that enters through require", () => {
    expect(violations('import fs = require("node:fs");')).toEqual(["import node:fs"]);
    expect(violations('const _ = require("lodash");')).toEqual(["import lodash"]);
    expect(violations('declare const require: (s: string) => unknown; export const probeDep = require("ws");')).toEqual(["import ws"]);
    expect(violations('import a = require("./a");\nconst b = require("cloudflare:workers");')).toEqual([]);
  });
  // RR-C1: expected value from spec C1 and criterion 40 ("no eval ... in signal/src"); contribution: code between two string literals that contain a comment marker stays visible to the scan (the old comment stripper removed it).
  it("the scanner still sees eval when string literals contain comment markers", () => {
    for (const code of [
      'const a = "/*"; eval(x); const b = "*/";',
      'const u = "a //"; eval(x);',
      "const a = '/*'; eval(x); const b = '*/';",
      "const a = `/*`; eval(x); const b = `*/`;",
      'const a = "\\"/*"; eval(x); const b = "*/";',
    ]) expect(violations(code), code).toEqual(["eval"]);
  });
  it("a comment marker inside a string does not hide a comment that follows", () => {
    expect(violations('const a = "x"; // eval(1)\nconst b = "/*"; /* import("y") */')).toEqual([]);
  });
  it("the scanner passes what the spec allows", () => {
    expect(violations('import { a } from "./a";\nimport type { X } from "./x";\nimport { DurableObject } from "cloudflare:workers";')).toEqual([]);
    expect(violations('import {\n  a,\n  b,\n} from "./limits";\nexport { Rendezvous } from "./rendezvous";')).toEqual([]);
    expect(violations("setTimeout(() => {}, 5);\nclearTimeout(t);")).toEqual([]);
    expect(violations('// eval("x") and import("y") in a comment\n/* new Function() */')).toEqual([]);
  });
});
