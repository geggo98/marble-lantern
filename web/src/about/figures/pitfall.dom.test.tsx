// @vitest-environment jsdom
// The pitfall figure in jsdom: the opening state, the controls (code, failed delete, stepper by button and key, panel 2), what each position says, the
// nested boxes and their text twin, reduced motion, both languages, and the lazy wrapper.
// Oracles: docs/verification/online-pairing/README.md for what the view and the store say at a position (before 77ae02a: "ended" with the record
// stored after the decision; as of 77ae02a: frozen until the delete has finished; PF1: the first fix says "ended" with the record stored after a failed
// delete, the current code keeps the view frozen); the kit's design
// notes for the keys (Left, Right, Home, End); the convention of every figure svg (role=img with <title> and <desc>, e2e/about.spec.ts, probeSvgs).
// Sizes, colours and motion need a browser: e2e/about-network.spec.ts.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { Pitfall } from './Pitfall';
import { PitfallFigure } from './PitfallFigure';
import type { PitfallFigureProps } from './PitfallFigure';
import en from './pitfall.en.json';
import de from './pitfall.de.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  i18n.setLanguage('en');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  i18n.setLanguage('en');
});

const render = async (props: Partial<PitfallFigureProps> = {}): Promise<void> => {
  await act(async () => root.render(<PitfallFigure number={[8, 2]} {...props} />));
};
const q = <T extends Element = HTMLElement>(selector: string): T => {
  const el = host.querySelector<T>(selector);
  if (!el) throw new Error(`nothing matches ${selector}`);
  return el;
};
const all = <T extends Element = HTMLElement>(selector: string): T[] => Array.from(host.querySelectorAll<T>(selector));
/** The text that a reader gets: without the hidden texts that only keep a place at its height (`aria-hidden`). */
const text = (el: Element | null | undefined): string => {
  if (!el) return '';
  const copy = el.cloneNode(true) as Element;
  for (const hidden of Array.from(copy.querySelectorAll('[aria-hidden="true"]'))) hidden.remove();
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
};
const view = (): HTMLElement => q('.ml-pitfall');
const status = (): string => all('.ml-fig__status-line[role="status"] > span').map(text).join(' ');
const button = (label: string): HTMLButtonElement | undefined => all<HTMLButtonElement>('.ml-fig-stepper button').find((x) => x.getAttribute('aria-label') === label);
const click = async (label: string): Promise<void> => {
  const b = button(label);
  if (!b) throw new Error(`no button ${label}`);
  await act(async () => b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
};
const key = async (k: string): Promise<void> => {
  await act(async () => {
    q('.ml-fig-stepper').dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  });
};
const pick = async (input: HTMLInputElement): Promise<void> => {
  await act(async () => input.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
};
const radio = (label: string): HTMLInputElement => {
  const hit = all<HTMLLabelElement>('label.ml-fig-seg__opt').find((l) => text(l) === label);
  if (!hit) throw new Error(`no option ${label}`);
  return hit.querySelector('input')!;
};
const reduceMotion = (): void => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('prefers-reduced-motion'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
};
const E = en as Record<string, string>;
const D = de as Record<string, string>;
/** `whereKey` is the key of the position text below `fig.pitfall.`; a number stands for `pos.<n>`. */
const sentence = (cat: Record<string, string>, where: number | string, phase: string, stored: string, slots: number, verdict: string): string =>
  `${cat['fig.pitfall.pos']!.replace('{where}', cat[`fig.pitfall.${typeof where === 'number' ? `pos.${where}` : where}`]!)} ${cat['fig.pitfall.seen']!.replace('{phase}', phase).replace('{stored}', stored).replace('{slots}', String(slots))} ${cat[`fig.pitfall.verdict.${verdict}`]!}`;

describe('the opening state', () => {
  it('shows the abort before the fix, a reader after the second step (the shortest counterexample), and says that the view contradicts the store', async () => {
    await render();
    expect(view().dataset.algorithm).toBe('old');
    expect(view().dataset.position).toBe('2');
    expect(view().dataset.verdict).toBe('bad');
    expect(status()).toBe(sentence(E, 2, E['fig.pitfall.phase.ended']!, E['fig.pitfall.stored.yes']!, 1, 'bad'));
    expect(text(q('.ml-pitfall__trace'))).toBe(E['fig.pitfall.trace']!.replace('{id}', '4'));
  });

  it('names the figure and the two panels, and the caption is a polite live region', async () => {
    await render();
    expect(text(q('#fig-pitfall-title'))).toBe(E['fig.pitfall.title']);
    expect(q('figure#fig-pitfall').getAttribute('aria-labelledby')).toBe('fig-pitfall-title');
    expect(all('.ml-pitfall__panel h4').map(text)).toEqual([E['fig.pitfall.timeline.title'], E['fig.pitfall.scope.title']]);
    expect(text(q('.ml-fig__caption'))).toBe(E['fig.pitfall.caption']);
    expect(q('.ml-fig__status-line[role="status"]').getAttribute('aria-live')).toBe('polite');
  });

  it('lists the four steps of the abort in order, the failed delete as its own text, and the note on the second step', async () => {
    await render();
    expect(all('.ml-pitfall__step').map((s) => s.getAttribute('data-step'))).toEqual(['decide', 'readSend', 'delete', 'show']);
    expect(text(q('.ml-pitfall__step[data-step="decide"]'))).toBe(E['fig.pitfall.step.decide']);
    expect(text(q('.ml-pitfall__step[data-step="readSend"]'))).toBe(`${E['fig.pitfall.step.readSend']} ${E['fig.pitfall.step.readSend.note']}`);
    expect(text(q('.ml-pitfall__step[data-step="delete"]'))).toBe(E['fig.pitfall.step.delete']);
    expect(text(q('.ml-pitfall__step[data-step="show"]'))).toBe(E['fig.pitfall.step.show']);
  });

  it('the props open another state', async () => {
    await render({ algorithm: 'code', position: 4, deleteFails: true, scope: 'after' });
    expect(view().dataset.algorithm).toBe('code');
    expect(view().dataset.position).toBe('4');
    expect(view().dataset.fails).toBe('yes');
    expect(view().dataset.verdict).toBe('kept');
    expect(q('.ml-pitfall__scope').getAttribute('data-scope')).toBe('after');
    expect(text(q('.ml-pitfall__step[data-step="delete"]'))).toBe(E['fig.pitfall.step.delete.fails']);
    expect(text(q('.ml-pitfall__step[data-step="show"]'))).toBe(E['fig.pitfall.step.show.fails']);
  });

  it('each panel is labelled by its own heading, with an id from useId, so that two figures on one page cannot share an id', async () => {
    await render();
    const ids = all('.ml-pitfall__panel').map((s) => s.getAttribute('aria-labelledby'));
    expect(ids.map((id) => (id ? text(host.querySelector(`[id="${id}"]`)) : ''))).toEqual([E['fig.pitfall.timeline.title'], E['fig.pitfall.scope.title']]);
    expect(ids.some((id) => id === 'fig-pitfall-tl' || id === 'fig-pitfall-sc')).toBe(false);
  });
});

describe('the controls', () => {
  it('offers the three versions of the code: before the fix, the first fix and the current code', async () => {
    await render();
    expect(all<HTMLLabelElement>('label.ml-fig-seg__opt').slice(0, 3).map(text)).toEqual(['old', 'mid', 'code'].map((a) => E[`fig.pitfall.algo.${a}`]!.replace(/`/g, '')));
  });

  it.each(['mid', 'code'] as const)('the fixed code (%s) keeps the view frozen at the same position and ends the contradiction', async (alg) => {
    await render();
    await pick(radio(E[`fig.pitfall.algo.${alg}`]!.replace(/`/g, '')));
    expect(view().dataset.algorithm).toBe(alg);
    expect(view().dataset.verdict).toBe('ok');
    expect(status()).toBe(sentence(E, 2, E['fig.pitfall.phase.frozen']!, E['fig.pitfall.stored.yes']!, 1, 'ok'));
    expect(q('.ml-pitfall__tl').getAttribute('data-algorithm')).toBe(alg);
  });

  it('the stepper moves the reader of the view: one step forward shows the record deleted, and the old code is then early but consistent', async () => {
    await render();
    await click('One step forward');
    expect(view().dataset.position).toBe('3');
    expect(status()).toBe(sentence(E, 3, E['fig.pitfall.phase.ended']!, E['fig.pitfall.stored.no']!, 0, 'early'));
    await click('One step forward');
    expect(view().dataset.position).toBe('4');
    expect(status()).toBe(sentence(E, 4, E['fig.pitfall.phase.ended']!, E['fig.pitfall.stored.no']!, 0, 'ok'));
  });

  it('keys: Left and Right step, Home goes to the first step and End to the last, and reset to the start', async () => {
    await render();
    await key('ArrowLeft');
    expect(view().dataset.position).toBe('1');
    await key('End');
    expect(view().dataset.position).toBe('4');
    await key('Home');
    expect(view().dataset.position).toBe('1');
    await click('Back to the start');
    expect(view().dataset.position).toBe('0');
    expect(status()).toBe(sentence(E, 0, E['fig.pitfall.phase.live']!, E['fig.pitfall.stored.yes']!, 1, 'ok'));
  });

  it('a failed delete: the record stays and takes a slot; the first fix then says "ended" (PF1), the current code keeps the view frozen', async () => {
    await render({ position: 3 });
    await pick(q<HTMLInputElement>('.ml-fig-check input'));
    expect(view().dataset.fails).toBe('yes');
    expect(status()).toBe(sentence(E, 'pos.3.fails', E['fig.pitfall.phase.ended']!, E['fig.pitfall.stored.yes']!, 1, 'bad'));
    await pick(radio(E['fig.pitfall.algo.mid']!.replace(/`/g, '')));
    expect(status()).toBe(sentence(E, 'pos.3.fails', E['fig.pitfall.phase.frozen']!, E['fig.pitfall.stored.yes']!, 1, 'ok'));
    await click('One step forward');
    expect(view().dataset.verdict).toBe('pf1');
    expect(status()).toBe(sentence(E, 'pos.4.fails', E['fig.pitfall.phase.ended']!, E['fig.pitfall.stored.yes']!, 1, 'pf1'));
    await pick(radio(E['fig.pitfall.algo.code']!.replace(/`/g, '')));
    expect(view().dataset.verdict).toBe('kept');
    expect(status()).toBe(sentence(E, 'pos.4.fails', E['fig.pitfall.phase.frozen']!, E['fig.pitfall.stored.yes']!, 1, 'kept'));
  });

  it.each([
    ['en', E, 'One step back'],
    ['de', D, 'Einen Schritt zurück'],
  ] as const)('a failed delete (%s): positions 2 and 3 never say that the record is or will be deleted (README, PF1: the record stays)', async (lang, cat, back) => {
    i18n.setLanguage(lang);
    await render({ algorithm: 'code', deleteFails: true, position: 3 });
    expect(status()).toBe(sentence(cat, 'pos.3.fails', cat['fig.pitfall.phase.frozen']!, cat['fig.pitfall.stored.yes']!, 1, 'ok'));
    expect(status()).not.toContain(cat['fig.pitfall.pos.3']!);
    await click(back);
    expect(status()).toBe(sentence(cat, 'pos.2.fails', cat['fig.pitfall.phase.frozen']!, cat['fig.pitfall.stored.yes']!, 1, 'ok'));
    expect(status()).not.toContain(cat['fig.pitfall.pos.2']!);
  });

  it('the timeline marks the position of the reader once, between the steps that have run and those that have not', async () => {
    await render({ position: 3 });
    expect(all('.ml-pitfall__slot[data-here]').map((s) => s.getAttribute('data-slot'))).toEqual(['3']);
    expect(all('.ml-pitfall__step[data-done]').map((s) => s.getAttribute('data-step'))).toEqual(['decide', 'readSend', 'delete']);
    expect(text(q('.ml-pitfall__slot[data-here]'))).toBe(E['fig.pitfall.timeline.lane.observer']);
  });

  it('the bars show what the view says and whether the record is stored, row by row', async () => {
    await render({ algorithm: 'code' });
    const row = (s: string) => ({ view: q(`.ml-pitfall__step[data-step="${s}"] [data-bar="view"]`).getAttribute('data-view'), stored: q(`.ml-pitfall__step[data-step="${s}"] [data-bar="record"]`).getAttribute('data-stored') });
    expect(['decide', 'readSend', 'delete', 'show'].map(row)).toEqual([
      { view: 'live', stored: 'yes' },
      { view: 'frozen', stored: 'yes' },
      { view: 'frozen', stored: 'yes' },
      { view: 'frozen', stored: 'no' },
    ]);
  });
});

describe('panel 2: what a proof covers', () => {
  it('has an svg with role img, a title and a desc, and the same structure as a list of five levels from the outside in', async () => {
    await render();
    const svg = q('svg.ml-pitfall__svg');
    expect(svg.getAttribute('role')).toBe('img');
    expect(text(svg.querySelector(':scope > title')!)).toBe(E['fig.pitfall.scope.title']);
    expect(text(svg.querySelector(':scope > desc')!)).toBe(E['fig.pitfall.scope.alt']);
    expect((svg.getAttribute('aria-labelledby') ?? '').split(' ')).toEqual([svg.querySelector(':scope > title')!.id, svg.querySelector(':scope > desc')!.id]);
    expect(all('svg.ml-pitfall__svg .ml-pitfall__box').map((b) => b.getAttribute('data-level'))).toEqual(['world', 'code', 'tested', 'model', 'proved']);
    expect(all('.ml-pitfall__levels > li .ml-pitfall__level-name').map(text)).toEqual(['world', 'code', 'tested', 'model', 'proved'].map((l) => E[`fig.pitfall.scope.${l}`]));
  });

  it('before the pairing model: the pairing abort stands in the code, the other two marks in the model ring and the ring of the tests', async () => {
    await render();
    const where = (m: string) => all(`.ml-pitfall__box:has([data-mark="${m}"])`).map((b) => b.getAttribute('data-level'));
    expect(where('pairing')).toEqual(['code']);
    expect(where('aiseat')).toEqual(['model']);
    expect(where('a12')).toEqual(['tested']);
    expect(text(q('.ml-pitfall__levels li[data-level="code"]'))).toBe(`${E['fig.pitfall.scope.code']} ${E['fig.pitfall.mark.pairing.before']}`);
  });

  it('with the pairing model: the pairing abort moves into the proved box without a dash, what the model leaves out stays in the code, and the list says so', async () => {
    await render();
    await pick(radio(E['fig.pitfall.scope.when.after']!));
    expect(q('.ml-pitfall__scope').getAttribute('data-scope')).toBe('after');
    expect(all('.ml-pitfall__box:has([data-mark="pairing"])').map((b) => b.getAttribute('data-level'))).toEqual(['proved']);
    expect(q('svg.ml-pitfall__svg .ml-pitfall__mark[data-mark="pairing"]').hasAttribute('data-dashed')).toBe(false);
    expect(all('.ml-pitfall__box:has([data-mark="outside"])').map((b) => b.getAttribute('data-level'))).toEqual(['code']);
    expect(text(q('.ml-pitfall__levels li[data-level="proved"]'))).toBe(`${E['fig.pitfall.scope.proved']} ${E['fig.pitfall.mark.pairing.after']}`);
    expect(text(q('.ml-pitfall__levels li[data-level="code"]'))).toBe(`${E['fig.pitfall.scope.code']} ${E['fig.pitfall.mark.outside']!.replace(/`/g, '')}`);
    expect(text(q('.ml-pitfall__levels li[data-level="model"]'))).toContain('P1_Settled');
  });

  it('panel 2 does not change the narration of panel 1', async () => {
    await render();
    const before = status();
    await pick(radio(E['fig.pitfall.scope.when.after']!));
    expect(status()).toBe(before);
  });
});

describe('reduced motion', () => {
  it('there is no play button, and the steps still work by button and key', async () => {
    reduceMotion();
    await render();
    expect(button('Play')).toBeUndefined();
    await click('One step forward');
    await key('ArrowRight');
    expect(view().dataset.position).toBe('4');
  });
});

describe('a stable layout', () => {
  it('the narration keeps every text of the figure in its cell, hidden from screen readers, so that no step changes a height', async () => {
    await render();
    const ghosts = all('.ml-fig__status-line--ghost');
    expect(ghosts.length).toBe(30); // three versions of the code, delete ok or failed, five positions
    expect(ghosts.every((g) => g.getAttribute('aria-hidden') === 'true')).toBe(true);
  });
});

describe('German', () => {
  it('every visible text of the figure comes from the German catalog', async () => {
    i18n.setLanguage('de');
    await render();
    expect(text(q('#fig-pitfall-title'))).toBe(D['fig.pitfall.title']);
    expect(status()).toBe(sentence(D, 2, D['fig.pitfall.phase.ended']!, D['fig.pitfall.stored.yes']!, 1, 'bad'));
    expect(all('.ml-pitfall__panel h4').map(text)).toEqual([D['fig.pitfall.timeline.title'], D['fig.pitfall.scope.title']]);
    expect(text(q('svg.ml-pitfall__svg title'))).toBe(D['fig.pitfall.scope.title']);
    expect(text(q('.ml-pitfall__levels li[data-level="model"]'))).toContain(D['fig.pitfall.mark.aiseat']!.replace(/`/g, ''));
    expect(text(q('.ml-fig-legend'))).toContain(D['fig.pitfall.phase.frozen']);
  });
});

describe('the lazy wrapper', () => {
  it('Pitfall shows a busy placeholder first and then the figure with the given props', async () => {
    await act(async () => root.render(<Pitfall number={[8, 2]} algorithm="code" />));
    for (let i = 0; i < 50 && !host.querySelector('#fig-pitfall'); i++) await act(async () => new Promise<void>((r) => setTimeout(r, 10)));
    expect(view().dataset.algorithm).toBe('code');
    expect(host.querySelector('[data-pitfall="loading"]')).toBeNull();
  });
});
