// The model of the pitfall figure: the verdicts and views of the cases, the layout of the nested boxes, the marks, and the texts in both languages.
// Oracles: docs/verification/online-pairing/README.md ("Why this model exists": before commit 77ae02a the view said "ended" while the record was stored;
// the table "Results", row D0; "Findings", PF1: after a failed delete the first fix (77ae02a, `mid`) still said "ended", and the current code keeps the
// view frozen; "What is modelled and what is not" for the mark `outside`); ledger row A12 of
// docs/verification/online-mesh/LEDGER.md for the unchecked wiring; plain geometry for the layout (a box lies inside its parent, a label inside its
// box, a mark in the band of its own level). Whether the data is what the model says: web/src/online/contacts/pairing-figure.test.ts.
import { describe, expect, it } from 'vitest';
import data from '../data/pairing-abort.json';
import en from './pitfall.en.json';
import de from './pitfall.de.json';
import { LEVELS, SCOPES, VIEW_WIDTH, caseAt, layoutScope, marks, observation, positionKey, timeline, verdict, viewState, wrapLabel } from './pitfall-model';
import type { Algorithm, Level, Position, Verdict } from './pitfall-model';
import { ABORT_STEPS, POSITIONS } from './pitfall-types';
import type { PairingFigureData } from './pitfall-types';

const DATA = data as unknown as PairingFigureData;
const ALGORITHMS: readonly Algorithm[] = ['old', 'mid', 'code'];
const at = (fails: boolean, p: Position) => caseAt(DATA, fails, p);
const labels = (cat: Record<string, string>): Record<Level, string> => Object.fromEntries(LEVELS.map((l) => [l, cat[`fig.pitfall.scope.${l}`]!])) as Record<Level, string>;

describe('verdict: what the view and the store say together', () => {
  it('the code before 77ae02a says "ended" with the record stored after its decision, and the first fix and the current code do not (README, D0)', () => {
    for (const p of [1, 2] as const) {
      expect(verdict(at(false, p), 'old'), `old, position ${p}`).toBe('bad');
      expect(verdict(at(false, p), 'mid'), `mid, position ${p}`).toBe('ok');
      expect(verdict(at(false, p), 'code'), `code, position ${p}`).toBe('ok');
    }
  });

  it('after the delete the old code is early but consistent, and all three are consistent after the end', () => {
    expect(verdict(at(false, 3), 'old')).toBe('early');
    expect(verdict(at(false, 3), 'mid')).toBe('ok');
    expect(verdict(at(false, 3), 'code')).toBe('ok');
    for (const a of ALGORITHMS) expect(verdict(at(false, 4), a)).toBe('ok');
  });

  it('before the decision nobody has ended anything: no contradiction, whatever the delete does later', () => {
    for (const a of ALGORITHMS) for (const f of [false, true]) expect(verdict(at(f, 0), a)).toBe('ok');
  });

  it('PF1: a failed delete leaves the first fix with "ended" and a stored record after the last step, and only there', () => {
    expect(verdict(at(true, 4), 'mid')).toBe('pf1');
    for (const p of [0, 1, 2, 3] as const) expect(verdict(at(true, p), 'mid'), `position ${p}`).toBe('ok');
  });

  it('PF1 fixed: after a failed delete the current code keeps the view frozen to the end, with the record and its slot (README, PF1, 258a740)', () => {
    expect(verdict(at(true, 4), 'code')).toBe('kept');
    for (const p of [0, 1, 2, 3] as const) expect(verdict(at(true, p), 'code'), `position ${p}`).toBe('ok');
  });

  it('a failed delete keeps the old code wrong at every position from the decision on', () => {
    for (const p of [1, 2, 3, 4] as const) expect(verdict(at(true, p), 'old'), `position ${p}`).toBe('bad');
  });

  it('over all thirty choices of the controls: 6 contradictions (all in the old code), 1 finding PF1, 1 kept view, 1 early view, 21 others', () => {
    const count: Record<Verdict, number> = { bad: 0, early: 0, pf1: 0, kept: 0, ok: 0 };
    for (const a of ALGORITHMS) for (const f of [false, true]) for (const p of POSITIONS) count[verdict(at(f, p), a)]++;
    expect(count).toEqual({ bad: 6, early: 1, pf1: 1, kept: 1, ok: 21 });
    for (const f of [false, true]) for (const p of POSITIONS) expect(verdict(at(f, p), 'code'), `code never contradicts: ${f}/${p}`).not.toBe('bad');
  });
});

