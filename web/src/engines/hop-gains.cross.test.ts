// The hopGains request (Engine.hopGains, hop-gains.ts) on the three browser engines, through their request handlers as the worker runs them:
// C++ Wasm (shw_hop_gains), TeaVM Wasm GC and TeaVM JS (Web.hopGains). Requirements checked:
//  - the three engines give identical reports along played games of every variant that has its own move generator: two players, three
//    players, long hop, 5 rows, open and pass-through corners;
//  - the report has the shape of the contract (moves = legalMoves order, `seats` entries per row, `after` has one row per move);
//  - the values follow the definition (hop-gains.ts) for the classic game: an oracle written here from legalMoves and the per-cell distance
//    of the features report (a source independent of the code under test) gives the same G(s) for the seat to move and, after a move, for the
//    next seat;
//  - a move list is measured in the order given; illegal moves and histories fail with the protocol codes; hopGains between moves leaves
//    every choose result as it was (the measurement touches no game or analysis player).
// Skipped when an engine build or the table is missing, like the other real-engine tests; under REQUIRE_ENGINE_ASSETS=1 it fails instead.
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_VARIANT } from '../game/variant';
import type { Variant } from '../game/variant';
import type { ChooseResult, FeatureReport, HopGainReport } from './engine';
import { moveFrom, moveTo } from './engine';
import { CppCore } from './cpp/core';
import type { CppModule, CppModuleFactory } from './cpp/core';
import { CppRequestHandler } from './cpp/handler';
import { JavaCore } from './java/core';
import type { JavaModule } from './java/core';
import { JavaRequestHandler } from './java/handler';
import { loadJavaModuleInNode } from './java/node';
import type { Request } from './protocol';

const path = (rel: string): string => fileURLToPath(new URL(`../../public/${rel}`, import.meta.url));
const files = [
  'engines/cpp/engine-cpp.js', 'engines/cpp/engine-cpp.wasm',
  'engines/java/engine-java.js', 'engines/java/engine-java.wasm', 'engines/java/engine-java.wasm-runtime.js',
  'tables/rows2.bin.gz', 'tables/rows2.manifest.json',
];
const present = files.every((f) => existsSync(path(f)));
const required = process.env.REQUIRE_ENGINE_ASSETS === '1';

const table = (): ArrayBuffer => new Uint8Array(gunzipSync(readFileSync(path('tables/rows2.bin.gz')))).buffer;
const cppFactory: CppModuleFactory = async () =>
  ((await import(/* @vite-ignore */ pathToFileURL(path('engines/cpp/engine-cpp.js')).href)) as { default: CppModuleFactory }).default();
/** Serves the table manifest only: the handlers get the table bytes handed over and check them against it. */
const manifestFetch = (async () => new Response(readFileSync(path('tables/rows2.manifest.json'), 'utf8'))) as unknown as typeof fetch;

interface Handler {
  handle(request: Request): Promise<unknown>;
}
type Body = Request extends infer R ? (R extends Request ? Omit<R, 'id'> : never) : never;

let nextId = 1;
const send = (h: Handler, request: Body): Promise<unknown> => h.handle({ ...request, id: nextId++ } as Request);
const hopGains = async (h: Handler, history: readonly number[], moves: readonly number[] | null = null, variant: Variant = DEFAULT_VARIANT): Promise<HopGainReport> =>
  (await send(h, { type: 'hopGains', history: [...history], moves: moves === null ? null : [...moves], variant })) as HopGainReport;
const legal = async (h: Handler, history: readonly number[], variant: Variant): Promise<number[]> =>
  (await send(h, { type: 'legalMoves', history: [...history], variant })) as number[];
const features = async (h: Handler, history: readonly number[]): Promise<FeatureReport> =>
  (await send(h, { type: 'features', history: [...history], variant: DEFAULT_VARIANT })) as FeatureReport;

