/**
 * The data of the pitfall figure (web/src/about/data/pairing-abort.json) is the cut of the model's traces that testing/pairing-figure.ts makes.
 * Oracle: docs/verification/online-pairing/README.md. "Why this model exists" and the row D0 of "Results": the code before commit 77ae02a (`old`)
 * sets `ended` at its decision, so the view says "ended" while the record is stored; as of the commit (`mid`) the view stays frozen ("live") until
 * the delete has finished. "Findings", PF1: after a failed delete `mid` still says "ended" while the record stays; the current code (`code`, fix
 * 258a740) keeps the view frozen, because the pairing did not end. The slot cap of the P2 spec counts stored pairing records, so `usedSlots` is 1
 * exactly while the record is stored (start: one record, one slot). The committed file must equal a fresh cut of testing/dafny-pairing-traces.json.
 * To write the file again: scripts/online/gen-pairing-figure.zsh.
 * Contribution: no branch of the runner; the test ties the figure to the model, so the figure cannot show a state that the model does not have.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PairingCase, PairingFigureData } from '../../about/figures/pitfall-types';
import { buildPairingFigure, formatPairingFigure, shape } from './testing/pairing-figure';
import type { RawTrace, RawTraces } from './testing/pairing-figure';

const TRACES = new URL('./testing/dafny-pairing-traces.json', import.meta.url);
const OUT = new URL('../../about/data/pairing-abort.json', import.meta.url);
const README = readFileSync(new URL('../../../../docs/verification/online-pairing/README.md', import.meta.url), 'utf8');
const raw = JSON.parse(readFileSync(TRACES, 'utf8')) as RawTraces;

const at = (cases: PairingCase[], deleteFails: boolean, position: number): PairingCase => {
  const c = cases.find((x) => x.deleteFails === deleteFails && x.position === position);
  if (!c) throw new Error(`no case ${deleteFails}/${position}`);
  return c;
};

describe('the committed data', () => {
  it('equals a fresh cut of the traces of the model (else run scripts/online/gen-pairing-figure.zsh and review the diff)', () => {
    const fresh = buildPairingFigure(raw);
    if (process.env.PAIRING_FIGURE_WRITE === '1') writeFileSync(OUT, formatPairingFigure(fresh));
    expect(JSON.parse(readFileSync(OUT, 'utf8')) as PairingFigureData).toEqual(fresh);
  });

  it('is formatted as the generator writes it, so that a hand edit shows', () => {
    expect(readFileSync(OUT, 'utf8')).toBe(formatPairingFigure(buildPairingFigure(raw)));
  });

  it('states the number of traces that the README states for the oracle (5,716)', () => {
    const { traces } = buildPairingFigure(raw).source;
    expect(README, `README.md must state ${traces.toLocaleString('en-US')} enumerated interleavings`).toContain(`replays ${traces.toLocaleString('en-US')} enumerated interleavings`);
  });
});

describe('what the cases say, by the README of the model', () => {
  const { cases } = buildPairingFigure(raw);

  it('has ten cases: the delete succeeds or fails, the observer after 0 to 4 steps', () => {
    expect(cases.map((c) => `${c.deleteFails ? "fails" : "ok"}@${c.position}`)).toEqual(["ok@0", "ok@1", "ok@2", "ok@3", "ok@4", "fails@0", "fails@1", "fails@2", "fails@3", "fails@4"]);
  });

  it('D0: before 77ae02a the view says "ended" with the record stored right after the decision; as of 77ae02a it stays "live" until the delete has finished', () => {
    for (const p of [1, 2]) {
      const c = at(cases, false, p);
      expect(c.old, `old, position ${p}: ended with the record stored (README, D0)`).toEqual({ phase: 'ended', usedSlots: 1, stored: true });
      for (const alg of ['mid', 'code'] as const) expect(c[alg], `${alg}, position ${p}: the frozen view is live, the record is stored (README, D0)`).toEqual({ phase: 'live', usedSlots: 1, stored: true });
    }
  });

  it('after a successful delete the record is gone and the slot is free; the fixed code shows "ended" only after the last step', () => {
    for (const alg of ['mid', 'code'] as const) expect(at(cases, false, 3)[alg]).toEqual({ phase: 'live', usedSlots: 0, stored: false });
    expect(at(cases, false, 3).old).toEqual({ phase: 'ended', usedSlots: 0, stored: false });
    for (const alg of ['old', 'mid', 'code'] as const) expect(at(cases, false, 4)[alg]).toEqual({ phase: 'ended', usedSlots: 0, stored: false });
  });

  it('before the decision all three algorithms agree: live, record stored, one slot', () => {
    for (const f of [false, true]) for (const alg of ['old', 'mid', 'code'] as const) expect(at(cases, f, 0)[alg]).toEqual({ phase: 'live', usedSlots: 1, stored: true });
  });

  it('PF1: after a failed delete the first fix (mid) says "ended" while the record stays and takes a slot; the current code keeps the view frozen', () => {
    expect(at(cases, true, 4).mid).toEqual({ phase: 'ended', usedSlots: 1, stored: true });
    expect(at(cases, true, 3).mid).toEqual({ phase: 'live', usedSlots: 1, stored: true });
    for (const p of [1, 2, 3, 4]) expect(at(cases, true, p).code, `code, position ${p} (README, PF1, fix 258a740)`).toEqual({ phase: 'live', usedSlots: 1, stored: true });
  });

  it('a slot is in use exactly while the record is stored', () => {
    for (const c of cases) for (const o of [c.old, c.mid, c.code]) expect(o.usedSlots, `trace ${c.trace}`).toBe(o.stored ? 1 : 0);
  });
});

describe('the choice of a trace', () => {
  const step = (a: string): { a: string } => ({ a });
  const good: RawTrace = { id: 7, group: 1, callers: ['user'], observers: 1, deleteFails: false, split: false, steps: [step('decide'), step('readSend'), step('observe'), step('delete'), step('show')] };

  it('takes an abort by the user alone, with one observer and the four steps in order', () => {
    expect(shape(good)).toEqual({ position: 2 });
  });

  it.each([
    ['a second caller', { callers: ['user', 'peer'] }],
    ['group 2', { group: 2 }],
    ['a split call', { split: true }],
    ['no observer', { observers: 0 }],
    ['two observers', { observers: 2 }],
    ['the steps in another order', { steps: [step('readSend'), step('decide'), step('observe'), step('delete'), step('show')] }],
  ])('rejects %s', (_name, over) => {
    expect(shape({ ...good, ...over })).toBeNull();
  });

  it('fails loudly when the traces hold no trace for a case, never with a shorter file', () => {
    expect(() => buildPairingFigure({ ...raw, traces: [] })).toThrow(/no trace for deleteFails=false, position=0/);
  });
});
