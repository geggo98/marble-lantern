/**
 * Static rules of the contacts module (P2 spec, "Constraints"): no network code and no import of `transport/` (rule K1), no `console` call, no
 * `localStorage` or `sessionStorage` (ADR 0007, row D14: the online data live in IndexedDB only), no random value of its own (ADR 0006, "Randomness"),
 * no runtime dependency beyond the crypto module's package API.
 * Method: `violations` is a pure function over source text; each rule is shown red against a planted line, then the real files are scanned.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const NOT_PRODUCTION = /(\.test\.ts|testing\.ts|pairing-testkit\.ts)$/;

/** Removes comments and the contents of string literals, so that prose and messages do not trigger a rule. */
function code(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const n = text[i + 1];
    if (c === '/' && n === '/') while (i < text.length && text[i] !== '\n') i++;
    else if (c === '/' && n === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else if (c === "'" || c === '"' || c === '`') {
      const q = c;
      out += q;
      for (i++; i < text.length && text[i] !== q; i++) if (text[i] === '\\') i++;
      out += q;
    } else out += c;
  }
  return out;
}
const RULES: [string, RegExp][] = [
  ['network: fetch, XMLHttpRequest, EventSource, sendBeacon', /\b(fetch|XMLHttpRequest|EventSource)\s*\(|sendBeacon|new\s+(XMLHttpRequest|EventSource)/],
  ['network: WebSocket or RTCPeerConnection', /\b(WebSocket|RTCPeerConnection)\b/],
  ['console', /\bconsole\s*\./],
  ['web storage', /\b(localStorage|sessionStorage)\b/],
  ['own randomness', /\b(Math\.random|getRandomValues|randomUUID|randomBytes)\b/],
];
export function violations(text: string, importSpecifiers: string[] = [...text.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]!)): string[] {
  const c = code(text);
  const out = RULES.filter(([, re]) => re.test(c)).map(([name]) => name);
  for (const spec of importSpecifiers) {
    if (/transport\//.test(spec)) out.push('imports transport/');
    if (!spec.startsWith('.') && !spec.startsWith('node:')) out.push(`imports the package ${spec}`);
    if (/crypto\/(?!index)/.test(spec)) out.push('imports a crypto file that is not the package API');
  }
  return out;
}

describe('each rule is seen red against a planted violation', () => {
  it.each([
    ["await fetch('x');", 'network: fetch, XMLHttpRequest, EventSource, sendBeacon'],
    ['new WebSocket(url);', 'network: WebSocket or RTCPeerConnection'],
    ['console.log(1);', 'console'],
    ["localStorage.setItem('a','b');", 'web storage'],
    ['crypto.getRandomValues(buf);', 'own randomness'],
  ])('%s', (line, rule) => expect(violations(line, [])).toEqual([rule]));
  it('imports of transport/, of a package and of a crypto internal', () => {
    expect(violations('', ['../transport/index.ts'])).toEqual(['imports transport/']);
    expect(violations('', ['uqr'])).toEqual(['imports the package uqr']);
    expect(violations('', ['../crypto/pairing.ts'])).toEqual(['imports a crypto file that is not the package API']);
  });
  it('prose in comments and strings does not trigger a rule', () => {
    expect(violations("// no fetch( here, no console.log\nconst m = 'localStorage is not used';", [])).toEqual([]);
  });
});

describe('the production files of the contacts module', () => {
  const files = readdirSync(HERE).filter((f) => f.endsWith('.ts') && !NOT_PRODUCTION.test(f));
  it('are the ones of the module layout, and each is clean', () => {
    expect(files).toEqual(expect.arrayContaining(['store.ts', 'records.ts', 'invite.ts', 'qr.ts', 'share.ts', 'pairing-machine.ts', 'pairing-runner.ts', 'storage-risk.ts']));
    for (const f of files) expect([f, violations(readFileSync(join(HERE, f), 'utf8'))]).toEqual([f, []]);
  });
});
