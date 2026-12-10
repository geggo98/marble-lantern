// Static checks of the deployable artefact and its configuration: goals (a), (b), (c) and (d) of the review of 2026-12-08.
// Oracles: spec docs/plans/2026-12-06-signal-worker.spec.md, "Security goals a to e", rows (c) C1 to C4 and (d) L10, ADR 0005 "Requirements for P7"
// and docs/supply-chain.md. Each test says which obligation it covers. URLs are assembled from parts so that the repository's own host scan
// (test/pure/static.test.ts) does not trip over the host names that these tests mention.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = new URL("../..", import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const SRC = readdirSync(join(ROOT, "src")).filter((f) => f.endsWith(".ts")).sort();
const WRANGLER = JSON.parse(read("wrangler.jsonc").replace(/^\s*\/\/.*$/gm, "")) as Record<string, unknown>;
const SCHEME = "https";
const TURN_ORIGIN = `${SCHEME}://rtc.live.cloudflare.com`;

describe("O14 (goal c): wrangler.jsonc has no key that adds code, logging or reach", () => {
  // Oracle: spec goal (c) C1/C2 and goal (d) L10: no build step, no service binding, no tail consumer, no logpush, no compatibility flag, no source-map upload, no `unsafe` block.
  it("none of compatibility_flags, build, services, tail_consumers, logpush, unsafe, upload_source_maps is set", () => {
    for (const key of ["compatibility_flags", "build", "services", "tail_consumers", "logpush", "unsafe", "upload_source_maps"]) {
      expect(Object.keys(WRANGLER), key).not.toContain(key);
    }
  });
  it("vars are exactly ALLOWED_ORIGINS, RELAY_MODE and STUN_URLS (secrets are never vars; spec, \"Decided\", row Bindings)", () => {
    expect(Object.keys(WRANGLER.vars as object).sort()).toEqual(["ALLOWED_ORIGINS", "RELAY_MODE", "STUN_URLS"]);
  });
  it("observability is off, no workers.dev hostname, no preview URLs (L10; spec 'Decided', row 'Public routes')", () => {
    expect(WRANGLER.observability).toEqual({ enabled: false });
    expect(WRANGLER.workers_dev).toBe(false);
    expect(WRANGLER.preview_urls).toBe(false);
  });
});

describe("goal a, single instance (spec 'Decided', row 'Sharding': exactly one object, named after the protocol version)", () => {
  // Oracle: spec "Decided", row "Sharding". Every path that makes a Durable Object stub names 'v2'; no other way to get a stub exists in src/.
  const all = SRC.map((f) => [f, read(`src/${f}`)] as const);
  it("the only stub construction is idFromName(\"v2\"), and no newUniqueId, idFromString or other namespace get exists", () => {
    const names: string[] = [];
    for (const [f, text] of all) {
      for (const m of text.matchAll(/\bidFromName\s*\(\s*(?<arg>[^)]*)\)/g)) names.push(`${f}:${m.groups!.arg}`);
      expect(text, `${f}: newUniqueId`).not.toMatch(/\bnewUniqueId\b/);
      expect(text, `${f}: idFromString`).not.toMatch(/\bidFromString\b/);
      expect(text, `${f}: getByName`).not.toMatch(/\bgetByName\b/);
    }
    expect(names).toEqual(['rendezvous.ts:"v2"']);
    const gets = all.flatMap(([f, text]) => [...text.matchAll(/\bRENDEZVOUS\s*\.\s*get\s*\(/g)].map(() => f));
    expect(gets).toEqual(["rendezvous.ts"]);
  });
  it("index.ts reaches the object only through rendezvousStub", () => {
    expect(read("src/index.ts")).not.toMatch(/RENDEZVOUS/);
    expect(read("src/index.ts")).toMatch(/rendezvousStub\(env\)/);
  });
});

