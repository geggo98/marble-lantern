/**
 * The cut of the pairing traces that the pitfall figure of the Info part shows (web/src/about/data/pairing-abort.json).
 *
 * Input: testing/dafny-pairing-traces.json, the enumerated interleavings of the Dafny model of the pairing abort
 * (docs/verification/online-pairing/PairingTraces.dfy). Output: for each of the 10 pairs (the delete succeeds or fails, the observer reads the view
 * after 0 to 4 of the four steps of one user abort) the first trace of the file that has exactly that shape, with what the observer reads under
 * the algorithms `old` (the code before commit 77ae02a), `mid` (the code as of 77ae02a) and `code` (the current code). Nothing is computed here:
 * every value is copied from a trace, so the figure shows the model and never the runner.
 * Why this lives under web/src/online/: it reads the traces file next to the runner's tests. The figure itself imports only the JSON
 * (the offline build must hold no code of web/src/online/, scripts/web/build.zsh, check 6); types come from about/figures/pitfall-types.ts.
 */
import { ABORT_STEPS, POSITIONS } from '../../../about/figures/pitfall-types';
import type { AbortStep, Observation, PairingCase, PairingFigureData, Position } from '../../../about/figures/pitfall-types';

interface RawStep {
  a: string;
  by?: string;
  code?: Observation;
  mid?: Observation;
  old?: Observation;
}

export interface RawTrace {
  id: number;
  group: number;
  callers: string[];
  observers: number;
  deleteFails: boolean;
  split: boolean;
  steps: RawStep[];
}

export interface RawTraces {
  schema: string;
  generator: { inputsSha256: string };
  traces: RawTrace[];
}

/** The position of the observer in a trace of the shape "one user abort, one observer, the four steps in order", else null. */
export function shape(t: RawTrace): { position: Position } | null {
  if (t.group !== 1 || t.split || t.observers !== 1 || t.callers.length !== 1 || t.callers[0] !== 'user') return null;
  const kinds = t.steps.filter((s) => s.a !== 'observe').map((s) => s.a);
  if (kinds.length !== ABORT_STEPS.length || kinds.some((k, i) => k !== (ABORT_STEPS[i] as AbortStep))) return null;
  const at = t.steps.findIndex((s) => s.a === 'observe');
  return POSITIONS.includes(at as Position) ? { position: at as Position } : null;
}

const copy = (o: Observation): Observation => ({ phase: o.phase, usedSlots: o.usedSlots, stored: o.stored });

export function buildPairingFigure(file: RawTraces): PairingFigureData {
  const cases: PairingCase[] = [];
  for (const deleteFails of [false, true]) {
    for (const position of POSITIONS) {
      const t = file.traces.find((x) => x.deleteFails === deleteFails && shape(x)?.position === position);
      if (!t) throw new Error(`no trace for deleteFails=${deleteFails}, position=${position} in the traces file`);
      const seen = t.steps.find((s) => s.a === 'observe');
      if (!seen?.code || !seen.mid || !seen.old) throw new Error(`trace ${t.id}: the observer step has no observation`);
      cases.push({ deleteFails, position, trace: t.id, old: copy(seen.old), mid: copy(seen.mid), code: copy(seen.code) });
    }
  }
  return { source: { schema: file.schema, inputsSha256: file.generator.inputsSha256, traces: file.traces.length }, cases };
}

/** One case per line, so that a change of the model shows as a readable diff. */
export function formatPairingFigure(d: PairingFigureData): string {
  return `{\n  "source": ${JSON.stringify(d.source)},\n  "cases": [\n${d.cases.map((c) => `    ${JSON.stringify(c)}`).join(',\n')}\n  ]\n}\n`;
}
