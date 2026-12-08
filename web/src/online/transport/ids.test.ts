/**
 * `transport/ids.ts` re-exports `newProbe` of the crypto module (spec 2026-12-08-online-transport, precondition Pre-1).
 * Source of the expectations: spec 2026-12-06-online-crypto, "Session and probe values" (16 bytes, one `random(16)` call).
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../crypto/random.ts', async (orig) => {
  const m = await orig<typeof import('../crypto/random.ts')>();
  return { ...m, random: vi.fn(m.random) };
});

import { random } from '../crypto/random.ts';
import { newProbe as cryptoNewProbe } from '../crypto/index.ts';
import { newProbe } from './ids.ts';

describe('transport ids', () => {
  it('is the crypto module\'s newProbe, not a copy', () => {
    expect(newProbe).toBe(cryptoNewProbe);
  });
  it('draws 16 bytes through the crypto module\'s random source, once per call, never repeating', () => {
    vi.mocked(random).mockClear();
    const a = newProbe();
    const b = newProbe();
    expect(vi.mocked(random).mock.calls).toEqual([[16], [16]]);
    expect(a).toBe(vi.mocked(random).mock.results[0]!.value);
    expect(a.length).toBe(16);
    expect(Array.from(a)).not.toEqual(Array.from(b));
  });
});
