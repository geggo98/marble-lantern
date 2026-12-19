// Engine.hopGains through the SwitchableEngine (hop-gains.ts): routed like analyse. A classical engine answers itself; while a net
// engine plays, the classical analysis engine (helper) answers; an engine without the method rejects with unsupported.
import { describe, expect, it } from 'vitest';
import { SwitchableEngine } from './switchable-engine';
import { EngineFailure } from '../engines/protocol';
import type { Engine, EngineId, HopGainReport } from '../engines/engine';

const report = { fetchMs: 0, inflateMs: 0, verifyMs: 0, instantiateMs: 0, tableInstallMs: 0, totalMs: 0, tableVerifiedBy: 'engine' as const };
const setup = { nodes: [100, 100] };

/** A fake engine; `gains` false leaves hopGains out, as the net and server engines do. */
function fake(id: EngineId, gains: boolean): Engine & { calls: string[] } {
  const calls: string[] = [];
  const e: Engine & { calls: string[] } = {
    calls,
    info: { id, labelKey: 'x', runtime: 'wasm', language: 'C++', version: '', binaryBytes: 0, binaryGzipBytes: 0 },
    init: async () => report,
    newGame: async () => undefined,
    legalMoves: async () => [],
    choose: async () => { throw new Error('not used'); },
    analyse: async () => { throw new Error('not used'); },
    outcome: async () => ({ kind: 'ongoing' }),
    dispose: () => undefined,
  };
  if (gains) {
    e.hopGains = async (history, moves): Promise<HopGainReport> => {
      calls.push(`hopGains:${history.length}:${moves === null ? 'all' : moves.join(',')}`);
      return { moves: moves ? [...moves] : [7], seats: 2, before: [id.length, 0], after: [[0, 0]] };
    };
  }
  return e;
}

describe('SwitchableEngine hopGains', () => {
  it('a classical engine answers itself', async () => {
    const sw = new SwitchableEngine();
    const cpp = fake('cpp-wasm', true);
    await sw.use(cpp, setup);
    const r = await sw.hopGains([1, 2], [5, 6]);
    expect(r.before[0]).toBe('cpp-wasm'.length);
    expect(cpp.calls).toEqual(['hopGains:2:5,6']);
  });

  it('while a net engine plays, the classical analysis engine answers and the net engine is never asked', async () => {
    const sw = new SwitchableEngine();
    const helper = fake('java-wasmgc', true);
    sw.setAnalysisSource(() => ({ id: 'java-wasmgc', create: () => helper }));
    const net = fake('net-wasm', false);
    await sw.use(net, setup);
    const r = await sw.hopGains([1], null);
    expect(r.before[0]).toBe('java-wasmgc'.length);
    expect(helper.calls).toEqual(['hopGains:1:all']);
    expect(net.calls).toEqual([]);
  });

  it('an engine without the method (a net or server engine without a helper) rejects with unsupported', async () => {
    const sw = new SwitchableEngine();
    await sw.use(fake('net-webgpu', false), setup);
    await expect(sw.hopGains([], null)).rejects.toBeInstanceOf(EngineFailure);
    await expect(sw.hopGains([], null)).rejects.toMatchObject({ code: 'unsupported' });
  });
});

describe('SwitchableEngine analyses (Engine.analyses)', () => {
  it('follows the engine in use: true without an engine and for one that does not say, false for an engine that declares it cannot analyse', async () => {
    const sw = new SwitchableEngine();
    expect(sw.analyses).toBe(true);
    await sw.use(fake('cpp-wasm', true), setup);
    expect(sw.analyses).toBe(true);
    const server = Object.assign(fake('server:browser', false), { analyses: false });
    await sw.use(server, setup);
    expect(sw.analyses).toBe(false);
    await sw.use(fake('cpp-wasm', true), setup);
    expect(sw.analyses).toBe(true);
  });
});
