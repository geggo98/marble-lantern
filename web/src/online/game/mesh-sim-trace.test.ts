/**
 * The traces of the mesh simulator of the Info part (web/src/about/data/mesh-sim.json) are what the game code does today.
 * Oracle: the generator `testing/mesh-sim-trace.ts` runs three real game instances per scenario and reads every state from them; the committed file must equal a fresh run,
 * value by value. The scenarios carry their own checks against the specs (`must(...)`: equal histories after a sync, the common ply of the view, the restart offers), and each
 * expected caption of a single delivery (`deliver(sel, expect)`) names what docs/plans/2026-12-14-online-help-and-three-players.spec.md says the receiver does.
 * Seen red: with one `moves` value of the committed file changed by hand, and with the duplicate row of `meshMoveVerdict` switched off (the scenario `duplicate` then stops).
 * To write the file again after a change of the game code: scripts/online/gen-mesh-sim-traces.zsh.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SimTraces } from '../../about/figures/mesh-sim-types';
import { generateTraces } from './testing/mesh-sim-trace';

const FILE = new URL('../../about/data/mesh-sim.json', import.meta.url);

/** One step per line, so that a change of the code shows as a readable diff. */
export function formatTraces(t: SimTraces): string {
  const lines = t.scenarios.map((s) => `    {"id":${JSON.stringify(s.id)},"start":${JSON.stringify(s.start)},"steps":[\n${s.steps.map((x) => `      ${JSON.stringify(x)}`).join(',\n')}\n    ]}`);
  return `{\n  "generator": ${JSON.stringify(t.generator)},\n  "scenarios": [\n${lines.join(',\n')}\n  ]\n}\n`;
}

describe('the traces of the mesh simulator', () => {
  it('a fresh run of every scenario on the real game code gives the committed file (else run scripts/online/gen-mesh-sim-traces.zsh and review the diff)', async () => {
    const fresh = await generateTraces();
    if (process.env.MESH_SIM_WRITE === '1') writeFileSync(FILE, formatTraces(fresh));
    const committed = JSON.parse(readFileSync(FILE, 'utf8')) as SimTraces;
    expect(committed.scenarios.map((s) => s.id)).toEqual(fresh.scenarios.map((s) => s.id));
    for (const [i, s] of fresh.scenarios.entries()) expect(committed.scenarios[i], `scenario ${s.id} differs from what the game code does now`).toEqual(JSON.parse(JSON.stringify(s)));
    expect(committed.generator).toEqual(fresh.generator);
  }, 120_000);

  it('a second run gives the same traces: the generator has no hidden clock or random source', async () => {
    expect(formatTraces(await generateTraces())).toBe(formatTraces(await generateTraces()));
  }, 120_000);
});
