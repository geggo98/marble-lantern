/**
 * The P4 instance fits the calls that P5 uses (type-level check; spec "Module layout": the instance is a parameter, no runtime import).
 */
import { describe, expect, it } from 'vitest';
import type { OnlineCore } from '../transport/index.ts';
import type { OnlineLike } from './types';

describe('OnlineCore against OnlineLike', () => {
  it('assigns without a cast: the compiler checks the shapes of the P4 spec', () => {
    const fits = (core: OnlineCore): OnlineLike => core;
    expect(typeof fits).toBe('function');
  });
});
