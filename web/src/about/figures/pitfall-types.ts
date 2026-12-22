// The shapes of the data behind the pitfall figure (web/src/about/data/pairing-abort.json). Types only, no code: the extractor
// (web/src/online/contacts/testing/pairing-figure.ts) and the figure (PitfallFigure.tsx, pitfall-model.ts) both import them, and the figure
// imports nothing else that the extractor uses. The offline build holds no code of web/src/online/ (scripts/web/build.zsh, check 6).
//
// The data is a cut of the traces of the Dafny model of the pairing abort (web/src/online/contacts/testing/dafny-pairing-traces.json): the
// traces of one user abort with one observer, for the three algorithms `old` (the code before commit 77ae02a), `mid` (the code as of 77ae02a,
// the first fix) and `code` (the current code, with the fixes of 2026-12-22).

/** The four steps of an abort between two `await`s, in the order of the model (docs/verification/online-pairing/README.md, "The steps"). */
export const ABORT_STEPS = ['decide', 'readSend', 'delete', 'show'] as const;
export type AbortStep = (typeof ABORT_STEPS)[number];

/** Where the observer reads the view: after this many of the four steps (0 before the abort decides, 4 after the end is shown). */
export type Position = 0 | 1 | 2 | 3 | 4;
export const POSITIONS: readonly Position[] = [0, 1, 2, 3, 4];

export type Algorithm = 'old' | 'mid' | 'code';

/** What the observer reads: `list()` for the entry (`phase`) and `store.usedSlots()` (`usedSlots`); `stored` is whether the record is in the store. */
export interface Observation {
  phase: 'live' | 'ended';
  usedSlots: number;
  stored: boolean;
}

export interface PairingCase {
  /** The delete of the record fails (finding PF1). */
  deleteFails: boolean;
  position: Position;
  /** The id of the model trace that the observations come from (`id` in dafny-pairing-traces.json). */
  trace: number;
  old: Observation;
  mid: Observation;
  code: Observation;
}

export interface PairingFigureData {
  /** `schema` and `generator.inputsSha256` of the traces file that this cut was taken from. */
  source: { schema: string; inputsSha256: string; traces: number };
  cases: PairingCase[];
}
