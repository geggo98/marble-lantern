/**
 * Static checks on randomness, globals and module boundaries (spec criteria 40, 45), the vector budget and the vector manifest.
 * Source: ADR "Negative tests, Randomness and MAC checks" and spec "Module boundaries".
 *
 * Method: `scan` is a pure function over (path, text) pairs. Each rule is shown red against a planted violation (a string),
 * then the real tree is scanned and must be clean. The scan runs on source text; the same scan on the `vite build` output
 * is in the report of the builder (the module is not yet imported by any chunk).
 *
 * Coverage contribution: none of the module's branches; these tests guard the module's boundary.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, '..', '..'); // web/src
const CRYPTO_DIR = HERE;

interface Source {
  path: string; // relative to web/src, with forward slashes
  text: string;
}
interface Violation {
  rule: string;
  path: string;
  detail: string;
}

const insideCrypto = (p: string) => p.startsWith('online/crypto/');
const isTest = (p: string) => /\.test\.tsx?$/.test(p) || p === 'online/crypto/testkit.ts' || p.startsWith('online/crypto/vectors/');

/** Remove comments and string/template literal contents so that prose does not trigger a rule. Regex literals are not handled; the module has none that matter. */
export function stripNonCode(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    const n = text[i + 1];
    if (c === '/' && n === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && n === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i += 2;
    } else if (c === "'" || c === '"' || c === '`') {
      const q = c;
      out += q;
      i++;
      while (i < text.length && text[i] !== q) {
        if (text[i] === '\\') i++;
        i++;
      }
      out += q;
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const IMPORT_RE = /(?:import|export)\s[^;]*?from\s*(['"])(.+?)\1|import\s*\(\s*(['"])(.+?)\3\s*\)/g;
function imports(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(IMPORT_RE)) out.push((m[2] ?? m[4])!);
  return out;
}

const FORBIDDEN_GLOBALS = /(?<![\w.$])(window|document|navigator|self|indexedDB|localStorage|sessionStorage|Buffer|process)\b(?!\s*:)/;
const CLOCK = /\b(Date\s*\.\s*now|performance\s*\.\s*now|Math\s*\.\s*random)\b/;
const RANDOM_CALLERS = new Set(['online/crypto/compsig.ts', 'online/crypto/compkem.ts', 'online/crypto/seal.ts', 'online/crypto/identity.ts', 'online/crypto/pairing.ts', 'online/crypto/handshake.ts', 'online/crypto/session-values.ts']);

export function scan(sources: Source[]): Violation[] {
  const v: Violation[] = [];
  for (const s of sources) {
    const code = stripNonCode(s.text);
    const add = (rule: string, detail: string) => v.push({ rule, path: s.path, detail });
    // 1. outside the module: no Derand function, sealDerand or recordChannelAt
    if (!insideCrypto(s.path)) {
      for (const m of code.matchAll(/\b\w*Derand\w*\b|\brecordChannelAt\b/g)) add('derand-outside-module', m[0]);
    }
    // 2. nobody assigns to crypto.getRandomValues or globalThis.crypto
    for (const m of code.matchAll(/\bcrypto\s*\.\s*getRandomValues\s*=(?!=)/g)) add('assign-getRandomValues', m[0]);
    for (const m of code.matchAll(/\b(?:globalThis|window|self|global)\s*\.\s*crypto\s*=(?!=)/g)) add('assign-globalThis-crypto', m[0]);
    for (const m of s.text.matchAll(/defineProperty\(\s*(?:globalThis|window|self|global)\s*,\s*['"]crypto['"]/g)) add('define-globalThis-crypto', m[0]);
    for (const m of s.text.matchAll(/stubGlobal\(\s*['"]crypto['"]/g)) add('stub-globalThis-crypto', m[0]);
    // 3. nobody passes a random source to a noble function
    if (/@noble\//.test(s.text)) {
      for (const m of code.matchAll(/\b(randomBytes|rng|randFn)\b/g)) add('noble-random-source', m[0]);
      for (const m of s.text.matchAll(/extraEntropy\s*:\s*(?!rnd32\b|false\b)(\w+)/g)) if (!insideCrypto(s.path) || !isTest(s.path)) add('noble-extraEntropy-source', m[0]);
    }
    // 4. inside the module (not tests): imports, globals, clock
    if (insideCrypto(s.path) && !isTest(s.path)) {
      for (const spec of imports(s.text)) {
        if (/hybrid(\.js)?$/.test(spec)) add('imports-hybrid', spec);
        if (spec.startsWith('node:')) add('imports-node', spec);
        if (spec.startsWith('.') && !/\.ts$/.test(spec)) add('relative-import-without-ts', spec);
        if (!spec.startsWith('.') && !/^@noble\/(post-quantum|curves|hashes)\//.test(spec)) add('imports-outside-allowlist', spec);
        if (/^@noble\/ciphers/.test(spec)) add('imports-ciphers', spec);
      }
      // `self` is also the name of a parameter or property that the spec prescribes (`SessionParams.self`, `subscriptionSet(self, ...)`):
      // it only counts as the global when the file declares no `self:` of its own
      const g = new RegExp(FORBIDDEN_GLOBALS.source.replace('self|', /\bself\s*:/.test(code) ? '' : 'self|')).exec(code);
      if (g) add('forbidden-global', g[0]);
      const c = CLOCK.exec(code);
      if (c) add('clock-or-math-random', c[0]);
      // 5. only random.ts calls getRandomValues; only production wrappers import random.ts
      if (s.path !== 'online/crypto/random.ts' && /\bgetRandomValues\b/.test(code)) add('getRandomValues-outside-random', 'getRandomValues');
      if (hasImport(s.text, './random.ts') && !RANDOM_CALLERS.has(s.path)) add('random-import-outside-wrappers', s.path);
    }
  }
  return v;
}
const hasImport = (text: string, wanted: string) => imports(text).includes(wanted);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (name === 'node_modules') continue;
      walk(p, out);
    } else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}
const load = (dir: string): Source[] => walk(dir).map((p) => ({ path: relative(SRC, p).split('\\').join('/'), text: readFileSync(p, 'utf8') }));

const OUTSIDE = 'online/other/x.ts';
const INSIDE = 'online/crypto/y.ts';
const rules = (s: Source[]) => scan(s).map((x) => x.rule);

describe('criterion 40: each rule is seen red against a planted violation', () => {
  it('a Derand function, sealDerand or recordChannelAt outside the module', () => {
    expect(rules([{ path: OUTSIDE, text: 'const a = compSignDerand(x);' }])).toContain('derand-outside-module');
    expect(rules([{ path: OUTSIDE, text: 'sealDerand(a);' }])).toContain('derand-outside-module');
    expect(rules([{ path: OUTSIDE, text: 'recordChannelAt(k);' }])).toContain('derand-outside-module');
    expect(rules([{ path: 'app/App.tsx', text: 'x.startDerand()' }])).toContain('derand-outside-module');
  });
  it('...but not inside the module, in comments or in strings', () => {
    expect(rules([{ path: INSIDE, text: 'sealDerand(a);' }])).not.toContain('derand-outside-module');
    expect(rules([{ path: OUTSIDE, text: '// sealDerand is for tests\n/* recordChannelAt */ const s = "createInviteDerand";' }])).toEqual([]);
  });
  it('an assignment to crypto.getRandomValues or globalThis.crypto', () => {
    expect(rules([{ path: OUTSIDE, text: 'crypto.getRandomValues = () => 4;' }])).toContain('assign-getRandomValues');
    expect(rules([{ path: OUTSIDE, text: 'globalThis.crypto.getRandomValues = f;' }])).toContain('assign-getRandomValues');
    expect(rules([{ path: OUTSIDE, text: 'globalThis.crypto = fake;' }])).toContain('assign-globalThis-crypto');
    expect(rules([{ path: OUTSIDE, text: 'window.crypto = fake;' }])).toContain('assign-globalThis-crypto');
    expect(rules([{ path: OUTSIDE, text: "Object.defineProperty(globalThis, 'crypto', { value: f });" }])).toContain('define-globalThis-crypto');
    expect(rules([{ path: OUTSIDE, text: "vi.stubGlobal('crypto', f);" }])).toContain('stub-globalThis-crypto');
    expect(rules([{ path: OUTSIDE, text: 'if (globalThis.crypto === undefined) {}' }])).toEqual([]);
    expect(rules([{ path: OUTSIDE, text: 'crypto.getRandomValues(buf);' }])).toEqual([]);
  });
  it('a random source passed to a noble function', () => {
    expect(rules([{ path: OUTSIDE, text: "import { x } from '@noble/curves/ed448.js'; x.sign(m, k, { randomBytes: f });" }])).toContain('noble-random-source');
    expect(rules([{ path: OUTSIDE, text: "import { x } from '@noble/post-quantum/ml-dsa.js'; x.sign(m, k, { extraEntropy: crypto.getRandomValues(new Uint8Array(32)) });" }])).toContain('noble-extraEntropy-source');
  });
  it('hybrid.js, a node: module, an import outside the allowlist, ciphers', () => {
    expect(rules([{ path: INSIDE, text: "import { QSF } from '@noble/post-quantum/hybrid.js';" }])).toContain('imports-hybrid');
    expect(rules([{ path: INSIDE, text: "import { readFileSync } from 'node:fs';" }])).toContain('imports-node');
    expect(rules([{ path: INSIDE, text: "import x from 'react';" }])).toContain('imports-outside-allowlist');
    expect(rules([{ path: INSIDE, text: "import x from '@noble/ciphers/aes.js';" }])).toContain('imports-outside-allowlist');
    expect(rules([{ path: INSIDE, text: "import x from './foo';" }])).toContain('relative-import-without-ts');
    expect(rules([{ path: INSIDE, text: "const m = await import('node:crypto');" }])).toContain('imports-node');
  });
  it('a forbidden global, the clock, Math.random', () => {
    for (const g of ['window', 'document', 'navigator', 'self', 'indexedDB', 'localStorage', 'sessionStorage', 'Buffer', 'process']) expect(rules([{ path: INSIDE, text: `const a = ${g}.x;` }])).toContain('forbidden-global');
    expect(rules([{ path: INSIDE, text: 'const t = Date.now();' }])).toContain('clock-or-math-random');
    expect(rules([{ path: INSIDE, text: 'const t = performance.now();' }])).toContain('clock-or-math-random');
    expect(rules([{ path: INSIDE, text: 'const t = Math.random();' }])).toContain('clock-or-math-random');
    expect(rules([{ path: INSIDE, text: 'const a = globalThis.crypto.subtle; const o = { self: 1 }; a.process();' }])).toEqual([]); // property names are not globals
  });
  it('getRandomValues outside random.ts; random.ts imported outside the production wrappers', () => {
    expect(rules([{ path: INSIDE, text: 'globalThis.crypto.getRandomValues(b);' }])).toContain('getRandomValues-outside-random');
    expect(rules([{ path: 'online/crypto/random.ts', text: 'globalThis.crypto.getRandomValues(b);' }])).toEqual([]);
    expect(rules([{ path: INSIDE, text: "import { random } from './random.ts';" }])).toContain('random-import-outside-wrappers');
    expect(rules([{ path: 'online/crypto/seal.ts', text: "import { random } from './random.ts';" }])).toEqual([]);
    // criterion 65: session-values.ts is a production wrapper; taken out of the list it would be flagged
    const sv = readFileSync(join(CRYPTO_DIR, 'session-values.ts'), 'utf8');
    expect(rules([{ path: 'online/crypto/session-values.ts', text: sv }])).toEqual([]);
    expect(rules([{ path: INSIDE, text: sv }])).toContain('random-import-outside-wrappers');
  });
});

describe('criterion 40: the real tree is clean', () => {
  it('scan of all of web/src finds no violation, and it sees the files (the filter is validated by counting)', () => {
    const all = load(SRC).filter((s) => s.path !== 'online/crypto/static.test.ts'); // this file holds the planted violations as strings
    expect(all.length).toBeGreaterThan(100); // a scan that reads no file would report "clean" too
    expect(all.filter((s) => insideCrypto(s.path) && !isTest(s.path)).length).toBeGreaterThanOrEqual(15);
    expect(scan(all)).toEqual([]);
  });
  it('random.ts is the only file with getRandomValues in the module, and the production barrel exports no Derand name', () => {
    const files = load(CRYPTO_DIR).filter((s) => !isTest(s.path));
    const holders = files.filter((s) => /getRandomValues/.test(stripNonCode(s.text))).map((s) => s.path);
    expect(holders).toEqual(['online/crypto/random.ts']);
    const idx = files.find((s) => s.path === 'online/crypto/index.ts')!;
    expect(stripNonCode(idx.text)).not.toMatch(/Derand|recordChannelAt/);
  });
});

describe('vectors: budget and manifest', () => {
  const dir = join(CRYPTO_DIR, 'vectors');
  it('the fixtures are at most 5 MB in total (spec "Budgets")', () => {
    const total = readdirSync(dir).reduce((n, f) => n + statSync(join(dir, f)).size, 0);
    expect(total).toBeGreaterThan(100_000);
    expect(total).toBeLessThanOrEqual(5_000_000);
  });
  it('every fixture file is listed in MANIFEST.json with the sha256 and size of its bytes', () => {
    const m = JSON.parse(readFileSync(join(dir, 'MANIFEST.json'), 'utf8')) as { fixtures: Record<string, { sha256: string; bytes: number }>; originals: Record<string, { sha256: string }>; pins: Record<string, string> };
    const files = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'MANIFEST.json').sort();
    expect(Object.keys(m.fixtures).sort()).toEqual(files);
    for (const f of files) {
      const raw = readFileSync(join(dir, f));
      expect(createHash('sha256').update(raw).digest('hex')).toBe(m.fixtures[f]!.sha256);
      expect(raw.length).toBe(m.fixtures[f]!.bytes);
    }
    expect(Object.keys(m.originals).length).toBeGreaterThan(30);
    for (const pin of Object.values(m.pins)) expect(pin).toMatch(/^[0-9a-f]{40}$/);
  });
  it('README.md names every original file\'s source URL and sha256 (the manifest and the README do not drift)', () => {
    const readme = readFileSync(join(dir, 'README.md'), 'utf8');
    const m = JSON.parse(readFileSync(join(dir, 'MANIFEST.json'), 'utf8')) as { originals: Record<string, { sha256: string }> };
    for (const [url, o] of Object.entries(m.originals)) {
      expect(readme).toContain(url);
      expect(readme).toContain(o.sha256);
    }
  });
});

describe('criterion 45: the tests run in a plain Node.js environment', () => {
  it('there is no window and no document here (Vitest environment: node)', () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');
    expect(typeof (globalThis as { document?: unknown }).document).toBe('undefined');
    expect(globalThis.crypto.subtle).toBeDefined();
  });
});
