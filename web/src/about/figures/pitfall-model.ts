// The model of the pitfall figure (figure 8.2): which case the controls pick, what the view of the abort looks like at each position of the
// observer, the verdict, and the layout of the nested boxes of panel 2. Pure functions, no React. Every state comes from the data file
// (about/data/pairing-abort.json, a cut of the Dafny traces); nothing here decides what the pairing code does.
import type { Algorithm, Observation, PairingCase, PairingFigureData, Position } from './pitfall-types';
import { ABORT_STEPS, POSITIONS } from './pitfall-types';

export type { Algorithm, Position } from './pitfall-types';

/** What the view of the entry says: open, open but frozen until the delete has finished (the code as of 77ae02a), or ended. */
export type ViewState = 'live' | 'frozen' | 'ended';

/**
 * `bad`: the view says "ended" and the record still takes a slot (the spec property fails). `early`: the old code shows "ended" before the
 * fix would, but the record is gone. `pf1`: the first fix (`mid`, 77ae02a) says "ended" after a failed delete (finding PF1). `kept`: after a
 * failed delete the current code keeps the view frozen to the end, because the pairing did not end (fix 258a740). `ok`: the view and the store
 * agree.
 */
export type Verdict = 'bad' | 'early' | 'pf1' | 'kept' | 'ok';

export function caseAt(data: PairingFigureData, deleteFails: boolean, position: Position): PairingCase {
  const c = data.cases.find((x) => x.deleteFails === deleteFails && x.position === position);
  if (!c) throw new Error(`pairing-abort.json has no case for deleteFails=${deleteFails}, position=${position}`);
  return c;
}

export const observation = (c: PairingCase, algorithm: Algorithm): Observation => c[algorithm];

/**
 * The view at a position. The trace says only "live" or "ended". "live" after the abort decided (position 1 and later) is the frozen view: the code
 * as of 77ae02a holds the view back until the delete has finished, and only then shows the end; the current code holds it for good when the
 * delete fails.
 */
export function viewState(c: PairingCase, algorithm: Algorithm): ViewState {
  const o = observation(c, algorithm);
  if (o.phase === 'ended') return 'ended';
  return c.position > 0 ? 'frozen' : 'live';
}

export function verdict(c: PairingCase, algorithm: Algorithm): Verdict {
  const o = observation(c, algorithm);
  const last = c.position === ABORT_STEPS.length;
  if (o.phase !== 'ended') return c.deleteFails && last ? 'kept' : 'ok';
  if (o.stored) return algorithm === 'mid' && c.deleteFails ? 'pf1' : 'bad';
  return algorithm === 'old' && !last ? 'early' : 'ok';
}

/**
 * The key of the text for where the reader looks, below `fig.pitfall.`. From the sent delete on (positions 2 to 4), a failed delete gets its own text:
 * the record is never deleted there, and the current code then shows no end, so "before the record is deleted", "after the record is deleted" and
 * "after the end is shown" would be wrong.
 */
export const positionKey = (position: Position, deleteFails: boolean): string => (deleteFails && position >= 2 ? `pos.${position}.fails` : `pos.${position}`);

/** The five cases of one choice of the controls, by position: what the timeline draws beside each step. */
export const timeline = (data: PairingFigureData, deleteFails: boolean): PairingCase[] => POSITIONS.map((p) => caseAt(data, deleteFails, p));

// ---- panel 2: nested boxes -------------------------------------------------------------------------------------------------------------------

/** The levels of panel 2 from the outside in: world, code, wiring that tests run, model, proved properties. */
export const LEVELS = ['world', 'code', 'tested', 'model', 'proved'] as const;
export type Level = (typeof LEVELS)[number];
export type Scope = 'before' | 'after';
export const SCOPES: readonly Scope[] = ['before', 'after'];

export type MarkId = 'pairing' | 'outside' | 'aiseat' | 'a12';

