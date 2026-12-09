/**
 * The join page's entry module when two invites arrive before the online chunk has loaded (round-2 finding R2-5, follow-up of G-5).
 * Expected values: the P2 spec, "Join page": '#i=v1.…' that parseInvite accepts yields { kind: 'invite' }; the fragments are built here with
 * Buffer base64url from 64 constant bytes (the 86-character format of the spec), not with the code under test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { joinState, readJoinFragment } from './join-main.ts';

const fragment = (byte: number) => '#i=v1.' + Buffer.alloc(64, byte).toString('base64url');
const holder = globalThis as unknown as Record<string, unknown>;
const attrs: Record<string, string> = {};
beforeEach(() => vi.stubGlobal('document', { getElementById: () => ({ setAttribute: (k: string, v: string) => void (attrs[k] = v) }) }));
afterEach(() => {
  delete holder['__mlJoinFragment'];
  vi.unstubAllGlobals();
});

describe('readJoinFragment', () => {
  // R2-5; spec "Join page"; contribution: the branch where a later read finds nothing and must keep the invite already taken (no coverage change expected beyond that branch)
  it('keeps the invite when a second read, started before the first finished, finds the handoff empty', async () => {
    holder['__mlJoinFragment'] = fragment(1);
    const first = readJoinFragment(); // both calls wait on the same dynamic import
    holder['__mlJoinFragment'] = fragment(2); // the inline script overwrites the handoff before the first read
    const second = readJoinFragment();
    await Promise.all([first, second]);
    expect(attrs['data-join']).toBe('invite');
    const s = joinState();
    expect(s.kind).toBe('invite');
    if (s.kind === 'invite') expect(Array.from(s.invite.fp)).toEqual(Array(32).fill(2));
  });
});
