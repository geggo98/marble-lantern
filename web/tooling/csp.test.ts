// The Content Security Policy of the app page (a meta element, because GitHub Pages cannot set headers).
// Expected values come from the owner's requirements of 2026-12-09 (this task's brief), ADR 0005 "Switching the backend" (the network build
// allows exactly the configured signalling origin) and the CSP3 grammar of https://www.w3.org/TR/CSP3/ (directive names, source keywords,
// hash-source = 'sha256-' + base64). The SHA-256 values are computed here with node:crypto from the script text, not by the generator.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildPolicy, inlineScriptHashes, insertPolicyMeta } from './csp';

/** `script-src 'self' 'x'` -> { 'script-src': ["'self'", "'x'"] } */
function parse(policy: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const part of policy.split(';').map((p) => p.trim()).filter((p) => p !== '')) {
    const [name, ...sources] = part.split(/\s+/);
    expect(out.has(name!), `directive ${name} appears twice`).toBe(false);
    out.set(name!, sources);
  }
  return out;
}
const sha = (s: string): string => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;
const SIGNAL = 'wss://signal.example.invalid/v2/ws';

describe('the offline policy (no signal URL)', () => {
  const p = parse(buildPolicy({ signalUrl: '' }));
  it('allows connections to the site itself and to no other origin, so to no service', () => {
    expect(p.get('connect-src')).toEqual(["'self'"]);
  });
  it('names no scheme or host source anywhere (nothing is loaded from another origin)', () => {
    for (const [name, sources] of p) {
      for (const s of sources) expect([name, s, /^'.*'$/.test(s) || s === 'data:' ? 'keyword' : 'other']).toEqual([name, s, 'keyword']);
    }
  });
});

describe('the online policy', () => {
  it('allows exactly the origin of the configured service for connect-src, besides the site itself', () => {
    expect(parse(buildPolicy({ signalUrl: SIGNAL })).get('connect-src')).toEqual(["'self'", 'wss://signal.example.invalid']);
  });
  it('keeps the port of the service and of a local service (ws, an IP address)', () => {
    expect(parse(buildPolicy({ signalUrl: 'ws://127.0.0.1:8793/v2/ws' })).get('connect-src')).toEqual(["'self'", 'ws://127.0.0.1:8793']);
  });
  it('accepts an IPv6 address in brackets, with its port', () => {
    expect(parse(buildPolicy({ signalUrl: 'ws://[::1]:8793/v2/ws' })).get('connect-src')).toEqual(["'self'", 'ws://[::1]:8793']);
  });
  it('drops path, query and fragment: the policy names an origin only', () => {
    expect(parse(buildPolicy({ signalUrl: 'wss://signal.example.invalid:8443/v2/ws?x=1#y' })).get('connect-src')).toEqual(["'self'", 'wss://signal.example.invalid:8443']);
  });
  it.each([
    ['not a URL', 'signal.example.invalid'],
    ['a scheme that is no network scheme', 'javascript:alert(1)'],
    ['a file URL', 'file:///etc/passwd'],
    ['a network scheme that is not a WebSocket or web scheme', 'ftp://signal.example.invalid/'],
    ['a host that carries a directive separator', 'wss://a.example;script-src *'],
    ['a host that carries a space and a second source', 'wss://a.example *'],
  ])('rejects %s instead of writing it into the policy', (_name, url) => {
    expect(() => buildPolicy({ signalUrl: url })).toThrow(/signal URL/);
  });
});

