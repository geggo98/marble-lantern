// Origin: the server engines build (Hilla) type-checks web/src with noImplicitReturns; it reported FakeEngineCore.handle for the request type 'hopGains', which the switch did not handle (the fake answered undefined, silently).
// Expected value: protocol.ts documents hopGains for "the classical engines only"; every other engine answers 'unsupported' (client.explain.test.ts), and the fake does the same, as it does for 'bench'.
// Contributes no coverage (it exercises a branch added with the test).
import { describe, expect, it } from 'vitest';
import { EngineFailure } from '../protocol';
import { DEFAULT_VARIANT } from '../../game/variant';
import { FakeEngineCore } from './fake-engine';

describe('FakeEngineCore.handle', () => {
  it('answers a hopGains request with the failure unsupported, not with undefined', () => {
    const core = new FakeEngineCore();
    const attempt = () => core.handle({ id: 1, type: 'hopGains', history: [], moves: null, variant: DEFAULT_VARIANT });
    expect(attempt).toThrow(EngineFailure);
    expect(attempt).toThrow(expect.objectContaining({ code: 'unsupported' }));
  });
});
