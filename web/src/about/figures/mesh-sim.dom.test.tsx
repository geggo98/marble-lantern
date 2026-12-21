// @vitest-environment jsdom
// The mesh simulator in jsdom: the opening state, the stepper (buttons and keys), the caption with its reference into the formal model, the stage and
// the state table after single steps, the scenario picker, the speed of the playback, reduced motion, both languages, and the lazy wrapper.
// Oracles: the task of 2026-12-21 for the controls (play and pause, a step forward and back, speed, reset, a scenario picker; reduced motion: no animation,
// the steps still work; a live caption); the kit's design notes for the keys (Left, Right, Home, End); for what a step shows, the recorded trace itself
// (web/src/about/data/mesh-sim.json), whose content the test web/src/online/game/mesh-sim-trace.test.ts ties to the game code. Sizes, colours and motion
// need a browser: the harness page web/e2e/harness/meshsim.html.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { MeshSim } from './MeshSim';
import { MESH_SIM_TRACES, MeshSimFigure } from './MeshSimFigure';
import { SPEEDS } from './mesh-sim-model';
import en from './mesh-sim.en.json';
import de from './mesh-sim.de.json';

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
  vi.useRealTimers();
  i18n.setLanguage('en');
});

const render = async (props: { scenario?: 'happy' | 'lost' | 'pause' | 'desync' | 'undo' } = {}): Promise<void> => {
  await act(async () => root.render(<MeshSimFigure number={[1, 9]} {...props} />));
};
const q = <T extends Element = HTMLElement>(selector: string): T => {
  const el = host.querySelector<T>(selector);
  if (!el) throw new Error(`nothing matches ${selector}`);
  return el;
};
const all = <T extends Element = HTMLElement>(selector: string): T[] => Array.from(host.querySelectorAll<T>(selector));
/** The text that a reader gets: without the hidden texts that only keep a place at its height (`aria-hidden`, drawn invisible). */
const text = (el: Element | null | undefined): string => {
  if (!el) return '';
  const copy = el.cloneNode(true) as Element;
  for (const hidden of Array.from(copy.querySelectorAll('[aria-hidden="true"]'))) hidden.remove();
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
};
const view = (): HTMLElement => q('.ml-meshsim__view');
/** The live caption: its step label and its sentence, joined by one space (the kit sets them in two elements). */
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
const choose = async (id: string): Promise<void> => {
  const select = q<HTMLSelectElement>('select');
  await act(async () => {
    select.value = id;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
};
const slips = (where: string): string[] => all(`svg.ml-meshsim__svg .ml-meshsim__slip[data-where="${where}"]`).map((e) => text(e));
const cell = (linkId: string, column: number): string => text(q(`tr[data-link="${linkId}"]`).children[column]);
const happy = MESH_SIM_TRACES.scenarios.find((s) => s.id === 'happy')!;
const reduceMotion = (): void => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('prefers-reduced-motion'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
};

describe('the opening state', () => {
  it('shows the first scenario at position 0: its opening sentence, no step label, nothing on the way, and no reference into the model', async () => {
    await render();
    expect(view().dataset.scenario).toBe('happy');
    expect(view().dataset.step).toBe('0');
    expect(status()).toBe(en['fig.meshsim.intro.happy']);
    expect(all('svg.ml-meshsim__svg .ml-meshsim__slip')).toHaveLength(0);
    expect(text(q('.ml-meshsim__ref [data-ref="none"]'))).toBe(en['fig.meshsim.ref.none']);
    expect(text(q('.ml-fig-stepper__pos'))).toContain(`0 / ${happy.steps.length}`);
  });

  it('names the figure, the stage and the table, and the caption is a polite live region', async () => {
    await render();
    expect(text(q('#fig-meshsim-title'))).toBe(en['fig.meshsim.title']);
    expect(q('figure#fig-meshsim').getAttribute('aria-labelledby')).toBe('fig-meshsim-title');
    expect(q('svg.ml-meshsim__svg').getAttribute('role')).toBe('img');
    // the convention of every figure svg (e2e/about.spec.ts, probeSvgs): role=img with a <title> and a <desc> as direct children, named by them
    const svg = q('svg.ml-meshsim__svg');
    expect(text(svg.querySelector(':scope > title')!), 'the stage svg needs a <title> child: the figure title').toBe(en['fig.meshsim.title']);
    expect(text(svg.querySelector(':scope > desc')!), 'the stage svg needs a <desc> child: the stage text').toBe(en['fig.meshsim.stage']);
    const ids = (svg.getAttribute('aria-labelledby') ?? '').split(' ');
    expect(ids, 'aria-labelledby names the title and the desc').toEqual([svg.querySelector(':scope > title')!.id, svg.querySelector(':scope > desc')!.id]);
    expect(text(q('table caption'))).toBe(en['fig.meshsim.table']);
    expect(q('.ml-fig__status-line[role="status"]').getAttribute('aria-live')).toBe('polite');
    expect(all('table thead th').map(text)).toEqual([en['fig.meshsim.col.link'], en['fig.meshsim.col.state'], en['fig.meshsim.col.queue'], en['fig.meshsim.col.waiting']]);
  });

  it('the prop `scenario` opens another scenario', async () => {
    await render({ scenario: 'undo' });
    expect(view().dataset.scenario).toBe('undo');
    expect(q<HTMLSelectElement>('select').value).toBe('undo');
    expect(status()).toBe(en['fig.meshsim.intro.undo']);
  });
});

describe('one step forward and back', () => {
  it('step 1 of the first scenario: A has played, two MOVEs are on the way, both ACK queues of A hold ply 0, and the caption cites the proved lemma', async () => {
    await render();
    await click('One step forward');
    expect(view().dataset.step).toBe('1');
    expect(view().dataset.cap).toBe('play');
    expect(status()).toBe(`Step 1 of ${happy.steps.length}: ${en['fig.meshsim.cap.play'].replace('{who}', 'A').replace('{ply}', '0')}`);
    expect(slips('flight')).toEqual(['MOVE 0', 'MOVE 0']);
    expect(all('svg.ml-meshsim__svg .ml-meshsim__slip[data-fresh]')).toHaveLength(2);
    expect([cell('AB', 2), cell('AC', 2), cell('BA', 2)]).toEqual(['0', '0', 'none']);
    expect(q('svg.ml-meshsim__svg .ml-meshsim__node[data-side="A"]').hasAttribute('data-active')).toBe(true);
    expect(q('svg.ml-meshsim__svg .ml-meshsim__node[data-side="B"]').hasAttribute('data-active')).toBe(false);
    const ref = q<HTMLAnchorElement>('.ml-meshsim__ref a');
    expect(ref.dataset.ref).toBe('lemma');
    expect(text(ref)).toBe('proved lemma P3_OneEntryPerMove (MeshTheorems.dfy)');
    expect(ref.getAttribute('href')).toMatch(/docs\/verification\/online-mesh\/MeshTheorems\.dfy$/);
  });

  it('step 2: the MOVE to B has arrived (in the column of B, with an arrow from A), the other MOVE and the new ACK are on the way, and B is on turn', async () => {
    await render();
    await click('One step forward');
    await click('One step forward');
    expect(slips('arrived')).toEqual(['MOVE 0']);
    expect(slips('flight').sort()).toEqual(['ACK 1', 'MOVE 0']);
    expect(all('.ml-meshsim__arrow').map((a) => a.getAttribute('data-arrow'))).toEqual(['AB']);
    expect(all('svg.ml-meshsim__svg .ml-meshsim__turn').map((t) => t.closest('[data-side]')!.getAttribute('data-side'))).toEqual(['B']);
    expect(text(q('tbody[data-side="B"] .ml-meshsim__side-facts'))).toBe('moves on the board: 1 · on turn');
    expect(text(q('svg.ml-meshsim__svg .ml-meshsim__node[data-side="B"] .ml-meshsim__count'))).toBe('1');
  });

  it('a step back returns to the state before it; at position 0 the back button is disabled and does nothing', async () => {
    await render();
    await click('One step forward');
    await click('One step forward');
    await click('One step back');
    expect(view().dataset.step).toBe('1');
    expect(slips('arrived')).toEqual([]);
    await click('One step back');
    expect(view().dataset.step).toBe('0');
    expect(button('One step back')!.getAttribute('aria-disabled')).toBe('true');
    await click('One step back');
    expect(view().dataset.step).toBe('0');
  });

  it('the keys of the stepper: Right and Left step, End goes to the last step, Home to the first, and reset to position 0', async () => {
    await render();
    await key('ArrowRight');
    await key('ArrowRight');
    await key('ArrowLeft');
    expect(view().dataset.step).toBe('1');
    await key('End');
    expect(view().dataset.step).toBe(String(happy.steps.length));
    expect(button('One step forward')!.getAttribute('aria-disabled')).toBe('true');
    await key('ArrowRight');
    expect(view().dataset.step).toBe(String(happy.steps.length));
    await key('Home');
    expect(view().dataset.step).toBe('1');
    await click('Back to the start');
    expect(view().dataset.step).toBe('0');
  });
});

describe('what the stage and the table show in the scenarios', () => {
  it('lost: the stuck MOVE is marked while it is on the way, and the rebuild shows it as never read and the link as renewed', async () => {
    await render({ scenario: 'lost' });
    await key('ArrowRight');
    expect(all('svg.ml-meshsim__svg .ml-meshsim__slip[data-stuck]').map(text)).toEqual(['MOVE 0']);
    for (let i = 0; i < 3; i++) await key('ArrowRight');
    expect(cell('AC', 1)).toBe(en['fig.meshsim.link.unconfirmed']);
    await key('ArrowRight');
    expect(view().dataset.cap).toBe('rebuild');
    expect(slips('lost')).toEqual(['MOVE 0']);
    expect(q('svg.ml-meshsim__svg .ml-meshsim__edge[data-pair="AC"]').getAttribute('data-changed')).toBe('renew');
    expect(q('svg.ml-meshsim__svg .ml-meshsim__edge[data-pair="AC"]').getAttribute('data-state')).toBe('syncing');
    expect(text(q<HTMLAnchorElement>('.ml-meshsim__ref a'))).toBe('definition LeaveA (Session.dfy)');
  });

  it('pause: while C holds the SYNC of A, the link A–C is drawn and named as paused on both ends, without a number of seconds, and C lists what it holds back', async () => {
    await render({ scenario: 'pause' });
    const steps = MESH_SIM_TRACES.scenarios.find((s) => s.id === 'pause')!.steps;
    const at = steps.findIndex((s) => s.cap === 'ack.wait') + 1;
    for (let i = 0; i < at; i++) await key('ArrowRight');
    expect(q('svg.ml-meshsim__svg .ml-meshsim__edge[data-pair="AC"]').getAttribute('data-state')).toBe('paused');
    expect(q('svg.ml-meshsim__svg .ml-meshsim__edge[data-pair="AC"] .ml-meshsim__mark').getAttribute('data-state')).toBe('paused');
    expect([cell('AC', 1), cell('CA', 1)]).toEqual(['Sync paused', 'Sync paused']);
    expect(cell('CA', 3)).toBe('SYNC 1, ACK 1');
    expect(text(q('tbody[data-side="C"] .ml-meshsim__side-phase'))).toBe('not started');
    expect(text(q('.ml-meshsim__table'))).not.toMatch(/\d\s*(s|ms|seconds)\b/);
  });

  it('desync: the faulty side is drawn and named as faulty, and at the end both honest sides name the common position, ply 2', async () => {
    await render({ scenario: 'desync' });
    expect(q('svg.ml-meshsim__svg .ml-meshsim__node[data-side="C"]').getAttribute('data-phase')).toBe('faulty');
    expect(text(q('tbody[data-side="C"] .ml-meshsim__side-phase'))).toBe(en['fig.meshsim.phase.faulty']);
    await key('End');
    for (const s of ['A', 'B']) {
      expect(text(q(`tbody[data-side="${s}"] .ml-meshsim__side-phase`))).toBe('over: desync');
      expect(text(q(`tbody[data-side="${s}"] .ml-meshsim__side-facts`))).toBe('moves on the board: 4 · common position: ply 2');
    }
    expect(text(q<HTMLAnchorElement>('.ml-meshsim__ref a'))).toBe('proved lemma P6_RestartIsAValidStart (MeshTheorems.dfy)');
  });

  it('undo: the side that took back shows fewer moves than it keeps stored, and END travels marked as a signal of the service', async () => {
    await render({ scenario: 'undo' });
    const steps = MESH_SIM_TRACES.scenarios.find((s) => s.id === 'undo')!.steps;
    const at = steps.findIndex((s) => s.cap === 'undo') + 1;
    for (let i = 0; i < at; i++) await key('ArrowRight');
    expect(text(q('tbody[data-side="C"] .ml-meshsim__side-phase'))).toBe('over: took back a move');
    expect(text(q('tbody[data-side="C"] .ml-meshsim__side-facts'))).toBe('moves on the board: 2 · stored: 4 · position after the take-back: ply 2');
    expect(all('svg.ml-meshsim__svg .ml-meshsim__slip[data-service]').map(text)).toEqual(['END 2', 'END 2']);
    expect(text(q<HTMLAnchorElement>('.ml-meshsim__ref a'))).toBe('assumption A18 of the ledger (LEDGER.md)');
  });

  it('the caption of every step of every scenario is a filled sentence: no placeholder and no key is left', async () => {
    await render();
    for (const s of MESH_SIM_TRACES.scenarios) {
      await choose(s.id);
      for (let k = 1; k <= s.steps.length; k++) {
        await key('ArrowRight');
        expect(status(), `${s.id} step ${k}`).not.toMatch(/[{}]|fig\.meshsim/);
        expect(view().dataset.cap).toBe(s.steps[k - 1]!.cap);
      }
    }
  });
});

describe('the scenario picker', () => {
  it('lists the eight scenarios; choosing one shows its opening state at position 0 and its own number of steps', async () => {
    await render();
    expect(all<HTMLOptionElement>('select option').map((o) => o.value)).toEqual(MESH_SIM_TRACES.scenarios.map((s) => s.id));
    await key('ArrowRight');
    await key('ArrowRight');
    await choose('outage');
    const outage = MESH_SIM_TRACES.scenarios.find((s) => s.id === 'outage')!;
    expect(view().dataset.scenario).toBe('outage');
    expect(view().dataset.step).toBe('0');
    expect(status()).toBe(en['fig.meshsim.intro.outage']);
    expect(text(q('.ml-fig-stepper__pos'))).toContain(`0 / ${outage.steps.length}`);
    await key('End');
    expect(view().dataset.step).toBe(String(outage.steps.length));
  });
});

describe('playback and speed', () => {
  it('play advances one step per interval of the chosen speed and stops at the last step; pause stops it', async () => {
    vi.useFakeTimers();
    await render({ scenario: 'undo' });
    const undo = MESH_SIM_TRACES.scenarios.find((s) => s.id === 'undo')!;
    await click('Play');
    expect(q('.ml-fig__status-line[role="status"]').getAttribute('aria-live')).toBe('off'); // no flood of announcements while it plays
    await act(async () => vi.advanceTimersByTime(SPEEDS.normal - 1));
    expect(view().dataset.step).toBe('0'); // OFF: one millisecond before the interval
    await act(async () => vi.advanceTimersByTime(1));
    expect(view().dataset.step).toBe('1'); // ON: at the interval
    await click('Pause');
    await act(async () => vi.advanceTimersByTime(SPEEDS.normal * 3));
    expect(view().dataset.step).toBe('1');
    await click('Play');
    await act(async () => vi.advanceTimersByTime(SPEEDS.normal * (undo.steps.length + 2)));
    expect(view().dataset.step).toBe(String(undo.steps.length));
    expect(button('Play')).toBeDefined(); // it stopped by itself
  });

  it('"Fast" halves the wait and "Slow" lengthens it', async () => {
    vi.useFakeTimers();
    await render();
    const pick = async (label: string): Promise<void> => {
      const radio = all<HTMLInputElement>('input[type="radio"]').find((r) => text(r.closest('label')) === label)!;
      await act(async () => radio.click());
    };
    expect(all<HTMLInputElement>('input[type="radio"]').map((r) => [text(r.closest('label')), r.checked])).toEqual([['Slow', false], ['Normal', true], ['Fast', false]]);
    await pick('Fast');
    await click('Play');
    await act(async () => vi.advanceTimersByTime(SPEEDS.fast));
    expect(view().dataset.step).toBe('1');
    await click('Pause');
    await pick('Slow');
    await click('Play');
    await act(async () => vi.advanceTimersByTime(SPEEDS.slow - 1));
    expect(view().dataset.step).toBe('1');
    await act(async () => vi.advanceTimersByTime(1));
    expect(view().dataset.step).toBe('2');
  });
});

describe('reduced motion', () => {
  it('there is no play button and no speed switch, and the steps still work by button and key', async () => {
    reduceMotion();
    await render();
    expect(button('Play')).toBeUndefined();
    expect(all('input[type="radio"]')).toHaveLength(0);
    await click('One step forward');
    await key('ArrowRight');
    expect(view().dataset.step).toBe('2');
    expect(slips('arrived')).toEqual(['MOVE 0']);
    expect(status()).toContain('Step 2 of');
  });
});

describe('a stable layout', () => {
  it('each changing text of the table and the reference keeps every other text of its scenario in the same cell, hidden from screen readers, so that no step changes a height', async () => {
    await render({ scenario: 'lost' });
    const ghosts = all('tr[data-link="AC"] td')[0]!.querySelectorAll('.ml-meshsim__ghost');
    expect(Array.from(ghosts).every((g) => g.getAttribute('aria-hidden') === 'true')).toBe(true);
    // the link A–C of this scenario is in turn: plays, plays with an unconfirmed move, Sync, Sync paused
    expect([text(all('tr[data-link="AC"] td')[0]), ...Array.from(ghosts).map((g) => g.textContent)].sort()).toEqual(['Sync', 'Sync paused', 'plays', 'plays, unconfirmed']);
    expect(all('.ml-meshsim__ref .ml-meshsim__ghost').length).toBeGreaterThan(3);
    expect(all('.ml-meshsim__ref a')).toHaveLength(0); // position 0 has no link, and a hidden text is never a link
  });
});

describe('German', () => {
  it('every visible text of the figure comes from the German catalog', async () => {
    i18n.setLanguage('de');
    await render({ scenario: 'pause' });
    expect(text(q('#fig-meshsim-title'))).toBe(de['fig.meshsim.title']);
    expect(status()).toBe(de['fig.meshsim.intro.pause']);
    expect(all<HTMLOptionElement>('select option').map((o) => text(o))).toEqual(MESH_SIM_TRACES.scenarios.map((s) => (de as Record<string, string>)[`fig.meshsim.scenario.${s.id}`]));
    await key('ArrowRight');
    expect(status()).toContain(de['fig.meshsim.cap.play'].replace('{who}', 'A').replace('{ply}', '0'));
    expect(text(q('tbody[data-side="C"] .ml-meshsim__side-phase'))).toBe('nicht gestartet');
    expect(text(q<HTMLAnchorElement>('.ml-meshsim__ref a'))).toBe('bewiesenes Lemma P3_OneEntryPerMove (MeshTheorems.dfy)');
    expect(text(q('.ml-fig-legend'))).toContain(de['fig.meshsim.legend.paused']);
  });
});

describe('the lazy wrapper', () => {
  it('MeshSim shows a busy placeholder first and then the figure with the given scenario', async () => {
    await act(async () => root.render(<MeshSim number={[1, 9]} scenario="lost" />));
    for (let i = 0; i < 50 && !host.querySelector('#fig-meshsim'); i++) await act(async () => new Promise<void>((r) => setTimeout(r, 10)));
    expect(view().dataset.scenario).toBe('lost');
    expect(host.querySelector('[data-meshsim="loading"]')).toBeNull();
  });
});
