/**
 * Invite link, share text, paste field and the join page's handover (P2 spec, "Invites"; criteria 12, 15, 16).
 * Expected values: the spec ("Paste field": the part from the first `#i=` to the next whitespace; "Share text": `{host}` and the paste-field
 * sentence; "Join page": `takeJoinInvite` returns invite / invalid / none and none on the second call), ADR 0006 ("Invite link": at most 300 bytes,
 * 152 bytes for a 55-character app URL), and the invalid payloads of P1 criterion 23 (the list below is that list, written from the ADR's negative
 * tests, not taken from parseInvite).
 */
import { describe, expect, it, vi } from 'vitest';
import { b64urlEncode } from '../crypto/bytes.ts';
import { encodeInvite } from '../crypto/index.ts';
import { pattern } from '../crypto/testkit.ts';
import { JOIN_HANDOFF, appUrl, buildInviteLink, parsePastedInvite, shareText, takeJoinInvite } from './invite.ts';
import { shareInvite, copyInvite } from './share.ts';

const fp = pattern(32, 1);
const secret = pattern(32, 100);
const invite = encodeInvite(fp, secret);
const payload = invite.slice(3);
const link = `https://other.example/some/where/join/#i=${invite}`;
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

describe('criterion 12: the paste field', () => {
  it('accepts a full link of another origin, with surrounding spaces and line breaks, and followed by text after a space', () => {
    for (const text of [link, `  ${link}  `, `\n\n${link}\r\n`, `${link} please join!`, `Hello\nplease open ${link}\nthanks`, `#i=${invite}`]) {
      const r = parsePastedInvite(text);
      expect(r, text).not.toBe('invalid');
      if (r === 'invalid') continue;
      expect(same(r.fp, fp)).toBe(true);
      expect(same(r.inviteSecret, secret)).toBe(true);
    }
  });
  it('ignores the origin and the path in front of #i=', () => {
    expect(parsePastedInvite(`http://localhost:1234/x/y#i=${invite}`)).not.toBe('invalid');
  });
  it('returns invalid for text without #i= and for text that only mentions it', () => {
    for (const text of ['', 'hello', link.replace('#i=', '#j='), `i=${invite}`, '#i=']) expect(parsePastedInvite(text), text).toBe('invalid');
  });
  const bad: [string, string][] = [
    ['missing v1.', payload],
    ['v2.', 'v2.' + payload],
    ['upper-case V', 'V1.' + payload],
    ['63 decoded bytes', 'v1.' + b64urlEncode(pattern(63))],
    ['65 decoded bytes', 'v1.' + b64urlEncode(pattern(65))],
    ['a character outside base64url (+)', 'v1.' + payload.slice(0, 40) + '+' + payload.slice(41)],
    ['padding =', 'v1.' + payload + '='],
    ['non-canonical last character', 'v1.' + payload.slice(0, 85) + 'B'],
    ['empty payload', 'v1.'],
    ['inner space (the text after the space is not part of the invite)', 'v1.' + payload.slice(0, 40) + ' ' + payload.slice(40)],
  ];
  it.each(bad)('returns invalid for an invalid payload: %s', (_n, value) => {
    expect(parsePastedInvite(`https://x.example/join/#i=${value}`)).toBe('invalid');
  });
  it('never throws, whatever the user pastes', () => {
    for (const text of ['\u0000', '#i=\uD800', '#i=#i=', 'x'.repeat(100_000), '#i=' + 'v'.repeat(100_000)]) expect(() => parsePastedInvite(text)).not.toThrow();
  });
  it('reads from the first #i= when two are pasted', () => {
    expect(parsePastedInvite(`#i=garbage #i=${invite}`)).toBe('invalid'); // the first one counts; the second is not looked at
  });
});

describe('invite link', () => {
  it('buildInviteLink: app URL + join/#i= + invite; 152 bytes for a 55-character app URL; RangeError above 300 bytes', () => {
    const app = 'https://a.example/' + 'x'.repeat(55 - 18 - 1) + '/';
    expect(app.length).toBe(55);
    const l = buildInviteLink(app, fp, secret);
    expect(l).toBe(`${app}join/#i=${invite}`);
    expect(new TextEncoder().encode(l).length).toBe(152); // ADR 0006, "Invite link"
    expect(() => buildInviteLink('https://' + 'x'.repeat(200) + '/', fp, secret)).toThrow(RangeError);
  });
  it('appUrl is origin + BASE_URL and ends with a slash', () => {
    expect(appUrl({ origin: 'https://host.example', base: '/marble-lantern/' })).toBe('https://host.example/marble-lantern/');
    expect(appUrl({ origin: 'http://localhost:5173', base: '/' }).endsWith('/')).toBe(true);
  });
});

