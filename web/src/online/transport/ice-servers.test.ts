/**
 * Tests of the rule for ICE servers (spec "TURN credentials", bullet "Rule for ICE servers"; criterion 59).
 * Expected values come from the spec text: schemes `stun:`, `turn:`, `turns:`; the two hosts fixed at build time; at most 4 entries and
 * 16 URLs; no loopback, private, link-local, unique-local or unspecified host; a `hello` list of at most 1 entry without a credential.
 * The Cloudflare list is the example answer of "Generate Credentials" as the spec describes it (2 entries, 7 URLs, user name and credential on the second).
 * Contribution: every branch of `checkIceServers` (scheme, host, count, credential, shape).
 */
import { describe, expect, it } from 'vitest';
import { checkIceServers } from './ice-servers.ts';

const CLOUDFLARE_ANSWER = [
  { urls: ['stun:stun.cloudflare.com:3478'] },
  {
    urls: [
      'turn:turn.cloudflare.com:3478?transport=udp',
      'turn:turn.cloudflare.com:3478?transport=tcp',
      'turns:turn.cloudflare.com:5349?transport=tcp',
      'turn:turn.cloudflare.com:53?transport=udp',
      'turn:turn.cloudflare.com:80?transport=tcp',
      'turns:turn.cloudflare.com:443?transport=tcp',
    ],
    username: 'user',
    credential: 'secret',
  },
];

describe('accepted lists (criterion 59)', () => {
  it('stun:stun.cloudflare.com:3478 as a hello list', () => {
    expect(checkIceServers([{ urls: 'stun:stun.cloudflare.com:3478' }], 'hello')).toEqual([{ urls: 'stun:stun.cloudflare.com:3478' }]);
  });
  it('an empty hello list (the local service sends one)', () => {
    expect(checkIceServers([], 'hello')).toEqual([]);
  });
  it('the example answer of Cloudflare as a turn reply', () => {
    expect(checkIceServers(CLOUDFLARE_ANSWER, 'turn')).toEqual(CLOUDFLARE_ANSWER);
  });
  it('turns:turn.cloudflare.com:443?transport=tcp', () => {
    const l = [{ urls: ['turns:turn.cloudflare.com:443?transport=tcp'], username: 'u', credential: 'c' }];
    expect(checkIceServers(l, 'turn')).toEqual(l);
  });
  it('4 entries and 16 URLs are the largest accepted list', () => {
    const l = Array.from({ length: 4 }, () => ({ urls: Array.from({ length: 4 }, (_, i) => `stun:stun.cloudflare.com:${3478 + i}`) }));
    expect(checkIceServers(l, 'turn')).toEqual(l);
  });
  it('a host in capitals and a trailing dot are the same host', () => {
    expect(checkIceServers([{ urls: 'stun:STUN.Cloudflare.com.:3478' }], 'hello')).not.toBeNull();
  });
});

describe('refused lists (criterion 59)', () => {
  const refused: [string, unknown, 'hello' | 'turn'][] = [
    ['stuns: on the pinned host', [{ urls: 'stuns:stun.cloudflare.com:5349' }], 'hello'],
    ['another host', [{ urls: 'turn:turn.other.test:3478', username: 'u', credential: 'c' }], 'turn'],
    ['a loopback address', [{ urls: 'turn:127.0.0.1:3478', username: 'u', credential: 'c' }], 'turn'],
    ['a private address', [{ urls: 'stun:10.0.0.1:3478' }], 'hello'],
    ['a link-local IPv6 address', [{ urls: 'stun:[fe80::1]:3478' }], 'hello'],
    ['an unique-local IPv6 address', [{ urls: 'stun:[fd00::1]:3478' }], 'hello'],
    ['the unspecified address', [{ urls: 'stun:0.0.0.0:3478' }], 'hello'],
    ['localhost', [{ urls: 'stun:localhost:3478' }], 'hello'],
    ['an https URL', [{ urls: 'https://turn.cloudflare.com' }], 'turn'],
    ['a host that only ends in the pinned name', [{ urls: 'stun:evil-stun.cloudflare.com:3478' }], 'hello'],
    ['a pinned name as a sub-domain of another host', [{ urls: 'stun:stun.cloudflare.com.evil.test:3478' }], 'hello'],
    ['a user name inside the URL', [{ urls: 'stun:user@stun.cloudflare.com:3478' }], 'hello'],
    ['a list of 5 entries', Array.from({ length: 5 }, () => ({ urls: 'stun:stun.cloudflare.com:3478' })), 'turn'],
    ['a list of 17 URLs', [{ urls: Array.from({ length: 17 }, (_, i) => `stun:stun.cloudflare.com:${3000 + i}`) }], 'turn'],
    ['a hello list of 2 entries', [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.cloudflare.com:53' }], 'hello'],
    ['a hello list with a user name', [{ urls: 'stun:stun.cloudflare.com:3478', username: 'u', credential: 'c' }], 'hello'],
    ['a non-string user name', [{ urls: 'turn:turn.cloudflare.com:3478', username: 5, credential: 'c' }], 'turn'],
    ['not an array', { urls: 'stun:stun.cloudflare.com:3478' }, 'hello'],
    ['an entry that is no object', ['stun:stun.cloudflare.com:3478'], 'hello'],
    ['an entry without urls', [{}], 'hello'],
    ['an entry with an empty urls array', [{ urls: [] }], 'turn'],
    ['a URL that is no string', [{ urls: [5] }], 'turn'],
    ['an invalid port', [{ urls: 'stun:stun.cloudflare.com:99999' }], 'hello'],
  ];
  it.each(refused)('%s', (_name, list, kind) => {
    expect(checkIceServers(list, kind)).toBeNull();
  });
});
