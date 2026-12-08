/**
 * Static checks on the boundaries of the online mode (spec criteria 3 and 6; "Logging"; "Module layout").
 *
 * Method: `scan` is a pure function over (path, text) pairs and `eagerGraph` a pure function over the same pairs. Each rule is
 * shown red against a planted violation (a string), then the real tree is scanned and must be clean. This tests the source
 * text; criterion 4 (the measurement build) checks the emitted chunks and belongs to the build report.
 *
 * Coverage contribution: none of the module's branches; these tests guard its boundary.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, '..', '..'); // web/src

interface Source { path: string; text: string }
interface Violation { rule: string; path: string; detail: string }

const isTestFile = (p: string) => /\.test\.tsx?$/.test(p) || p.includes('/testing/') || p.endsWith('/testing.ts') || p.endsWith('/testkit.ts') || p.includes('/vectors/');
const under = (p: string, dir: string) => p.startsWith(dir);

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

interface Import { spec: string; dynamic: boolean; typeOnly: boolean }
export function importsOf(text: string): Import[] {
  const out: Import[] = [];
  for (const m of text.matchAll(/(?:^|[\n;])\s*(import|export)(\s+type)?\s[^;]*?from\s*(['"])(.+?)\3/g)) out.push({ spec: m[4]!, dynamic: false, typeOnly: m[2] !== undefined });
  for (const m of text.matchAll(/(?:^|[\n;])\s*import\s*(['"])(.+?)\1/g)) out.push({ spec: m[2]!, dynamic: false, typeOnly: false });
  for (const m of text.matchAll(/\bimport\s*\(\s*(['"])(.+?)\1\s*\)/g)) out.push({ spec: m[2]!, dynamic: true, typeOnly: false });
  return out;
}

const resolveSpec = (from: string, spec: string, known: Set<string>): string | null => {
  if (!spec.startsWith('.')) return null;
  const base = normalize(join(dirname(from), spec)).split('\\').join('/');
  for (const cand of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) if (known.has(cand)) return cand;
  return null;
};

/** Files reached from the entries through static imports only (type-only imports are erased by TypeScript). */
export function eagerGraph(sources: Source[], entries: string[]): Set<string> {
  const known = new Set(sources.map((s) => s.path));
  const text = new Map(sources.map((s) => [s.path, s.text]));
  const seen = new Set<string>();
  const todo = entries.filter((e) => known.has(e));
  while (todo.length > 0) {
    const f = todo.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    for (const i of importsOf(text.get(f)!)) {
      if (i.dynamic || i.typeOnly) continue;
      const r = resolveSpec(f, i.spec, known);
      if (r) todo.push(r);
    }
  }
  return seen;
}

const ONLINE = 'online/';
const TRANSPORT = 'online/transport/';
const GATE = 'online/gate.ts';
const NETWORK_NAMES = /\b(fetch|XMLHttpRequest|EventSource|sendBeacon)\b/;
// leader.ts: the tab ID, 16 random bytes from crypto.getRandomValues (spec, "One connection per installation"); it is no protocol value and no secret
const RANDOM_OK = new Set(['online/transport/ids.ts', 'online/transport/signalling-client.ts', 'online/transport/leader.ts']);

