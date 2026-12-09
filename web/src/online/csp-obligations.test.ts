/**
 * Mutation gaps of the CSP generator (web/tooling/csp.ts), found by the manual mutation of the decisions of this wave (the generator of the policy in the meta element).
 * Oracle: CSP3, https://www.w3.org/TR/CSP3/ (grammar of source lists; the meta element, section "meta element"), the HTML Standard for attribute escaping
 * (https://html.spec.whatwg.org/#attributes-2: "&" and the quote that delimits the value are escaped), and the owner's requirement that the policy name no origin except the
 * configured service (ADR 0005, "Switching the backend"; tooling/csp.test.ts header). Expected values are written out here, not read from the generator.
 * Contribution: the exact source lists of the fetch directives (a loosened `img-src` or `worker-src` passes the `arrayContaining` checks of csp.test.ts), the origin pattern
 * (an origin that is no network origin), the escaping of "&" and the script types that are hashed.
 */
import { describe, expect, it } from 'vitest';
import { buildPolicy, inlineScriptHashes, insertPolicyMeta } from '../../tooling/csp.ts';

const SIGNAL = 'wss://signal.example.test/v2/ws';

describe('the exact source list of every fetch directive', () => {
  it.each([['offline', ''], ['online', SIGNAL]] as const)("%s: worker-src, style-src, img-src and manifest-src hold exactly 'self'", (_n, url) => {
    const policy = buildPolicy({ signalUrl: url });
    const dir = new Map(policy.split('; ').map((d) => [d.split(' ')[0]!, d.split(' ').slice(1)] as const));
    for (const d of ['worker-src', 'style-src', 'img-src', 'manifest-src']) expect([d, dir.get(d)]).toEqual([d, ["'self'"]]);
  });
});

describe('the signal URL must have a network origin', () => {
  // Oracle: the connect-src source "scheme://host[:port]" of CSP3 names an origin; the origin of a file, data or javascript URL is the string "null" or has no host (URL Standard,
  // https://url.spec.whatwg.org/#concept-url-origin), and ftp is no scheme that the online mode uses (gate.ts accepts wss, and ws on loopback).
  it.each(['file:///etc/passwd', 'data:text/plain,hi', 'javascript:alert(1)', 'ftp://signal.example.test/', 'not a url', '//signal.example.test/'])('%s is refused and never reaches the policy text', (u) => {
    expect(() => buildPolicy({ signalUrl: u })).toThrow(/signal URL/);
  });
  // CSP3 host-char is ALPHA, DIGIT or "-"; a host that holds ";" or "," could end the directive or the policy, and "_" is no host-char, so the browser would drop the source.
  it.each(['wss://a;script-src.example/x', 'wss://a,b.example/x', 'wss://sig_nal.example/x'])('%s is refused: its host has a character that no CSP host source may hold', (u) => {
    expect(() => buildPolicy({ signalUrl: u })).toThrow(/signal URL/);
  });
  it('an origin with a host name, an IPv4 address or a bracketed IPv6 address and a port is written as given', () => {
    expect(buildPolicy({ signalUrl: 'wss://a.b-c.example:8443/x' })).toContain("connect-src 'self' wss://a.b-c.example:8443;");
    expect(buildPolicy({ signalUrl: 'ws://127.0.0.1:8787/v2/ws' })).toContain("connect-src 'self' ws://127.0.0.1:8787;");
    expect(buildPolicy({ signalUrl: 'ws://[::1]:8787/v2/ws' })).toContain("connect-src 'self' ws://[::1]:8787;");
  });
});

describe('the meta element and the script types', () => {
  it('writes "&" as "&amp;" and a double quote as "&quot;" in the content attribute', () => {
    expect(insertPolicyMeta('<meta charset="utf-8" />', "a&b\"c")).toContain('content="a&amp;b&quot;c"');
  });
  it('hashes a script of type application/javascript and text/javascript and module, and skips application/json and importmap', () => {
    const html = [
      '<script type="application/javascript">a</script>',
      '<script type="text/javascript">b</script>',
      '<script type="module">c</script>',
      '<script type="application/json">{"d":1}</script>',
      '<script type="importmap">{"imports":{}}</script>',
    ].join('');
    expect(inlineScriptHashes(html)).toHaveLength(3);
  });
});
