/**
 * Static checks on the boundary of P5 (spec criterion 34; "Constraints"; "Privacy and logging").
 *
 * Method: `scan` is a pure function over (path, text) pairs. Each rule is shown red against a planted violation (a string), then the real
 * tree is scanned and must be clean. This tests the source text; the measurement build (P4 criterion 4) belongs to the build report.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const FORBIDDEN = ['WebSocket', 'RTCPeerConnection', 'fetch', 'XMLHttpRequest', 'EventSource', 'sendBeacon', 'getRandomValues', 'console'];

interface Violation { rule: string; path: string; detail: string }

/** The text without comments and string literals. */
function stripNonCode(text: string): string {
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
      out += c;
      i++;
      while (i < text.length && text[i] !== c) {
        if (text[i] === '\\') i++;
        i++;
      }
      out += c;
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

export function scan(files: { path: string; text: string }[]): Violation[] {
  const out: Violation[] = [];
  for (const f of files) {
    const code = stripNonCode(f.text);
    for (const name of FORBIDDEN) {
      if (new RegExp(`\\b${name}\\b`).test(code)) out.push({ rule: 'forbidden-name', path: f.path, detail: name });
    }
    for (const m of f.text.matchAll(/(?:^|\n)\s*(import|export)(\s+type)?\s[^;]*?from\s*(['"])(.+?)\3/g)) {
      if (/(^|\/)transport\//.test(m[4]!) && m[2] === undefined) out.push({ rule: 'runtime-import-of-transport', path: f.path, detail: m[4]! });
    }
  }
  return out;
}

function sources(dir: string): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== 'testing') out.push(...sources(p));
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push({ path: relative(HERE, p), text: readFileSync(p, 'utf8') });
    }
  }
  return out;
}

describe('the scanner is red against planted violations', () => {
  it.each(FORBIDDEN)('finds %s in code', (name) => {
    expect(scan([{ path: 'x.ts', text: `const a = ${name}(1);` }])).toEqual([{ rule: 'forbidden-name', path: 'x.ts', detail: name }]);
  });
  it('finds a runtime import of the transport, not a type import', () => {
    expect(scan([{ path: 'x.ts', text: "import { Hub } from '../transport/hub.ts';\n" }])).toEqual([{ rule: 'runtime-import-of-transport', path: 'x.ts', detail: '../transport/hub.ts' }]);
    expect(scan([{ path: 'x.ts', text: "import type { OnlineCore } from '../transport/index.ts';\n" }])).toEqual([]);
  });
  it('ignores names in comments and strings', () => {
    expect(scan([{ path: 'x.ts', text: "// fetch and console\n/* WebSocket */\nconst s = 'getRandomValues';" }])).toEqual([]);
  });
});

describe('the real tree under src/online/game', () => {
  it('has sources to scan', () => {
    const files = sources(HERE);
    expect(files.length).toBeGreaterThanOrEqual(7);
    expect(files.map((f) => f.path)).toEqual(expect.arrayContaining(['codec.ts', 'runner.ts', 'index.ts', 'match.ts', 'invitation.ts']));
  });
  it('names none of the forbidden APIs and imports no runtime code of the transport', () => {
    expect(scan(sources(HERE))).toEqual([]);
  });
});