export function scan(sources: Source[]): Violation[] {
  const v: Violation[] = [];
  for (const s of sources) {
    if (isTestFile(s.path)) continue;
    const code = stripNonCode(s.text);
    const add = (rule: string, detail: string) => v.push({ rule, path: s.path, detail });
    if (under(s.path, ONLINE)) {
      for (const m of code.matchAll(/\bconsole\b/g)) add('console', m[0]);
      const n = NETWORK_NAMES.exec(code);
      if (n) add('network-name', n[0]);
    }
    if (under(s.path, TRANSPORT)) {
      if (s.path !== 'online/transport/index.ts') {
        const c = /\b(WebSocket|RTCPeerConnection)\b/.exec(code);
        if (c) add('constructor-outside-index', c[0]);
      }
      if (/\bgetRandomValues\b/.test(code) && !RANDOM_OK.has(s.path)) add('getRandomValues-outside-ids-and-jitter', s.path);
      if (/ABCDEFGHIJKLMNOPQRSTUVWXYZ/.test(s.text)) add('own-base64-alphabet', s.path);
      for (const i of importsOf(s.text)) {
        if (/\/crypto\//.test(i.spec) && !/\/crypto\/index\.ts$/.test(i.spec)) add('crypto-internal-import', i.spec);
        if (/\/contacts\//.test(i.spec) && !i.typeOnly) add('imports-contacts', i.spec);
      }
    }
    if (under(s.path, 'online/contacts/')) {
      for (const i of importsOf(s.text)) if (/transport\//.test(i.spec)) add('contacts-imports-transport', i.spec);
    }
    // the only import of transport/ is one dynamic import() in gate.ts
    if (!under(s.path, TRANSPORT)) {
      for (const i of importsOf(s.text)) {
        if (!/(^|\/)transport\/(index\.ts)?$|(^|\/)transport\/index\.ts$|\/transport$/.test(i.spec) && !/transport\//.test(i.spec)) continue;
        if (s.path === GATE && i.dynamic) continue;
        if (i.typeOnly && s.path === GATE) continue;
        add('transport-import-outside-gate', `${s.path}: ${i.spec}`);
      }
    }
  }
  return v;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== 'node_modules') walk(p, out);
    } else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}
const load = (): Source[] => walk(SRC).map((p) => ({ path: relative(SRC, p).split('\\').join('/'), text: readFileSync(p, 'utf8') }));
const rules = (s: Source[]) => scan(s).map((x) => x.rule);

describe('criterion 3: each rule is seen red against a planted violation', () => {
  const T = 'online/transport/x.ts';
  it('a console call anywhere under src/online/', () => {
    expect(rules([{ path: 'online/contacts/x.ts', text: 'console.log(1)' }])).toContain('console');
    expect(rules([{ path: T, text: 'console.error(e)' }])).toContain('console');
    expect(rules([{ path: T, text: '// console.log in a comment\nconst a = "console";' }])).not.toContain('console');
  });
  it.each(['fetch(url)', 'new XMLHttpRequest()', 'new EventSource(u)', 'navigator.sendBeacon(u, d)'])('%s under src/online/', (t) => {
    expect(rules([{ path: 'online/crypto/x.ts', text: t }])).toContain('network-name');
    expect(rules([{ path: T, text: t }])).toContain('network-name');
  });
  it('WebSocket and RTCPeerConnection outside transport/index.ts, but not in index.ts and not as part of another name', () => {
    expect(rules([{ path: T, text: 'new WebSocket(u)' }])).toContain('constructor-outside-index');
    expect(rules([{ path: T, text: 'const p = new RTCPeerConnection(c)' }])).toContain('constructor-outside-index');
    expect(rules([{ path: 'online/transport/index.ts', text: 'new WebSocket(u); new RTCPeerConnection(c)' }])).not.toContain('constructor-outside-index');
    expect(rules([{ path: T, text: 'type A = WebSocketLike; type B = PeerConnectionLike;' }])).not.toContain('constructor-outside-index');
  });
  it('getRandomValues outside the jitter and the probe', () => {
    expect(rules([{ path: T, text: 'crypto.getRandomValues(a)' }])).toContain('getRandomValues-outside-ids-and-jitter');
    expect(rules([{ path: 'online/transport/ids.ts', text: 'crypto.getRandomValues(a)' }])).toEqual([]);
    expect(rules([{ path: 'online/transport/leader.ts', text: 'crypto.getRandomValues(a)' }])).toEqual([]);
  });
  it('an own copy of the base64url alphabet and an import of a crypto internal', () => {
    expect(rules([{ path: T, text: "const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabc';" }])).toContain('own-base64-alphabet');
    expect(rules([{ path: T, text: "import { seal } from '../crypto/seal.ts';" }])).toContain('crypto-internal-import');
    expect(rules([{ path: T, text: "import { openSignal } from '../crypto/index.ts';" }])).toEqual([]);
  });
  it('contacts/ importing transport/, also as a dynamic import', () => {
    expect(rules([{ path: 'online/contacts/x.ts', text: "import { createOnline } from '../transport/index.ts';" }])).toContain('contacts-imports-transport');
    expect(rules([{ path: 'online/contacts/x.ts', text: "const m = await import('../transport/index.ts');" }])).toContain('contacts-imports-transport');
  });
  it('transport/ importing the runtime code of contacts/, but a type import is allowed', () => {
    expect(rules([{ path: T, text: "import { openStore } from '../contacts/store.ts';" }])).toContain('imports-contacts');
    expect(rules([{ path: T, text: "import type { ContactsStore } from '../contacts/store.ts';" }])).toEqual([]);
  });
  it('an import of transport/ outside gate.ts, or a static import in gate.ts; a dynamic import in gate.ts is the one allowed way', () => {
    expect(rules([{ path: 'app/x.ts', text: "import { createOnline } from '../online/transport/index.ts';" }])).toContain('transport-import-outside-gate');
    expect(rules([{ path: 'app/x.ts', text: "const m = await import('../online/transport/index.ts');" }])).toContain('transport-import-outside-gate');
    expect(rules([{ path: GATE, text: "import { createOnline } from './transport/index.ts';" }])).toContain('transport-import-outside-gate');
    expect(rules([{ path: GATE, text: "const { createOnline } = await import('./transport/index.ts');" }])).toEqual([]);
  });
});

describe('the eager graph (criterion 3)', () => {
  const srcs: Source[] = [
    { path: 'main.tsx', text: "import { a } from './app/a.ts';" },
    { path: 'app/a.ts', text: "import { g } from '../online/gate.ts'; import type { T } from '../online/transport/states.ts';" },
    { path: 'online/gate.ts', text: "export const g = () => import('./transport/index.ts');" },
    { path: 'online/transport/index.ts', text: 'export {}' },
    { path: 'online/transport/states.ts', text: 'export type T = 1' },
  ];
  it('follows static imports, not dynamic imports and not type-only imports', () => {
    const g = eagerGraph(srcs, ['main.tsx']);
    expect([...g].sort()).toEqual(['app/a.ts', 'main.tsx', 'online/gate.ts']);
  });
  it('sees a static import of the transport that a planted file adds', () => {
    const planted: Source[] = [...srcs.map((x) => (x.path === 'main.tsx' ? { ...x, text: "import './app/b.ts';" } : x)), { path: 'app/b.ts', text: "import { createOnline } from '../online/transport/index.ts';" }];
    expect(eagerGraph(planted, ['main.tsx']).has('online/transport/index.ts')).toBe(true);
  });
});

describe('the real tree', () => {
  const sources = load();
  it('has no violation of any rule', () => {
    expect(scan(sources)).toEqual([]);
  });
  it('scans a plausible number of files: the transport directory and the crypto module are part of the tree', () => {
    const n = (d: string) => sources.filter((s) => s.path.startsWith(d) && !isTestFile(s.path)).length;
    expect(n('online/transport/')).toBeGreaterThanOrEqual(8);
    expect(n('online/crypto/')).toBeGreaterThanOrEqual(10);
    expect(sources.some((s) => s.path === 'main.tsx')).toBe(true);
  });
  it('reaches nothing under online/transport/, online/contacts/ or online/crypto/ from main.tsx and the join entry through static imports', () => {
    const entries = ['main.tsx', 'join-main.ts'].filter((e) => existsSync(join(SRC, e)));
    expect(entries).toContain('main.tsx');
    const g = eagerGraph(sources, entries);
    expect(g.size).toBeGreaterThan(20); // the graph is not empty: the app itself is in it
    const bad = [...g].filter((f) => /^online\/(transport|contacts|crypto)\//.test(f));
    expect(bad).toEqual([]);
    // the real graph also reaches no @noble package
    for (const f of g) expect(importsOf(sources.find((s) => s.path === f)!.text).filter((i) => !i.dynamic && /^@noble\//.test(i.spec))).toEqual([]);
  });
  it('the signalling client imports SLOTS, LIMITS and the base64url helpers from signal/src/protocol.ts and holds no copy (P3 26)', () => {
    const text = sources.find((s) => s.path === 'online/transport/signalling-client.ts')!.text;
    const imp = importsOf(text).find((i) => /signal\/src\/protocol\.ts$/.test(i.spec));
    expect(imp).toBeDefined();
    const m = /import\s*\{([^}]*)\}\s*from\s*'[^']*signal\/src\/protocol\.ts'/.exec(text)!;
    for (const name of ['LIMITS', 'SLOTS', 'b64urlEncode', 'b64urlDecode']) expect(m[1]).toContain(name);
  });
});
