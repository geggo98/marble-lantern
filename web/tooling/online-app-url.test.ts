// The build-time rule for ML_ONLINE_APP_URL, the address of the online version that the offline (GitHub Pages) build links to.
// Oracle: the owner's requirement of 2026-12-19 (task of the workflow "link from the Pages build to the online version"): "https only, origin root with optional path, no credentials or
// query, lower-case host, max 200 chars; invalid = build fails loudly; unset = nothing is shown". An unset or empty variable is the normal case (no URL exists yet): no problem, no link.
// Contribution: covers every branch of `onlineAppUrlProblems` (unset, length, characters, parse, scheme, credentials, query, fragment, host case, path) and of `resolveOnlineAppUrl`
// (unset, valid, invalid); the 200-character limit has its ON and OFF point.
import { describe, expect, it } from 'vitest';
import { onlineAppUrlProblems, resolveOnlineAppUrl } from './online-app-url.ts';

const OK = 'https://play.example.test/';

describe('onlineAppUrlProblems: valid values', () => {
  it.each([
    OK,
    'https://play.example.test',
    'https://play.example.test/marble/',
    'https://play.example.test/marble',
    'https://play.example.test:8443/',
    'https://xn--bcher-kva.example/',
  ])('%s has no problem', (v) => {
    expect(onlineAppUrlProblems(v)).toEqual([]);
  });
  it.each([undefined, ''])('%j means "no online version yet": no problem', (v) => {
    expect(onlineAppUrlProblems(v)).toEqual([]);
  });
});

describe('onlineAppUrlProblems: refusals, one rule each', () => {
  it.each([
    ['http://play.example.test/', 'https'],
    ['ws://play.example.test/', 'https'],
    ['javascript:alert(1)', 'https'],
    ['//play.example.test/', 'https'],
    ['play.example.test', 'https'],
    ['not a url', 'https'],
    ['https://user@play.example.test/', 'credentials'],
    ['https://user:secret@play.example.test/', 'credentials'],
    ['https://:secret@play.example.test/', 'credentials'],
    ['https://play.example.test/?a=1', 'query'],
    ['https://play.example.test/?', 'query'],
    ['https://play.example.test/#top', 'fragment'],
    ['https://play.example.test/#', 'fragment'],
    ['https://Play.Example.test/', 'lower-case'],
    ['https://play.EXAMPLE.test/x', 'lower-case'],
    ['https://play.example.test/a/../b', 'path'],
    ['https://play.example.test/./a', 'path'],
    ['https://play.example.test//a', 'path'],
    ['https://play.example.test/%2e%2e/a', 'path'],
    ['https://play.example.test/a%20b', 'path'],
    ['https://play.example.test/a b', 'characters'],
    ['https://play.example.test/\\a', 'characters'],
    [' https://play.example.test/', 'characters'],
    ['https://play.example.test/\n', 'characters'],
    ['https://play.example.test/ä', 'characters'],
    ['https:///x', 'host'],
  ])('%j is refused and the message names the rule "%s"', (v, rule) => {
    const p = onlineAppUrlProblems(v);
    expect(p.length, `${JSON.stringify(v)} must be refused`).toBeGreaterThan(0);
    expect(p.join('\n')).toContain(rule);
  });
  it('whitespace only is a value, not "unset": it is refused', () => {
    expect(onlineAppUrlProblems('   ')).not.toEqual([]);
  });
});

describe('onlineAppUrlProblems: the limit of 200 characters', () => {
  const pad = (n: number): string => 'https://play.example.test/' + 'a'.repeat(n - 'https://play.example.test/'.length);
  it('ON point: exactly 200 characters pass', () => {
    const v = pad(200);
    expect(v).toHaveLength(200);
    expect(onlineAppUrlProblems(v)).toEqual([]);
  });
  it('OFF point: 201 characters are refused with the rule "200"', () => {
    const v = pad(201);
    expect(v).toHaveLength(201);
    expect(onlineAppUrlProblems(v).join('\n')).toContain('200');
  });
});

describe('resolveOnlineAppUrl', () => {
  it.each([undefined, ''])('%j gives the empty string: no link', (v) => {
    expect(resolveOnlineAppUrl(v)).toBe('');
  });
  it('a valid value without a path gets the trailing slash of the origin root', () => {
    expect(resolveOnlineAppUrl('https://play.example.test')).toBe('https://play.example.test/');
  });
  it('a valid value with a path stays as it is', () => {
    expect(resolveOnlineAppUrl('https://play.example.test/marble/')).toBe('https://play.example.test/marble/');
  });
  it('an invalid value throws, loudly, and the message names the variable and every problem', () => {
    let message = '';
    try {
      resolveOnlineAppUrl('http://User@Play.example.test/?a=1');
    } catch (e) {
      message = (e as Error).message;
    }
    for (const part of ['ML_ONLINE_APP_URL', 'https', 'credentials', 'query', 'lower-case']) expect(message, part).toContain(part);
  });
});
