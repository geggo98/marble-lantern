/**
 * `newSessionId` and `newProbe` (spec 2026-12-06-online-crypto, "Session and probe values", criteria 64 and 65) and, for P5, `newGameId` and `newChannelId` (spec 2026-12-10-online-game, Pre-1: 16 bytes from the random source, like `newSessionId`; ADR 0006 "Randomness", rows gameId and channelId).
 * Method: `random.ts` is mocked with a call-through spy, as in `wrappers.test.ts`; no production hook is involved.
 * Source of the expectations: ADR 0006, "Randomness" (D14), rows `sessionId` and `probe` (16 bytes each); the spec's table
 * "Session and probe values" (exactly one `random(16)` call, the array returned unchanged, owned buffer, no state).
 * Coverage contribution: none new; these tests close the mutation gap of the two wrappers (constant, `random(32).subarray`,
 * cache across calls).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./random.ts', async (orig) => {
  const m = await orig<typeof import('./random.ts')>();
  return { ...m, random: vi.fn(m.random) };
});

import * as api from './index.ts';
import { random } from './random.ts';

const SIZE = 16;
const fns = [
  ['newSessionId', api.newSessionId],
  ['newProbe', api.newProbe],
  ['newGameId', api.newGameId],
  ['newChannelId', api.newChannelId],
] as const;

beforeEach(() => vi.mocked(random).mockClear());

describe.each(fns)('criterion 64: %s', (_name, fn) => {
  it('makes exactly one random(16) call and returns that very array', () => {
    const out = fn();
    expect(vi.mocked(random).mock.calls).toEqual([[SIZE]]);
    expect(out).toBe(vi.mocked(random).mock.results[0]!.value);
  });
  it('returns a Uint8Array of 16 bytes that owns its buffer', () => {
    const out = fn();
    expect(out).toBeInstanceOf(Uint8Array);
    expect(out.length).toBe(SIZE);
    expect(out.byteOffset).toBe(0);
    expect(out.buffer.byteLength).toBe(SIZE);
  });
  it('two calls make two random calls and return different arrays with different bytes', () => {
    const a = fn();
    const b = fn();
    expect(vi.mocked(random).mock.calls).toEqual([[SIZE], [SIZE]]);
    expect(a).not.toBe(b);
    expect(Array.from(a)).not.toEqual(Array.from(b));
    expect(a).toBe(vi.mocked(random).mock.results[0]!.value);
    expect(b).toBe(vi.mocked(random).mock.results[1]!.value);
  });
  it('takes no argument', () => {
    // @ts-expect-error neither function accepts an argument
    fn(1);
    expect(fn.length).toBe(0);
  });
  it('returns the bytes that random returned, not zeros', () => {
    vi.mocked(random).mockImplementationOnce((n) => Uint8Array.from({ length: n }, (_, i) => i + 1));
    expect(Array.from(fn())).toEqual(Array.from({ length: SIZE }, (_, i) => i + 1));
  });
});
