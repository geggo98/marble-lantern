/**
 * `defaultIds` takes every value from the crypto module (spec 2026-12-10-online-game, "Constraints": every random value comes from the
 * crypto module; Pre-1). Method: the crypto module is mocked with call-through spies; no production hook.
 * Contribution: the three entries of `defaultIds`.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../crypto/index.ts', async (orig) => {
  const m = await orig<typeof import('../crypto/index.ts')>();
  return { ...m, newGameId: vi.fn(m.newGameId), newChannelId: vi.fn(m.newChannelId), newSessionId: vi.fn(m.newSessionId) };
});

import * as crypto from '../crypto/index.ts';
import { defaultIds } from './ids.ts';

describe('defaultIds', () => {
  it('draws game IDs with newGameId, channel IDs with newChannelId and session IDs with newSessionId, and no entry the other names', () => {
    const g = defaultIds.newGameId();
    expect(vi.mocked(crypto.newGameId)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(crypto.newChannelId)).toHaveBeenCalledTimes(0);
    const c = defaultIds.newChannelId();
    expect(vi.mocked(crypto.newChannelId)).toHaveBeenCalledTimes(1);
    const s = defaultIds.newSessionId();
    expect(vi.mocked(crypto.newSessionId)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(crypto.newGameId)).toHaveBeenCalledTimes(1);
    for (const v of [g, c, s]) expect(v.length).toBe(16);
  });
});