async function handlers(): Promise<{ name: string; handler: Handler }[]> {
  const assets = (engine: string[]): Extract<Request, { type: 'init' }>['assets'] =>
    ({ engine, manifest: 'rows2.manifest.json', tableGz: 'rows2.bin.gz' }) as Extract<Request, { type: 'init' }>['assets'];
  const cpp = new CppRequestHandler({ importFactory: async () => cppFactory, fetch: manifestFetch, subtle: globalThis.crypto.subtle });
  await cpp.handle({ id: nextId++, type: 'init', assets: assets([path('engines/cpp/engine-cpp.js')]), table: table() } as Request);
  const java = async (target: 'wasm-gc' | 'js'): Promise<Handler> => {
    const h = new JavaRequestHandler({ loadModule: loadJavaModuleInNode, fetch: manifestFetch, subtle: globalThis.crypto.subtle });
    const urls = target === 'js'
      ? [path('engines/java/engine-java.js')]
      : [path('engines/java/engine-java.wasm'), path('engines/java/engine-java.wasm-runtime.js')];
    await h.handle({ id: nextId++, type: 'init', assets: assets(urls), table: table() } as Request);
    return h;
  };
  return [
    { name: 'cpp-wasm', handler: cpp },
    { name: 'java-wasmgc', handler: await java('wasm-gc') },
    { name: 'java-js', handler: await java('js') },
  ];
}

/** A game of pseudo-random legal moves (a fixed linear congruential generator, so every run plays the same game); no search is needed. */
async function randomGame(h: Handler, variant: Variant, plies: number, seed: number): Promise<number[]> {
  const history: number[] = [];
  let state = seed;
  for (let ply = 0; ply < plies; ply++) {
    const moves = await legal(h, history, variant);
    if (moves.length === 0) break;
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    history.push(moves[(state >>> 8) % moves.length]!);
  }
  return history;
}

const VARIANTS: { label: string; variant: Variant }[] = [
  { label: '2 players, adjacent', variant: DEFAULT_VARIANT },
  { label: '3 players', variant: { jump: 'adjacent', players: 3 } },
  { label: '2 players, long hop', variant: { jump: 'long', players: 2 } },
  { label: '3 players, long hop', variant: { jump: 'long', players: 3 } },
  { label: '2 players, 5 rows', variant: { jump: 'adjacent', players: 2, rows: 5 } },
  { label: '3 players, 5 rows, long hop', variant: { jump: 'long', players: 3, rows: 5 } },
  { label: '2 players, open corners', variant: { jump: 'adjacent', players: 2, camps: 'open' } },
  { label: '3 players, pass-through corners', variant: { jump: 'adjacent', players: 3, camps: 'pass-through' } },
  { label: '3 players, full ranking', variant: { jump: 'adjacent', players: 3, ranking: 'full' } },
];

describe('an engine file built before the hop gains export (an older cached file)', () => {
  it('gives unsupported with the hint to reload, not a TypeError', async () => {
    const cpp = await CppCore.create(async () => ({}) as CppModule);
    expect(() => cpp.hopGains([], null)).toThrow(expect.objectContaining({ code: 'unsupported', message: expect.stringContaining('reload') }));
    const java = JavaCore.create({} as JavaModule);
    expect(() => java.hopGains([], null)).toThrow(expect.objectContaining({ code: 'unsupported', message: expect.stringContaining('reload') }));
  });
});

it.runIf(required)('the engine files of the hop gains cross test are present (REQUIRE_ENGINE_ASSETS=1)', () => {
  expect(files.filter((f) => !existsSync(path(f)))).toEqual([]);
});