export interface Mark {
  id: MarkId;
  level: Level;
  /** Outlined with a dash: a mark whose findings are open. Since the fixes of 2026-12-22 no mark is; the field keeps the drawing for one that is. */
  dashed: boolean;
  /** The key of the text, below `fig.pitfall.mark.`. */
  text: string;
}

/**
 * Where each mark stands. The pairing abort is in the code and outside every proof before its model exists. With its model and the fixes of
 * 2026-12-22, the README of the model ("Results") lists T1 to T5 as proved for the current code, so the mark stands in the proved box. What the
 * pairing model leaves out (README, "What is modelled and what is not": cryptography, the SAS check, real IndexedDB, the mutual exclusion of
 * `locked()`, timers) stays in the code, outside every model: the mark `outside`. The test of the AI seat claimed more than `P1_Settled` promises,
 * so its claim stands in the ring of the model, outside the proved box. The wiring of `runner.ts` and `mesh-game.ts` is run by tests but not compared
 * with the model (ledger row A12).
 */
export function marks(scope: Scope): Mark[] {
  const pairing: Mark[] =
    scope === 'before'
      ? [{ id: 'pairing', level: 'code', dashed: false, text: 'pairing.before' }]
      : [
          { id: 'pairing', level: 'proved', dashed: false, text: 'pairing.after' },
          { id: 'outside', level: 'code', dashed: false, text: 'outside' },
        ];
  return [...pairing, { id: 'aiseat', level: 'model', dashed: false, text: 'aiseat' }, { id: 'a12', level: 'tested', dashed: false, text: 'a12' }];
}

export const VIEW_WIDTH = 320;
const FONT = 11;
const LINE = 14;
/** Average glyph width as a share of the font size; deliberately wide, so that a label never leaves its box. */
const GLYPH = 0.6;
const SIDE = 10;
const TOP_PAD = 8;
const BOTTOM_BAND = 32;
const INNER = 44;

/** Greedy word wrap by an estimated glyph width. A word longer than a line stays whole on its own line. */
export function wrapLabel(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line === '') line = word;
    else if (line.length + 1 + word.length <= maxChars) line += ` ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line !== '') lines.push(line);
  return lines;
}

export interface Box {
  level: Level;
  x: number;
  y: number;
  width: number;
  height: number;
  lines: string[];
  /** The baseline of the first line of the label. */
  textY: number;
  /** Where the marks of this level stand (the centre of the first mark glyph). */
  slot: { x: number; y: number };
}

export interface ScopeLayout {
  width: number;
  height: number;
  font: number;
  lineHeight: number;
  boxes: Box[];
}

const boxWidth = (i: number): number => VIEW_WIDTH - 2 * SIDE * i;

/** The boxes for the labels of the five levels (in the language of the page). The height follows the number of label lines. */
export function layoutScope(labels: Record<Level, string>): ScopeLayout {
  const lines = LEVELS.map((level, i) => wrapLabel(labels[level], Math.floor((boxWidth(i) - 2 * 8) / (FONT * GLYPH))));
  const tops = lines.map((l) => TOP_PAD + l.length * LINE + 4);
  const height = tops.reduce((a, b) => a + b, 0) + INNER + BOTTOM_BAND * (LEVELS.length - 1);
  let y = 0;
  const boxes = LEVELS.map((level, i): Box => {
    const bottom = height - BOTTOM_BAND * i;
    const box: Box = {
      level,
      x: SIDE * i,
      y,
      width: boxWidth(i),
      height: bottom - y,
      lines: lines[i]!,
      textY: y + TOP_PAD + FONT,
      slot: { x: SIDE * i + 18, y: i < LEVELS.length - 1 ? height - BOTTOM_BAND * (i + 1) + BOTTOM_BAND / 2 : y + tops[i]! + INNER / 2 },
    };
    y += tops[i]!;
    return box;
  });
  return { width: VIEW_WIDTH, height, font: FONT, lineHeight: LINE, boxes };
}