describe('what both policies carry', () => {
  const both = [['offline', ''], ['online', SIGNAL]] as const;
  it.each(both)('%s: scripts come from the site, WebAssembly may compile, and neither unsafe-inline nor unsafe-eval appears in any directive', (_n, url) => {
    const text = buildPolicy({ signalUrl: url });
    const p = parse(text);
    expect(p.get('script-src')).toContain("'self'");
    expect(p.get('script-src')).toContain("'wasm-unsafe-eval'");
    expect(text).not.toContain("'unsafe-inline'");
    expect(text).not.toContain("'unsafe-eval'");
    expect(text).not.toContain("'strict-dynamic'"); // would switch off 'self' for scripts
  });
  it.each(both)('%s: workers, styles, the manifest and images come from the site', (_n, url) => {
    const p = parse(buildPolicy({ signalUrl: url }));
    for (const d of ['worker-src', 'style-src', 'manifest-src', 'img-src']) expect([d, p.get(d)]).toEqual([d, expect.arrayContaining(["'self'"])]);
  });
  it.each(both)('%s: object-src none, base-uri none, form-action self, everything else denied by default-src none', (_n, url) => {
    const p = parse(buildPolicy({ signalUrl: url }));
    expect(p.get('object-src')).toEqual(["'none'"]);
    expect(p.get('base-uri')).toEqual(["'none'"]);
    expect(p.get('form-action')).toEqual(["'self'"]);
    expect(p.get('default-src')).toEqual(["'none'"]);
  });
  it.each(both)('%s: no directive that a meta element cannot carry (frame-ancestors, report-uri, report-to, sandbox are ignored there)', (_n, url) => {
    const p = parse(buildPolicy({ signalUrl: url }));
    for (const d of ['frame-ancestors', 'report-uri', 'report-to', 'sandbox']) expect(p.has(d)).toBe(false);
  });
  it('writes one hash per inline script into script-src, after the keywords', () => {
    const a = 'console.log(1)';
    const b = 'console.log(2)';
    const sources = parse(buildPolicy({ signalUrl: '', scriptHashes: [sha(a), sha(b)] })).get('script-src')!;
    expect(sources).toEqual(["'self'", "'wasm-unsafe-eval'", sha(a), sha(b)]);
  });
  it('rejects a hash that is not a CSP sha256 source (it could smuggle in another source)', () => {
    expect(() => buildPolicy({ signalUrl: '', scriptHashes: ["'unsafe-inline'"] })).toThrow(/hash/);
    expect(() => buildPolicy({ signalUrl: '', scriptHashes: ['https://evil.example'] })).toThrow(/hash/);
  });
});

describe('inlineScriptHashes', () => {
  it('hashes the exact text between the tags, in the order of the page', () => {
    const one = '\n  (function () { return 1; })();\n';
    const two = 'globalThis.x = 2';
    const html = `<head><script>${one}</script><script type="module">${two}</script></head>`;
    expect(inlineScriptHashes(html)).toEqual([sha(one), sha(two)]);
  });
  it('skips scripts with a src attribute and data blocks that never run', () => {
    const html = '<script type="module" src="/a.js"></script><script type="application/json">{"a":1}</script><script type="importmap">{}</script>';
    expect(inlineScriptHashes(html)).toEqual([]);
  });
  it('sees an inline script whatever the case or spacing of the tag', () => {
    expect(inlineScriptHashes('<SCRIPT >x()</SCRIPT>')).toEqual([sha('x()')]);
  });
  it('sees nothing in a comment', () => {
    expect(inlineScriptHashes('<!-- <script>x()</script> --><p></p>')).toEqual([]);
  });
});

describe('insertPolicyMeta', () => {
  const policy = "default-src 'none'; script-src 'self'";
  it('puts one meta element right after the charset element, before every script', () => {
    const html = '<head>\n    <meta charset="utf-8" />\n    <script type="module" src="/a.js"></script>\n  </head>';
    const out = insertPolicyMeta(html, policy);
    expect(out.indexOf('Content-Security-Policy')).toBeGreaterThan(out.indexOf('<meta charset'));
    expect(out.indexOf('Content-Security-Policy')).toBeLessThan(out.indexOf('<script'));
    expect(out.match(/http-equiv="Content-Security-Policy"/g)).toHaveLength(1);
    expect(out).toContain(`content="${policy}"`);
  });
  it('refuses a page without a charset element (it could not put the policy first) and a page that already has a policy', () => {
    expect(() => insertPolicyMeta('<head></head>', policy)).toThrow(/charset/);
    const has = '<meta charset="utf-8" /><meta http-equiv="Content-Security-Policy" content="x">';
    expect(() => insertPolicyMeta(has, policy)).toThrow(/already/);
  });
  it('escapes a double quote in the policy so that it cannot end the attribute', () => {
    const out = insertPolicyMeta('<meta charset="utf-8" />', 'a"b');
    expect(out).toContain('content="a&quot;b"');
  });
});