describe('viewState: open, frozen or ended', () => {
  it('the view is frozen exactly while the fixed code has decided and has not shown the end; after a failed delete the current code shows no end', () => {
    for (const a of ['mid', 'code'] as const) expect(POSITIONS.map((p) => viewState(at(false, p), a)), a).toEqual(['live', 'frozen', 'frozen', 'frozen', 'ended']);
    expect(POSITIONS.map((p) => viewState(at(true, p), 'mid'))).toEqual(['live', 'frozen', 'frozen', 'frozen', 'ended']);
    expect(POSITIONS.map((p) => viewState(at(true, p), 'code'))).toEqual(['live', 'frozen', 'frozen', 'frozen', 'frozen']);
  });

  it('the old code ends the view at its decision', () => {
    expect(POSITIONS.map((p) => viewState(at(false, p), 'old'))).toEqual(['live', 'ended', 'ended', 'ended', 'ended']);
  });

  it('the timeline lists the five positions in order, and the observation follows the algorithm', () => {
    const t = timeline(DATA, false);
    expect(t.map((c) => c.position)).toEqual([0, 1, 2, 3, 4]);
    expect(observation(t[1]!, 'old').phase).toBe('ended');
    expect(observation(t[1]!, 'code').phase).toBe('live');
  });

  it('a case that the data does not hold is an error, never a silent default', () => {
    expect(() => caseAt({ ...DATA, cases: [] }, false, 0)).toThrow(/no case for deleteFails=false, position=0/);
  });

  it('the abort has the four steps that the README lists, so that positions 0 to 4 lie between them', () => {
    expect(ABORT_STEPS).toEqual(['decide', 'readSend', 'delete', 'show']);
    expect(POSITIONS.length).toBe(ABORT_STEPS.length + 1);
  });
});

describe('wrapLabel', () => {
  it('breaks at spaces, never inside a word, and keeps all words in order', () => {
    expect(wrapLabel('aa bb cc dd', 5)).toEqual(['aa bb', 'cc dd']);
    expect(wrapLabel('aa bb cc dd', 20)).toEqual(['aa bb cc dd']);
  });

  it('puts a word that is longer than the line on a line of its own', () => {
    expect(wrapLabel('a verylongword b', 4)).toEqual(['a', 'verylongword', 'b']);
  });

  it('gives no lines for an empty text', () => {
    expect(wrapLabel('', 10)).toEqual([]);
  });
});

describe.each([
  ['en', en],
  ['de', de],
] as const)('layoutScope (%s)', (_lang, cat) => {
  const layout = layoutScope(labels(cat as Record<string, string>));
  it('has the five boxes from the outside in, each inside its parent with room for the parent label', () => {
    expect(layout.boxes.map((b) => b.level)).toEqual([...LEVELS]);
    layout.boxes.forEach((b, i) => {
      if (i === 0) return;
      const p = layout.boxes[i - 1]!;
      expect(b.x, `${b.level} left`).toBeGreaterThan(p.x);
      expect(b.x + b.width, `${b.level} right`).toBeLessThan(p.x + p.width);
      expect(b.y, `${b.level} top is below the label of ${p.level}`).toBeGreaterThanOrEqual(p.textY + (p.lines.length - 1) * layout.lineHeight);
      expect(b.y + b.height, `${b.level} bottom`).toBeLessThan(p.y + p.height);
    });
    expect(layout.boxes[0]!.width).toBe(VIEW_WIDTH);
    expect(layout.boxes[0]!.y + layout.boxes[0]!.height).toBe(layout.height);
  });

  it('keeps every label line inside its box (estimated glyph width) and every word of the label', () => {
    for (const b of layout.boxes) {
      expect(b.lines.join(' '), b.level).toBe(labels(cat as Record<string, string>)[b.level]);
      for (const line of b.lines) expect(line.length * layout.font * 0.6, `${b.level}: "${line}"`).toBeLessThanOrEqual(b.width - 8);
    }
  });

  it('puts the mark slot of a ring into the band under its inner box, and the slot of the innermost box below its label', () => {
    layout.boxes.forEach((b, i) => {
      const inner = layout.boxes[i + 1];
      expect(b.slot.x).toBeGreaterThan(b.x);
      expect(b.slot.x).toBeLessThan(b.x + b.width);
      if (inner) {
        expect(b.slot.y, `${b.level} slot is below ${inner.level}`).toBeGreaterThan(inner.y + inner.height);
        expect(b.slot.y, `${b.level} slot is inside ${b.level}`).toBeLessThan(b.y + b.height);
      } else {
        expect(b.slot.y).toBeGreaterThan(b.y + b.lines.length * layout.lineHeight);
        expect(b.slot.y).toBeLessThan(b.y + b.height);
      }
    });
  });
});

describe('layoutScope with a long label', () => {
  const long = 'A label that is much longer than any real label of the figure, so that every box has to break it into several lines';
  const layout = layoutScope({ world: long, code: long, tested: long, model: long, proved: long });

  it('breaks it into lines that each fit the box, in every box, and grows the figure with the number of lines', () => {
    for (const b of layout.boxes) {
      expect(b.lines.length, b.level).toBeGreaterThan(2);
      for (const line of b.lines) expect(line.length * layout.font * 0.6, `${b.level}: "${line}"`).toBeLessThanOrEqual(b.width - 8);
    }
    expect(layout.height).toBeGreaterThan(layoutScope(labels(en as Record<string, string>)).height);
  });
});