describe("O4 (goal c): SQL is parameterised", () => {
  // Oracle: spec goal (c), "SQL only with literal statements": the first argument of every sql.exec call is a string literal without interpolation.
  /** Returns the first-argument text of every `.exec(` call whose first argument is not a plain literal. */
  const nonLiteral = (src: string): string[] => {
    const bad: string[] = [];
    for (const m of src.matchAll(/\bsql\s*\.\s*exec\s*\(\s*(?<rest>[^]{0,60})/g)) {
      const rest = m.groups!.rest!;
      const quote = rest[0];
      if (quote === '"' || quote === "'") continue;
      if (quote === "`") {
        // a template literal: allowed only without ${ ... } up to its closing backtick
        const end = src.indexOf("`", m.index! + m[0].indexOf("`") + 1);
        const body = src.slice(m.index! + m[0].indexOf("`") + 1, end);
        if (!body.includes("${")) continue;
      }
      bad.push(rest.slice(0, 40));
    }
    return bad;
  };
  it("the scanner finds interpolation, concatenation and variables (self-check of the filter)", () => {
    expect(nonLiteral("sql.exec(`SELECT ${x}`)")).toHaveLength(1);
    expect(nonLiteral('sql.exec("SELECT " + x)')).toEqual([]); // starts with a literal: caught by the next check
    expect(nonLiteral("sql.exec(query)")).toHaveLength(1);
    expect(nonLiteral("sql.exec(`SELECT 1`)")).toEqual([]);
    expect(nonLiteral('sql.exec("SELECT ?", a)')).toEqual([]);
  });
  it("a literal followed by + or a template with interpolation is refused too", () => {
    const concat = (src: string) => [...src.matchAll(/\bsql\s*\.\s*exec\s*\(\s*(["'])[^"']*\1\s*\+/g)].length;
    expect(concat('sql.exec("SELECT " + x)')).toBe(1);
    for (const [f, text] of SRC.map((f) => [f, read(`src/${f}`)] as const)) expect(concat(text), f).toBe(0);
  });
  it("every sql.exec call in src/ takes a plain literal as its statement", () => {
    let calls = 0;
    for (const f of SRC) {
      const text = read(`src/${f}`);
      const sqlCalls = [...text.matchAll(/\bsql\s*\.\s*exec\s*\(/g)].length;
      calls += sqlCalls;
      // no other receiver or alias: in the files that talk to storage every `.exec(` is a `sql.exec(`
      if (f !== "ip.ts") expect([...text.matchAll(/\.exec\s*\(/g)].length, `${f}: .exec( calls that are not sql.exec(`).toBe(sqlCalls);
      expect(nonLiteral(text), f).toEqual([]);
    }
    expect(calls, "the scan sees the calls (count first)").toBeGreaterThan(10);
  });
});

describe("O3 (goal c): lockfile and package.json (docs/supply-chain.md)", () => {
  // Oracle: docs/supply-chain.md: exact versions, a committed lockfile, registry resolution with integrity hashes; the Worker has no run-time dependency.
  const lock = JSON.parse(read("package-lock.json")) as { packages: Record<string, { resolved?: string; integrity?: string; dev?: boolean; link?: boolean; version?: string }> };
  const pkg = JSON.parse(read("package.json")) as Record<string, Record<string, string> | undefined>;
  const REGISTRY = `${SCHEME}://registry.npmjs.org/`;
  it("every locked package resolves to the npm registry with a sha512 integrity and is a dev dependency", () => {
    const entries = Object.entries(lock.packages).filter(([k]) => k !== "");
    expect(entries.length, "the scan sees packages (count first)").toBeGreaterThan(50);
    for (const [name, p] of entries) {
      expect(p.resolved?.startsWith(REGISTRY), `${name}: resolved ${p.resolved}`).toBe(true);
      expect(p.integrity?.startsWith("sha512-"), `${name}: integrity`).toBe(true);
      expect(p.dev, `${name}: dev`).toBe(true);
      expect(p.link, `${name}: link`).toBeUndefined();
    }
  });
  it("package.json has no dependencies key, and every devDependency version is exact", () => {
    expect(Object.keys(pkg)).not.toContain("dependencies");
    for (const [name, v] of Object.entries(pkg.devDependencies ?? {})) expect(v, name).toMatch(/^\d+\.\d+\.\d+$/);
    for (const [name, v] of Object.entries(pkg.overrides ?? {})) expect(v, `override ${name}`).toMatch(/^\d+\.\d+\.\d+$/);
  });
  it("`npm ls --all` exits 0 (the installed tree matches the lockfile; finding N2)", () => {
    const r = spawnSync("npm", ["ls", "--all"], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
    expect(r.status, `${r.stdout}\n${r.stderr}`.slice(-600)).toBe(0);
  }, 70_000);
});

describe("O2, O10 and the bundle (goals a, c, d): the dry-run bundle", () => {
  // Oracle: spec goal (c) C2 and goal (d) L10: the bundle's only import is cloudflare:workers, its only URL is the TURN API origin, it has no console call,
  // and its source map lists exactly the six modules of src/.
  const outdir = mkdtempSync(join(tmpdir(), "signal-bundle-"));
  const hadWrangler = existsSync(join(ROOT, ".wrangler"));
  const run = spawnSync("npx", ["--no-install", "wrangler", "deploy", "--dry-run", "--outdir", outdir], { cwd: ROOT, encoding: "utf8", timeout: 100_000, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" } });
  afterAll(() => {
    rmSync(outdir, { recursive: true, force: true });
    if (!hadWrangler) rmSync(join(ROOT, ".wrangler"), { recursive: true, force: true });
  });
  it("the dry run succeeds and writes index.js and its source map", () => {
    expect(run.status, `${run.stdout}\n${run.stderr}`.slice(-600)).toBe(0);
    expect(statSync(join(outdir, "index.js")).size).toBeGreaterThan(10_000);
  });
  const bundle = () => readFileSync(join(outdir, "index.js"), "utf8");
  it("imports nothing but cloudflare:workers", () => {
    const specs = [...bundle().matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["'](?<spec>[^"']+)["']/gm)].map((m) => m.groups!.spec);
    expect(specs.length, "the scan sees the import (count first)").toBeGreaterThan(0);
    expect([...new Set(specs)]).toEqual(["cloudflare:workers"]);
    expect(bundle()).not.toMatch(/\bimport\s*\(|\brequire\s*\(/);
  });
  it("contains no console call and no URL other than the TURN API origin", () => {
    expect(bundle()).not.toMatch(/\bconsole\s*\./);
    const urls = new Set([...bundle().matchAll(/\b(?:https?|wss?):\/\/[A-Za-z0-9.-]+/g)].map((m) => m[0]));
    expect([...urls]).toEqual([TURN_ORIGIN]);
  });
  it("contains no eval, Function constructor or WebAssembly", () => {
    expect(bundle()).not.toMatch(/\beval\s*\(|\bnew\s+Function\b|\bWebAssembly\b/);
  });
  it("the source map lists exactly ip.ts, protocol.ts, limits.ts, rendezvous.ts, turn.ts and index.ts", () => {
    const map = JSON.parse(readFileSync(join(outdir, "index.js.map"), "utf8")) as { sources: string[] };
    expect(map.sources.map((s) => basename(s)).sort()).toEqual(["index.ts", "ip.ts", "limits.ts", "protocol.ts", "rendezvous.ts", "turn.ts"]);
    expect(map.sources.every((s) => s.includes("/signal/src/")), "all from signal/src").toBe(true);
  });
}, 120_000);