describe('criterion 15: share text', () => {
  // The reference wording of ADR 0006, "Invite link", "Share text"; P6 provides the final English and German text.
  const en = 'This invite opens the game at {host}. If you already have the app, paste the link into it.';
  const de = 'Diese Einladung öffnet das Spiel unter {host}. Wenn du die App schon hast, füge den Link dort ein.';
  it('contains the host and the paste-field words, in English and German', () => {
    expect(shareText(en, 'games.example')).toBe('This invite opens the game at games.example. If you already have the app, paste the link into it.');
    expect(shareText(en, 'games.example')).toMatch(/paste the link/);
    expect(shareText(de, 'games.example')).toContain('games.example');
    expect(shareText(de, 'games.example')).toMatch(/füge den Link/);
  });
  it('replaces every placeholder and throws RangeError without one', () => {
    expect(shareText('{host} and {host}', 'h')).toBe('h and h');
    expect(() => shareText('no placeholder', 'h')).toThrow(RangeError);
    expect(() => shareText('', 'h')).toThrow(RangeError);
  });
});

describe('takeJoinInvite', () => {
  const holder = (v?: string): Record<string, unknown> => (v === undefined ? {} : { [JOIN_HANDOFF]: v });
  it('an accepted #i= fragment gives the invite, and the second call gives none', () => {
    const h = holder(`#i=${invite}`);
    const first = takeJoinInvite(h);
    expect(first.kind).toBe('invite');
    if (first.kind === 'invite') expect(same(first.invite.inviteSecret, secret)).toBe(true);
    expect(takeJoinInvite(h)).toEqual({ kind: 'none' });
    expect(JOIN_HANDOFF in h).toBe(false); // read once and deleted
  });
  it('any other non-empty fragment is invalid; an empty one is none', () => {
    for (const f of ['#g=v1.abc', '#i=v1.short', `#i=${invite}x`, '#x', 'i=' + invite, `#I=${invite}`]) expect(takeJoinInvite(holder(f)), f).toEqual({ kind: 'invalid' });
    for (const f of ['', '#']) expect(takeJoinInvite(holder(f)), f).toEqual({ kind: 'none' });
    expect(takeJoinInvite(holder())).toEqual({ kind: 'none' });
    expect(takeJoinInvite({ [JOIN_HANDOFF]: 5 })).toEqual({ kind: 'none' });
  });
});

describe('criterion 16: share and copy act only on a call, and map the browser\'s answers', () => {
  const data = { url: link, text: 'hello' };
  it('shareInvite calls navigator.share only when it exists and canShare does not return false', async () => {
    const share = vi.fn(async () => undefined);
    expect(await shareInvite(data, {})).toBe('unsupported');
    expect(await shareInvite(data, { share, canShare: () => false })).toBe('unsupported');
    expect(share).not.toHaveBeenCalled();
    expect(await shareInvite(data, { share })).toBe('shared');
    expect(await shareInvite(data, { share, canShare: () => true })).toBe('shared');
    expect(share).toHaveBeenCalledTimes(2);
    expect(share).toHaveBeenCalledWith(data);
  });
  it('maps AbortError to cancelled and any other error to failed', async () => {
    const abort = vi.fn(async () => { throw new DOMException('cancelled', 'AbortError'); });
    const boom = vi.fn(async () => { throw new TypeError('x'); });
    expect(await shareInvite(data, { share: abort })).toBe('cancelled');
    expect(await shareInvite(data, { share: boom })).toBe('failed');
  });
  it('copyInvite maps a missing clipboard to unsupported, a refusal to failed, success to copied', async () => {
    expect(await copyInvite(link, {})).toBe('unsupported');
    expect(await copyInvite(link, { clipboard: {} })).toBe('unsupported');
    const writeText = vi.fn(async () => undefined);
    expect(await copyInvite(link, { clipboard: { writeText } })).toBe('copied');
    expect(writeText).toHaveBeenCalledWith(link);
    expect(await copyInvite(link, { clipboard: { writeText: async () => { throw new Error('denied'); } } })).toBe('failed');
  });
});