describe.skipIf(!present)('hopGains gives identical reports in C++ Wasm, TeaVM Wasm GC and TeaVM JS', () => {
  it('along a game of every variant, with the shape of the contract', async () => {
    const all = await handlers();
    const first = all[0]!.handler;
    for (const { label, variant } of VARIANTS) {
      const history = await randomGame(first, variant, 60, 7);
      expect(history.length, label).toBeGreaterThan(30);
      for (const ply of [0, 1, 2, 5, 17, 40, history.length - 1]) {
        const h = history.slice(0, ply);
        const [a, ...rest] = await Promise.all(all.map(({ handler }) => hopGains(handler, h, null, variant)));
        for (const [i, other] of rest.entries()) expect(other, `${all[i + 1]!.name} against ${all[0]!.name}: ${label} at ply ${ply}`).toStrictEqual(a);
        expect(a!.moves, `${label} at ply ${ply}`).toStrictEqual(await legal(first, h, variant));
        expect(a!.seats).toBe(variant.players);
        expect(a!.before).toHaveLength(variant.players);
        expect(a!.after).toHaveLength(a!.moves.length);
        for (const row of [a!.before, ...a!.after]) {
          expect(row, label).toHaveLength(variant.players);
          for (const g of row) expect(Number.isInteger(g) && g >= 0, `${label} ply ${ply}: ${g}`).toBe(true);
        }
      }
    }
  }, 300_000);

  it('for the classic game follows the definition: an oracle from legalMoves and the distances of the features report', async () => {
    const all = await handlers();
    const first = all[0]!.handler;
    const history = await randomGame(first, DEFAULT_VARIANT, 70, 11);
    for (const ply of [0, 1, 6, 21, 40, 69]) {
      const h = history.slice(0, ply);
      const { distance } = await features(first, h);
      /** G(seat) from the legal moves of a position in which `seat` is to move. */
      const gain = async (hist: readonly number[], seat: 0 | 1): Promise<number> =>
        Math.max(0, ...(await legal(first, hist, DEFAULT_VARIANT)).map((m) => distance[seat][moveFrom(m)]! - distance[seat][moveTo(m)]!));
      const mover = (ply % 2) as 0 | 1;
      const report = await hopGains(first, h);
      expect(report.before[mover], `before, seat ${mover}, ply ${ply}`).toBe(await gain(h, mover));
      // after a few moves: the seat that is to move next is measured by the oracle (the mover of the move keeps no turn)
      for (const i of [0, Math.floor(report.moves.length / 2), report.moves.length - 1]) {
        const next = (1 - mover) as 0 | 1;
        expect(report.after[i]![next], `after move ${i} at ply ${ply}, seat ${next}`).toBe(await gain([...h, report.moves[i]!], next));
      }
    }
  }, 300_000);

  it('measures a list of moves in the order given, and rejects illegal moves and histories with the protocol codes', async () => {
    for (const { name, handler } of await handlers()) {
      const moves = await legal(handler, [], DEFAULT_VARIANT);
      const list = [moves[3]!, moves[0]!];
      const r = await hopGains(handler, [], list);
      expect(r.moves, name).toStrictEqual(list);
      const full = await hopGains(handler, []);
      expect(r.after, name).toStrictEqual([full.after[3]!, full.after[0]!]);
      await expect(hopGains(handler, [], [0x7f7f]), name).rejects.toMatchObject({ code: 'illegal-move' });
      await expect(hopGains(handler, [0x7f7f]), name).rejects.toMatchObject({ code: 'illegal-history' });
    }
  }, 120_000);

  it('between the moves of a game, leaves every choose result as it was', async () => {
    const all = await handlers();
    const play = async (h: Handler, withGains: boolean): Promise<ChooseResult[]> => {
      await send(h, { type: 'newGame', setup: { nodes: [2000, 2000] } });
      const history: number[] = [];
      const out: ChooseResult[] = [];
      for (let ply = 0; ply < 16; ply++) {
        if (withGains) await hopGains(h, history);
        const c = (await send(h, { type: 'choose', history: [...history] })) as ChooseResult;
        out.push(c);
        history.push(c.move);
      }
      return out;
    };
    const strip = (rs: ChooseResult[]) => rs.map(({ move, score, depth, nodes }) => ({ move, score, depth, nodes }));
    for (const { name, handler } of all) {
      const plain = strip(await play(handler, false));
      expect(strip(await play(handler, true)), name).toEqual(plain);
    }
  }, 180_000);
});