describe('positionKey: where the reader looks', () => {
  it('a failed delete has its own text from the sent delete on, because the record is never deleted and the current code shows no end (README, PF1)', () => {
    expect(POSITIONS.map((p) => positionKey(p, true))).toEqual(['pos.0', 'pos.1', 'pos.2.fails', 'pos.3.fails', 'pos.4.fails']);
    expect(POSITIONS.map((p) => positionKey(p, false))).toEqual(['pos.0', 'pos.1', 'pos.2', 'pos.3', 'pos.4']);
  });
});

describe('marks', () => {
  it('has three marks before the pairing model and four with it, each at one level', () => {
    expect(marks('before').map((m) => m.id)).toEqual(['pairing', 'aiseat', 'a12']);
    expect(marks('after').map((m) => m.id)).toEqual(['pairing', 'outside', 'aiseat', 'a12']);
  });

  it('puts the pairing abort in the code before its model and into the proved box after it, with no dash: PF1 to PF4 are fixed (README, "Results")', () => {
    const before = marks('before').find((m) => m.id === 'pairing')!;
    const after = marks('after').find((m) => m.id === 'pairing')!;
    expect([before.level, before.dashed]).toEqual(['code', false]);
    expect([after.level, after.dashed]).toEqual(['proved', false]);
  });

  it('with the pairing model, what the model leaves out stays in the code, outside every model (README, "What is modelled and what is not")', () => {
    expect(marks('after').find((m) => m.id === 'outside')!.level).toBe('code');
    for (const cat of [en, de] as Record<string, string>[]) expect(cat['fig.pitfall.mark.outside']).toContain('`locked()`');
  });

  it('the claim of the AI-seat test stands in the ring of the model outside the proved box, and the unchecked wiring in the ring of the tests (A12)', () => {
    for (const s of SCOPES) {
      expect(marks(s).find((m) => m.id === 'aiseat')!.level).toBe('model');
      expect(marks(s).find((m) => m.id === 'a12')!.level).toBe('tested');
    }
  });

  it('every mark has a text in both languages', () => {
    for (const s of SCOPES) for (const m of marks(s)) for (const cat of [en, de] as Record<string, string>[]) expect(cat[`fig.pitfall.mark.${m.text}`], m.text).toBeTruthy();
  });
});

describe('the texts of the figure', () => {
  const E = en as Record<string, string>;
  const D = de as Record<string, string>;
  /** The names of the `{name}` placeholders of a text, sorted. */
  const placeholders = (t: string): string[] => [...t.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();

  it('has the same keys and the same placeholders in German and English', () => {
    expect(Object.keys(D).sort()).toEqual(Object.keys(E).sort());
    expect(Object.keys(E).filter((k) => JSON.stringify(placeholders(E[k]!)) !== JSON.stringify(placeholders(D[k]!)))).toEqual([]);
  });

  it('holds no bare digit but the number of a panel: a datum reaches the page only as a placeholder filled from the data (the page-wide rule of network-facts.test.ts)', () => {
    for (const [lang, cat] of [['en', E], ['de', D]] as const) {
      const bare = Object.entries(cat).flatMap(([k, t]) => (t.replace(/`[^`]*`/g, ' ').replace(/\b(?:Panel|Teil) [12]\b/g, ' ').replace(/\{\w+\}/g, ' ').replace(/\b[A-Z]{1,2}\d+\b/g, ' ').match(/\d+/g) ?? []).map((d) => `${lang} ${k}: ${d}`));
      expect(bare).toEqual([]);
    }
  });

  it('has a text for every position, step, phase, verdict, level, state and algorithm that the figure shows', () => {
    const wanted = [
      ...POSITIONS.flatMap((p) => [positionKey(p, false), positionKey(p, true)]),
      ...ABORT_STEPS.map((s) => `step.${s}`),
      'step.delete.fails',
      'step.show.fails',
      'step.readSend.note',
      ...['live', 'frozen', 'ended'].map((v) => `phase.${v}`),
      'stored.yes',
      'stored.no',
      ...['bad', 'ok', 'early', 'pf1', 'kept'].map((v) => `verdict.${v}`),
      ...LEVELS.map((l) => `scope.${l}`),
      ...SCOPES.map((s) => `scope.when.${s}`),
      ...ALGORITHMS.map((a) => `algo.${a}`),
    ].map((k) => `fig.pitfall.${k}`);
    for (const k of wanted) for (const cat of [E, D]) expect(cat[k], k).toBeTruthy();
  });
});
