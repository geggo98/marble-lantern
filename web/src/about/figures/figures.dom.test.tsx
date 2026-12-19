// @vitest-environment jsdom
// The figures of topics 1 and 2 in jsdom with the real catalogs: state machine of the steppers, switches and sliders, keyboard of the
// tree, and the numbers on the screen against the data files (V5 counter 55 of 210, V6 score +179). Layout needs a browser; the
// screenshot script web/e2e/about-shots.spec.ts covers it.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { topic as architecture } from '../topics/architecture';
import { topic as classical } from '../topics/classical';
import type { AboutCatalog } from '../i18n/catalog';
import { ArchFigure } from './ArchFigure';
import { TreeFigure } from './TreeFigure';
import { AlphaBetaFigure } from './AlphaBetaFigure';
import { EvalFigure } from './EvalFigure';
import { BudgetFigure } from './BudgetFigure';
import { edgeKey } from './arch-model';
import offline from '../data/arch-offline.json';
import treeData from '../data/source-tree.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const arch = architecture.catalog as AboutCatalog<string>;
const classic = classical.catalog as AboutCatalog<string>;

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const render = async (node: React.JSX.Element): Promise<void> => {
  await act(async () => root.render(node));
};
const q = <T extends Element = HTMLElement>(selector: string): T => {
  const el = host.querySelector<T>(selector);
  if (!el) throw new Error(`nothing matches ${selector}`);
  return el;
};
const byLabel = (label: string): HTMLElement => q(`[aria-label="${label}"]`);
/** Focus moves state in the figure (the tab stop follows the focus), so it runs inside act like a click. */
const focus = (el: HTMLElement): void => act(() => el.focus());
const click = (el: Element): void => act(() => (el as HTMLElement).click());
const key = (el: Element, k: string): void => {
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  });
};
const setRange = (el: HTMLInputElement, value: number): void => {
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(el, String(value));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
};
const states = (attr: string): Record<string, string | null> =>
  Object.fromEntries(Array.from(host.querySelectorAll<HTMLElement>(`[${attr}]`)).map((el) => [el.getAttribute(attr)!, el.getAttribute('data-state')]));
const status = (): string => q('.ml-fig__status').textContent ?? '';
const forward = (): void => click(byLabel('One step forward'));

describe('V1, V2, V3 (box diagrams)', () => {
  it('V1: idle shows no state; step 2 lights the request path, dims the rest and narrates it', async () => {
    await render(<ArchFigure catalog={arch} kind="offline" number={[1, 2]} />);
    expect(Object.values(states('data-box')).every((s) => s === null)).toBe(true);
    forward();
    forward();
    const s = states('data-box');
    expect(Object.keys(s)).toHaveLength(offline.boxes.length);
    expect(Object.entries(s).filter(([, v]) => v === 'active').map(([k]) => k).sort()).toEqual(['controller', 'session', 'workerClient']);
    expect(Object.entries(s).filter(([, v]) => v === 'dim')).toHaveLength(offline.boxes.length - 3);
    expect(status()).toContain('Step 2 of 6');
    expect(q('.ml-fig-stepper__pos').textContent).toContain('2 / 6');
    // the edges of step 2 are the 4th and 5th edge of the file
    const active = Array.from(host.querySelectorAll('g[data-edge] path[data-state="active"]')).map((p) => p.closest('g')!.getAttribute('data-edge'));
    expect([...new Set(active)]).toEqual([String(offline.edges.findIndex((e) => edgeKey(e) === 'controller-session')), String(offline.edges.findIndex((e) => edgeKey(e) === 'session-workerClient'))]);
  });

  it('V1: Home and End of the stepper go to step 1 and 6; reset returns to idle', async () => {
    await render(<ArchFigure catalog={arch} kind="offline" number={[1, 2]} />);
    const group = q('.ml-fig-stepper');
    key(group, 'End');
    expect(q('.ml-fig-stepper__pos').textContent).toContain('6 / 6');
    key(group, 'Home');
    expect(q('.ml-fig-stepper__pos').textContent).toContain('1 / 6');
    click(byLabel('Back to the start'));
    expect(q('.ml-fig-stepper__pos').textContent).toContain('0 / 6');
  });

  it('V1: the undo variant has 3 steps with its own texts and resets the stepper', async () => {
    await render(<ArchFigure catalog={arch} kind="offline" number={[1, 2]} />);
    key(q('.ml-fig-stepper'), 'End');
    click(q('.ml-fig-check input'));
    expect(q('.ml-fig-stepper__pos').textContent).toContain('0 / 3');
    forward();
    expect(status()).toContain('Step 1 of 3');
    expect(status()).toContain('You undo a move while the worker still searches');
    expect(Object.entries(states('data-box')).filter(([, v]) => v === 'active').map(([k]) => k).sort()).toEqual(['controller', 'page', 'workerClient']);
  });

  it('V1: the flow switch dims the edges of the other kind and a box opens its detail with source chips; Escape closes it', async () => {
    await render(<ArchFigure catalog={arch} kind="offline" number={[1, 2]} />);
    const radio = (label: string): HTMLInputElement => Array.from(host.querySelectorAll<HTMLInputElement>('.ml-fig-seg input')).find((i) => i.parentElement?.textContent === label)!;
    click(radio('Control flow'));
    const edges = Array.from(host.querySelectorAll<SVGGElement>('g[data-edge]'));
    expect(edges.filter((g) => g.getAttribute('data-kind') === 'data').every((g) => g.querySelector('path')!.getAttribute('data-state') === 'dim')).toBe(true);
    expect(edges.filter((g) => g.getAttribute('data-kind') === 'control').every((g) => g.querySelector('path')!.getAttribute('data-state') === null)).toBe(true);
    const box = q('[data-box="workerClient"]');
    click(box);
    expect(q('.ml-fig__detail-title').textContent).toBe('Worker client');
    expect(Array.from(host.querySelectorAll('.ml-fig__detail-chips a')).map((a) => a.lastElementChild!.lastElementChild!.textContent)).toContain('web/src/engines/client.ts');
    key(q('.ml-fig__detail'), 'Escape');
    expect(host.querySelector('.ml-fig__detail')).toBeNull();
  });

  it('V1 to V3 use the wide layout from the figure breakpoint (640 px) and the compact one below it, with the short box labels only in the compact one', async () => {
    let width = 700;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width, height: 100, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 100, toJSON: () => ({}) }));
    try {
      for (const kind of ['offline', 'online', 'pipeline'] as const) {
        width = 700;
        await act(async () => root.unmount());
        root = createRoot(host);
        await render(<ArchFigure catalog={arch} kind={kind} number={[1, 2]} />);
        expect(q('.ml-fig-boxwrap').getAttribute('data-layout'), kind).toBe('wide');
        if (kind === 'offline') expect(q('[data-box="page"]').textContent).toBe('Browser page (React)');
        width = 600;
        await act(async () => root.unmount());
        root = createRoot(host);
        await render(<ArchFigure catalog={arch} kind={kind} number={[1, 2]} />);
        expect(q('.ml-fig-boxwrap').getAttribute('data-layout'), kind).toBe('compact');
        if (kind === 'offline') expect(q('[data-box="page"]').textContent).toBe('Browser page');
      }
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('V1: the detail panel of a box opens directly under the diagram, before the legend and the list of edges', async () => {
    await render(<ArchFigure catalog={arch} kind="offline" number={[1, 2]} />);
    click(q('[data-box="workerClient"]'));
    const wrap = q('.ml-fig-boxwrap');
    const detail = q('.ml-fig__detail');
    expect(wrap.contains(detail)).toBe(true);
    expect(wrap.firstElementChild?.nextElementSibling?.contains(detail)).toBe(true);
    // the legend follows the diagram wrapper
    expect(wrap.parentElement?.nextElementSibling?.classList.contains('ml-fig-legend')).toBe(true);
  });

  it('V1: shows no source chip for a generated file and names the data file in a data chip', async () => {
    await render(<ArchFigure catalog={arch} kind="online" number={[1, 3]} />);
    click(q('[data-box="hillaClient"]'));
    expect(host.querySelectorAll('.ml-fig__detail-chips a')).toHaveLength(0);
    expect(q('.ml-fig-chip--data').textContent).toContain('arch-online.json');
  });

  it('V2: the slider changes the permits: 8 requests at 4 permits run 4 and make 4 wait', async () => {
    await render(<ArchFigure catalog={arch} kind="online" number={[1, 3]} />);
    const slider = q<HTMLInputElement>('input[type="range"]');
    expect(slider.getAttribute('aria-valuetext')).toBe('1 requests, 4 permits');
    expect(host.querySelectorAll('.ml-fig-permits__slot')).toHaveLength(4);
    expect(host.querySelector('.ml-fig-permits__busy')).toBeNull();
    setRange(slider, 8);
    expect(slider.getAttribute('aria-valuetext')).toBe('8 requests, 4 permits');
    expect(host.querySelectorAll('.ml-fig-permits__slot[data-state="held"]')).toHaveLength(4);
    expect(host.querySelectorAll('.ml-fig-permits__token')).toHaveLength(4);
    expect(q('.ml-fig-permits__counts').textContent).toBe('Running: 4Waiting: 4');
    expect(q('.ml-fig-permits__busy').textContent).toContain('30 s');
    setRange(slider, 5);
    expect(host.querySelectorAll('.ml-fig-permits__token')).toHaveLength(1);
  });

  it('V3: the CPU or GPU switch swaps the trainer box and the measured time of the loop run', async () => {
    await render(<ArchFigure catalog={arch} kind="pipeline" number={[1, 4]} />);
    expect(host.querySelector('[data-box="trainerCpu"]')).not.toBeNull();
    expect(host.querySelector('[data-box="trainerGpu"]')).toBeNull();
    expect(host.querySelector('[data-box="cloud"]')).toBeNull();
    expect(q('.ml-fig-timeline__value').textContent).toBe('Training per generation: 22.9 min');
    const gpu = Array.from(host.querySelectorAll<HTMLInputElement>('.ml-fig-seg input')).find((i) => i.parentElement?.textContent === 'GPU (TornadoVM)')!;
    click(gpu);
    expect(host.querySelector('[data-box="trainerGpu"]')).not.toBeNull();
    expect(host.querySelector('[data-box="trainerCpu"]')).toBeNull();
    expect(q('.ml-fig-timeline__value').textContent).toBe('Training per generation: 41.8 s');
    key(q('.ml-fig-stepper'), 'Home');
    key(q('.ml-fig-stepper'), 'ArrowRight');
    key(q('.ml-fig-stepper'), 'ArrowRight');
    expect(Object.entries(states('data-box')).filter(([, v]) => v === 'active').map(([k]) => k).sort()).toEqual(['checkpoint', 'replayBuffer', 'sampleFiles', 'trainerGpu']);
  });

  it('V3: the run directory detail lists the eight files with their texts', async () => {
    await render(<ArchFigure catalog={arch} kind="pipeline" number={[1, 4]} />);
    click(q('[data-box="runDirectory"]'));
    const files = Array.from(host.querySelectorAll('.ml-fig-files li code')).map((c) => c.textContent);
    expect(files).toHaveLength(8);
    expect(files).toContain('gen-NNNN/decision.json');
  });

  it('shows no raw catalog key anywhere', async () => {
    for (const kind of ['offline', 'online', 'pipeline'] as const) {
      await render(<ArchFigure key={kind} catalog={arch} kind={kind} number={[1, 1]} />);
      key(q('.ml-fig-stepper'), 'End');
      expect(host.textContent).not.toMatch(/\bfig\.\w+\.|\bkit\.\w+\./);
    }
  });
});

describe('V4 (source tree)', () => {
  const rowIds = (): string[] => Array.from(host.querySelectorAll<HTMLElement>('[data-entry]')).map((r) => r.dataset.entry!);
  const row = (id: string): HTMLElement => q(`[data-entry="${id}"]`);
  const detail = (): HTMLElement | null => host.querySelector<HTMLElement>('.ml-fig__detail');
  const selectedIds = (): string[] => Array.from(host.querySelectorAll<HTMLElement>('[aria-selected="true"]')).map((r) => r.dataset.entry!);
  const filterTo = (label: string): void =>
    click(Array.from(host.querySelectorAll<HTMLInputElement>('.ml-fig-seg input')).find((i) => i.parentElement?.textContent === label)!);

  it('starts collapsed with one tab stop; the arrow keys move, Right expands, Left collapses', async () => {
    await render(<TreeFigure catalog={arch} number={[1, 1]} />);
    expect(q('[role="tree"]').getAttribute('aria-label')).toBe('Source tree');
    expect(host.querySelectorAll('[data-entry][tabindex="0"]')).toHaveLength(1);
    expect(rowIds()).not.toContain('tables');
    const settings = row('settings');
    focus(settings);
    key(settings, 'ArrowDown');
    expect(document.activeElement?.getAttribute('data-entry')).toBe('engine');
    key(document.activeElement!, 'End');
    expect(document.activeElement?.getAttribute('data-entry')).toBe('tornadoSdk');
    key(document.activeElement!, 'Home');
    const tablebase = row('tablebase');
    focus(tablebase);
    expect(tablebase.getAttribute('aria-expanded')).toBe('false');
    key(tablebase, 'ArrowRight');
    expect(rowIds()).toContain('tables');
    expect(row('tablebase').getAttribute('aria-expanded')).toBe('true');
    expect(selectedIds()).toEqual([]); // opening a folder with the keyboard does not select it
    focus(row('tablebase'));
    key(row('tablebase'), 'ArrowRight'); // open: moves to the first child
    expect(document.activeElement?.getAttribute('data-entry')).toBe('tables');
    expect(document.activeElement?.getAttribute('aria-level')).toBe('2');
    key(document.activeElement!, 'ArrowRight'); // a row without children: nothing happens
    expect(document.activeElement?.getAttribute('data-entry')).toBe('tables');
    key(document.activeElement!, 'ArrowLeft'); // a child: moves to its parent
    expect(document.activeElement?.getAttribute('data-entry')).toBe('tablebase');
    key(document.activeElement!, 'ArrowLeft'); // an open parent: collapses
    expect(rowIds()).not.toContain('tables');
  });

  it('keeps one tab stop that follows the focus', async () => {
    await render(<TreeFigure catalog={arch} number={[1, 1]} />);
    focus(row('settings'));
    key(row('settings'), 'ArrowDown');
    expect(Array.from(host.querySelectorAll('[data-entry][tabindex="0"]')).map((r) => r.getAttribute('data-entry'))).toEqual(['engine']);
  });

  it('Enter and Space select the focused row and change nothing else; a folder keeps its state', async () => {
    await render(<TreeFigure catalog={arch} number={[1, 1]} />);
    const tablebase = row('tablebase');
    focus(tablebase);
    key(tablebase, 'Enter');
    expect(selectedIds()).toEqual(['tablebase']);
    expect(row('tablebase').getAttribute('aria-expanded')).toBe('false'); // Enter does not open a folder
    key(row('tablebase'), ' ');
    expect(selectedIds()).toEqual(['tablebase']); // and a second press does not deselect
    key(row('tablebase'), 'ArrowRight');
    key(row('tablebase'), 'Enter');
    expect(row('tablebase').getAttribute('aria-expanded')).toBe('true'); // Enter does not close one either
  });

  it('selects a module and shows what it depends on and what uses it in the panel and the graph; Escape clears it and keeps the focus', async () => {
    await render(<TreeFigure catalog={arch} number={[1, 1]} />);
    const search = row('search');
    focus(search);
    key(search, 'Enter');
    expect(row('search').getAttribute('aria-selected')).toBe('true');
    expect(detail()!.textContent).toContain('engine, tablebase, nn');
    expect(detail()!.textContent).toContain('selfplay');
    const active = Array.from(host.querySelectorAll('[data-module][data-state="active"]')).map((g) => g.getAttribute('data-module'));
    expect(active.sort()).toEqual(['app', 'engine', 'nn', 'search', 'selfplay', 'tablebase', 'teavm-net', 'teavm-web']);
    key(row('search'), 'Escape');
    expect(detail()).toBeNull();
    expect(host.querySelector('[data-module][data-state="active"]')).toBeNull();
    expect(document.activeElement?.getAttribute('data-entry')).toBe('search');
  });

  it('Escape with nothing selected is left to the page (not handled, not prevented)', async () => {
    await render(<TreeFigure catalog={arch} number={[1, 1]} />);
    focus(row('settings'));
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => {
      row('settings').dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
  });

  it('a click on a row that is neither folder nor module (web/src/app/) selects it, shows its details and offers the GitHub link', async () => {
    await render(<TreeFigure catalog={arch} number={[1, 1]} />);
    click(row('webApp'));
    expect(selectedIds()).toEqual(['webApp']);
    expect(row('webApp').hasAttribute('aria-expanded')).toBe(false);
    expect(detail()!.querySelector('h4')!.textContent).toBe('web/src/app/');
    const link = detail()!.querySelector<HTMLAnchorElement>('a.ml-fig-tree__gh')!;
    expect(link.getAttribute('href')).toMatch(/\/tree\/main\/web\/src\/app$/);
    expect(link.getAttribute('aria-label')).toBe('Open web/src/app/ on GitHub');
    expect(host.querySelector('[data-module][data-state="active"]')).toBeNull(); // no module, no graph state
    click(row('webApp'));
    expect(selectedIds()).toEqual(['webApp']); // a second click does not toggle
  });

  it('every one of the 34 rows does the same on a click: it selects and shows its path (no plain row without an action)', async () => {
    await render(<TreeFigure catalog={arch} number={[1, 1]} />);
    for (const id of ['tablebase', 'app', 'cpp', 'webEngines', 'scripts']) click(row(id));
    expect(rowIds()).toHaveLength(34);
    const paths = (treeData as unknown as { entries: { id: string; path: string }[] }).entries;
    for (const { id, path } of paths) {
      click(row(id));
      expect(selectedIds(), id).toEqual([id]);
      expect(detail()!.querySelector('h4')!.textContent, id).toBe(path);
    }
  });

  it('a click on a closed folder row selects and opens it; a click on an open one selects it and leaves it open; the chevron only opens and closes', async () => {
    await render(<TreeFigure catalog={arch} number={[1, 1]} />);
    click(row('tablebase'));
    expect(row('tablebase').getAttribute('aria-expanded')).toBe('true');
    expect(selectedIds()).toEqual(['tablebase']);
    click(row('engine'));
    click(row('tablebase'));
    expect(row('tablebase').getAttribute('aria-expanded')).toBe('true');
    expect(selectedIds()).toEqual(['tablebase']);
    click(q('[data-entry="engine"]'));
    click(q('[data-entry="tablebase"] [data-toggle]')); // chevron: closes, selection stays on engine
    expect(row('tablebase').getAttribute('aria-expanded')).toBe('false');
    expect(selectedIds()).toEqual(['engine']);
    click(q('[data-entry="tablebase"] [data-toggle]')); // chevron: opens, still no selection change
    expect(row('tablebase').getAttribute('aria-expanded')).toBe('true');
    expect(selectedIds()).toEqual(['engine']);
  });

  it('the close button clears the selection and returns the focus to the row; a hidden selected row hands it to its folder', async () => {
    await render(<TreeFigure catalog={arch} number={[1, 1]} />);
    click(row('tablebase'));
    click(row('tables'));
    click(q('[data-entry="tablebase"] [data-toggle]')); // closes the folder with the selected child inside
    expect(selectedIds()).toEqual([]); // the child row is not on screen
    expect(detail()!.querySelector('h4')!.textContent).toBe('tablebase/tables/'); // but the panel still shows it
    click(detail()!.querySelector<HTMLElement>('.ml-fig__detail-close')!);
    expect(detail()).toBeNull();
    expect(document.activeElement?.getAttribute('data-entry')).toBe('tablebase');
  });

  it('marks every row with its kind, Git state and filter state in the DOM and in its accessible name', async () => {
    await render(<TreeFigure catalog={arch} number={[1, 1]} />);
    expect(row('engine').getAttribute('data-kind')).toBe('module');
    expect(row('engine').textContent).toContain('Gradle module'); // the hidden kind text before the path
    expect(row('webApp').getAttribute('data-kind')).toBe('dir');
    expect(row('settings').getAttribute('data-kind')).toBe('file');
    click(row('app'));
    expect(row('appJava').getAttribute('data-kind')).toBe('dir'); // same module as its parent, no tag of its own
    expect(row('appJava').querySelector('.ml-fig-tree__tag--module')).toBeNull();
    expect(row('app').querySelector('.ml-fig-tree__tag--module')).not.toBeNull();
    expect(row('data').getAttribute('data-git')).toBe('ignored');
    expect(row('data').textContent).toContain('not in Git');
    expect(row('data').querySelector('.ml-fig-tree__tag--ignored')).not.toBeNull();
    click(row('tablebase'));
    expect(row('tables').getAttribute('data-git')).toBe('lfs');
    expect(row('tables').textContent).toContain('Git LFS');
    expect(host.querySelectorAll('[role="treeitem"][aria-selected]').length).toBe(rowIds().length); // aria-selected on every row
  });

  it('an entry that is not in Git gets a sentence instead of a link', async () => {
    await render(<TreeFigure catalog={arch} number={[1, 1]} />);
    click(row('data'));
    expect(detail()!.querySelector('a')).toBeNull();
    expect(detail()!.querySelector('.ml-fig-tree__local')!.textContent).toContain('only on a developer');
    expect(detail()!.textContent).toContain('not in Git');
  });

  it('filters by where the code runs: a row outside the filter is one muted line, the count line says how many match, nothing is struck through', async () => {
    await render(<TreeFigure catalog={arch} number={[1, 1]} />);
    expect(q('.ml-fig-tree__count').textContent).toBe('34 entries');
    filterTo('Training');
    expect(row('selfplay').getAttribute('data-match')).toBe('true');
    expect(row('webApp').getAttribute('data-match')).toBe('false');
    expect(row('webApp').textContent).toContain('Not part of the filter Training.'); // hidden text for a screen reader
    expect(row('selfplay').textContent).not.toContain('Not part of the filter');
    expect(q('.ml-fig-tree__count').getAttribute('role')).toBe('status');
    expect(q('.ml-fig-tree__count').textContent).toMatch(/^\d+ \/ 34 are used in training$/);
    const training = (treeData as unknown as { entries: { runsIn: string[] }[] }).entries.filter((e) => e.runsIn.includes('training')).length;
    expect(q('.ml-fig-tree__count b').textContent).toBe(`${training} / 34`);
    expect(host.querySelector('[style*="line-through"], .ml-fig-tree__row del, .ml-fig-tree__row s')).toBeNull();
    filterTo('Everything');
    expect(row('webApp').getAttribute('data-match')).toBe('true');
    expect(row('webApp').textContent).not.toContain('Not part of the filter');
  });
});

describe('V5 (alpha-beta, one step per root move)', () => {
  const readout = (name: 'alpha' | 'move' | 'beta'): string => q(`[data-readout="${name}"]`).textContent ?? '';
  const counter = (): string => q('[data-counter]').textContent ?? '';
  const pos = (): string => (q('.ml-fig-stepper__pos').textContent ?? '').replace(/^Step\s*/, '');
  const scrub = (): HTMLInputElement => q<HTMLInputElement>('input.ml-fig-ab2__scrub');
  const verdict = (): string => Array.from(host.querySelectorAll('.ml-fig-ab2__tag:not([data-off])')).map((e) => e.textContent).join('|');
  const radio = (label: string): HTMLInputElement => Array.from(host.querySelectorAll<HTMLInputElement>('.ml-fig-seg input')).find((i) => i.parentElement?.textContent?.startsWith(label))!;
  const overview = (selector: string): number => host.querySelectorAll(`[data-p="over"] ${selector}`).length;

  it('opens on the mid-game example at step 0: 0 of 3,180, alpha minus infinity, beta plus infinity', async () => {
    await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
    expect(radio('Mid-game, ply 24').checked).toBe(true);
    expect(pos()).toBe('0 / 67');
    expect(counter()).toBe('0 of 3,180');
    expect([readout('alpha'), readout('move'), readout('beta')]).toEqual(['−∞', '–', '+∞']);
    expect(status()).toContain('Step 0 of 67');
    expect(host.querySelectorAll('[data-chain]')).toHaveLength(0);
    expect(overview('.ml-ab2-todo')).toBe(67); // nothing reached yet: a tick per root move
  });

  it('the numbers agree at every step: stepper position, close-view rank, status line and scrubber never name another count of root moves', async () => {
    for (const example of ['Mid-game', 'Start position']) {
      await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
      click(radio(example));
      const moves = Number(/\/ (\d+)$/.exec(q('[data-focus="rank"]').textContent!)![1]); // the root moves: 67 and 14
      expect(moves).toBe(example === 'Mid-game' ? 67 : 14);
      for (let step = 0; step <= moves + 1; step++) {
        setRange(scrub(), step);
        const position = q('.ml-fig-stepper__pos').textContent!.replace(/^Step\s*/, '');
        const rank = q('[data-focus="rank"]').textContent!;
        const live = q('.ml-fig__status-line:not(.ml-fig__status-line--ghost) .ml-fig__step').textContent!; // the visible step label, not the hidden ghosts
        const where = `${example}, step ${step}`;
        if (step <= moves) {
          expect([where, position, live]).toEqual([where, `${step} / ${moves}`, `Step ${step} of ${moves}:`]);
          if (step > 0) expect([where, rank]).toEqual([where, position]);
        } else {
          expect([where, position]).toEqual([where, 'Result']);
          expect([where, live]).toEqual([where, 'Result:']);
          expect([where, scrub().getAttribute('aria-valuetext')]).toEqual([where, expect.stringMatching(/^Result: /)]);
        }
        expect(`${where} ${position}`).not.toMatch(new RegExp(`/ ${moves + 1}$`));
        expect(`${where} ${live}`).not.toContain(`of ${moves + 1}`);
      }
      act(() => root.unmount());
      root = createRoot(host);
    }
  });

  it('the first three steps show the three events: full search, cut-off, new best (spec, section 3)', async () => {
    await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
    forward();
    expect([readout('alpha'), readout('move'), verdict(), counter()]).toEqual(['−20', '= −20', 'First move', '56 of 3,180']);
    expect(status()).toContain('H5»N3');
    forward();
    expect([readout('alpha'), readout('move'), verdict(), counter()]).toEqual(['−20', '≤ −40', 'Cut off', '58 of 3,180']);
    expect(q('[data-tally="searched"]').textContent).toBe('1');
    expect(q('[data-tally="skipped"]').textContent).toBe('59');
    // the gauge: the one searched reply is the deciding tick, there is no other tick; the first move had 55 replies, 54 of them other ticks
    expect(host.querySelectorAll('[data-p="gauge"] .ml-ab2-tick')).toHaveLength(1);
    expect(host.querySelectorAll('[data-p="gauge"] .ml-ab2-tick.is-min')).toHaveLength(1);
    setRange(scrub(), 1);
    expect(host.querySelectorAll('[data-p="gauge"] .ml-ab2-tick')).toHaveLength(55);
    setRange(scrub(), 2);
    forward();
    expect([readout('alpha'), readout('move'), verdict()]).toEqual(['−10', '= −10', 'New best']);
    expect(q('[data-focus="rank"]').textContent).toBe('3 / 67');
    expect(q('[data-focus="move"]').textContent).toBe('H5»L6');
  });

  it('counts replies with the right plural form: one reply searched, 59 replies skipped (the tally and the narration of a cut-off)', async () => {
    await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
    setRange(scrub(), 2);
    // the visible text: each label holds both forms, the inactive one hidden (data-off), so that its width does not change
    const tally = (): string => {
      const copy = q('.ml-fig-ab2__tally').cloneNode(true) as HTMLElement;
      copy.querySelectorAll('[data-off]').forEach((e) => e.remove());
      return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
    };
    expect(tally()).toBe('1 reply searched59 replies skipped');
    expect(status()).toContain('skips 59 of its 60 replies');
    setRange(scrub(), 3);
    expect(tally()).toBe('44 replies searched0 replies skipped');
    // the legend names the two parts of a column as replies, apart from the cap of a bound
    expect(q('.ml-fig-ab2__over').textContent).toContain('Replies skipped');
  });

  it('the narration area holds every narration of the example, so its height does not change from step to step', async () => {
    await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
    const ghosts = (): string[] => Array.from(host.querySelectorAll('.ml-fig__status-line--ghost')).map((g) => g.textContent ?? '');
    expect(ghosts()).toHaveLength(69); // steps 0 to 68
    expect(ghosts().some((g) => g.includes('231 of the 3,180'))).toBe(true);
    click(radio('Start position'));
    expect(ghosts()).toHaveLength(16); // steps 0 to 15
  });

  it('after the last step: 231 of 3,180, the overview holds 2 discs and 65 caps, 65 hollow columns, and the result narration', async () => {
    await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
    key(q('.ml-fig-stepper'), 'End');
    expect(pos()).toBe('Result');
    expect(counter()).toBe('231 of 3,180');
    expect(verdict()).toBe('Result');
    expect(overview('.ml-ab2-exact')).toBe(2);
    expect(overview('.ml-ab2-bound')).toBe(65);
    expect(overview('.ml-ab2-skip')).toBe(65);
    expect(overview('.ml-ab2-done')).toBe(67);
    expect(overview('.ml-ab2-todo')).toBe(0);
    expect(overview('.ml-ab2-alpha-ahead')).toBe(0);
    expect(status()).toContain('231 of the 3,180');
  });

  it('Home goes to step 1, End to the result; the scrubber and the stepper stay in step', async () => {
    await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
    key(q('.ml-fig-stepper'), 'Home');
    expect(pos()).toBe('1 / 67');
    expect(scrub().value).toBe('1');
    setRange(scrub(), 3);
    expect(pos()).toBe('3 / 67');
    expect(scrub().getAttribute('aria-valuetext')).toBe('Step 3 of 67: H5»L6, New best');
    expect(scrub().max).toBe('68');
    expect(overview('.ml-ab2-cur')).toBe(1);
  });

  it('Page Down and Page Up on the stepper go to the next and the previous notable step', async () => {
    await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
    const stepper = q('.ml-fig-stepper button');
    const seen: string[] = [];
    for (let i = 0; i < 6; i++) {
      key(stepper, 'PageDown');
      seen.push(pos().replace(/\s/g, ''));
    }
    expect(seen).toEqual(['1/67', '2/67', '3/67', '4/67', '67/67', 'Result']);
    key(stepper, 'PageUp');
    expect(pos()).toBe('67 / 67');
    // Page Down outside the stepper does nothing
    key(q('input.ml-fig-ab2__scrub'), 'PageDown');
    expect(pos()).toBe('67 / 67');
  });

  it('switching to the start position goes to step 0 and shows 14 root moves, 41 of 210 at the end', async () => {
    await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
    setRange(scrub(), 10);
    click(radio('Start position'));
    expect(pos()).toBe('0 / 14');
    expect(counter()).toBe('0 of 210');
    expect(overview('.ml-ab2-todo')).toBe(14);
    expect(scrub().max).toBe('15');
    key(q('.ml-fig-stepper'), 'End');
    expect(counter()).toBe('41 of 210');
    expect(overview('.ml-ab2-exact')).toBe(1);
    expect(overview('.ml-ab2-bound')).toBe(13);
    expect(q('[data-tally="skipped"]').textContent).toBe('–'); // the result step has no root move in the close view
    expect(host.textContent).toContain('ab-tree-start.json');
  });

  it('the figure keeps the same parts at every step of both examples (no part appears or disappears)', async () => {
    await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
    const shape = (): string =>
      [host.querySelectorAll('.ml-fig-ab2__tag').length, host.querySelectorAll('.ml-fig-ab2__strip i').length, host.querySelectorAll('.ml-fig-ab2__read dd').length, host.querySelectorAll('[data-p="over"] svg').length, host.querySelectorAll('[data-p="gauge"] svg').length].join(',');
    for (const example of ['Mid-game', 'Start position']) {
      click(radio(example));
      const seen = new Set<string>();
      for (let s = 0; s <= Number(scrub().max); s++) {
        setRange(scrub(), s);
        seen.add(shape());
        // exactly one verdict tag is visible from step 1 on
        expect(host.querySelectorAll('.ml-fig-ab2__tag:not([data-off])').length).toBe(s === 0 ? 0 : 1);
      }
      expect([...seen]).toHaveLength(1);
    }
  });

  it('draws the root move and the deciding reply on the board as chains; a dashed ring marks the origin', async () => {
    await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
    forward();
    expect(host.querySelectorAll('[data-chain="move"]')).toHaveLength(1);
    expect(host.querySelectorAll('[data-chain="reply"]')).toHaveLength(1);
    expect(host.querySelectorAll('.ml-fig-board__from')).toHaveLength(1);
    // step 1 is a triple jump (spec: "H5»N3"): its chain has the landing cells of the hops
    const points = (q('[data-chain="move"] path').getAttribute('d') ?? '').split(/[ML]/).filter(Boolean);
    expect(points.length).toBeGreaterThan(2);
    key(q('.ml-fig-stepper'), 'End');
    expect(host.querySelectorAll('[data-chain]')).toHaveLength(2); // the best move and its best reply
  });

  it('a link from the text sections selects the start position and goes to step 0', async () => {
    const { AbStartLink } = await import('./AbStartLink');
    await render(
      <>
        <AbStartLink catalog={classic} />
        <AlphaBetaFigure catalog={classic} number={[2, 1]} />
      </>,
    );
    forward();
    click(q('a[href]'));
    expect(radio('Start position').checked).toBe(true);
    expect(pos()).toBe('0 / 14');
    expect(q('[data-ab-link] a').textContent).toBe('Open the alpha-beta figure with the start position: 14 root moves, 14 replies each');
  });

  describe('playback', () => {
    afterEach(() => vi.useRealTimers());

    it('stays 1.2 s on a notable step and 0.25 s on another one, and the narration is not live while it runs', async () => {
      vi.useFakeTimers();
      await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
      setRange(scrub(), 10); // an ordinary step: a cut-off like the one before
      click(byLabel('Play'));
      expect(q('[role="status"]').getAttribute('aria-live')).toBe('off');
      await act(async () => vi.advanceTimersByTime(249));
      expect(pos()).toBe('10 / 67');
      await act(async () => vi.advanceTimersByTime(1));
      expect(pos()).toBe('11 / 67');
      await act(async () => vi.advanceTimersByTime(250));
      await act(async () => vi.advanceTimersByTime(250));
      expect(pos()).toBe('13 / 67');
      // pause: the narration of the current step is announced once, by the hidden region
      expect(q('[data-ab-announce]').textContent).toBe('');
      click(byLabel('Pause'));
      expect(q('[role="status"]').getAttribute('aria-live')).toBe('polite');
      expect(q('[data-ab-announce]').textContent).toContain('The search skips 45 of its 46 replies');
    });

    it('a notable step lasts 1.2 s; the playback ends at the result and the announcement follows', async () => {
      vi.useFakeTimers();
      await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
      setRange(scrub(), 66);
      click(byLabel('Play'));
      await act(async () => vi.advanceTimersByTime(250));
      expect(pos()).toBe('67 / 67'); // step 66 is an ordinary step
      await act(async () => vi.advanceTimersByTime(1199));
      expect(pos()).toBe('67 / 67'); // step 67 is the last root move: notable
      await act(async () => vi.advanceTimersByTime(1));
      expect(pos()).toBe('Result');
      expect(q('[role="status"]').getAttribute('aria-live')).toBe('polite');
      expect(q('[data-ab-announce]').textContent).toContain('231 of the 3,180');
    });

    it('a jump by hand to the last step during the playback is announced by the narration only, not a second time by the hidden region', async () => {
      vi.useFakeTimers();
      await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
      click(byLabel('Play'));
      await act(async () => vi.advanceTimersByTime(1300));
      setRange(scrub(), 68);
      expect(pos()).toBe('Result');
      expect(q('[role="status"]').getAttribute('aria-live')).toBe('polite');
      expect(q('[role="status"]').textContent).toContain('231 of the 3,180');
      expect(q('[data-ab-announce]').textContent).toBe('');
    });

    it('the status area holds every narration of the example as hidden ghosts, so that its height does not depend on the step', async () => {
      await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
      const ghosts = [...host.querySelectorAll('.ml-fig__status-line--ghost')].map((g) => g.textContent ?? '');
      expect(ghosts.length).toBeGreaterThanOrEqual(5); // idle, first, best, cut, result at the least
      expect(ghosts.some((g) => g.includes('231 of the 3,180'))).toBe(true); // the result
      expect(ghosts.some((g) => g.includes('The search skips'))).toBe(true); // a cut-off
    });

    it('stepping by hand or switching the example stops it', async () => {
      vi.useFakeTimers();
      await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
      click(byLabel('Play'));
      click(radio('Start position'));
      await act(async () => vi.advanceTimersByTime(5000));
      expect(pos()).toBe('0 / 14');
      click(byLabel('Play'));
      setRange(scrub(), 5);
      await act(async () => vi.advanceTimersByTime(5000));
      expect(pos()).toBe('5 / 14');
    });
  });

  it('under reduced motion the play button is not rendered; the stepper, the scrubber and the keys reach every step', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener: () => undefined, removeEventListener: () => undefined }));
    try {
      await render(<AlphaBetaFigure catalog={classic} number={[2, 1]} />);
      expect(host.querySelector('[aria-label="Play"]')).toBeNull();
      forward();
      expect(pos()).toBe('1 / 67');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('V6 (evaluation)', () => {
  const readout = (label: string): string => Array.from(host.querySelectorAll('.ml-fig-readout__cell')).find((c) => c.querySelector('dt')!.textContent === label)!.querySelector('dd')!.textContent!;
  const box = (name: string): HTMLInputElement => q<HTMLInputElement>(`tr:has(.ml-fig-feat__pick[aria-label="Show ${name} on the board"]) input[type="checkbox"]`);

  it('shows the score +179 and the win probability 86 % with all 13 features at the learned weights', async () => {
    await render(<EvalFigure catalog={classic} number={[2, 3]} />);
    expect(host.querySelectorAll('tbody tr')).toHaveLength(13);
    expect(readout('Score')).toBe('+179');
    expect(readout('Win probability')).toBe('86 %');
  });

  it('recomputes when a feature is switched off: without Race × phase the score is +506', async () => {
    await render(<EvalFigure catalog={classic} number={[2, 3]} />);
    click(box('Race × phase'));
    expect(readout('Score')).toBe('+506');
    click(box('Race × phase'));
    expect(readout('Score')).toBe('+179');
  });

  it('selects a feature, explains it, marks it on the board and lets a weight change as a thought experiment', async () => {
    await render(<EvalFigure catalog={classic} number={[2, 3]} />);
    expect(q('.ml-fig-eval__explain').textContent).toContain('Select a feature');
    click(q('.ml-fig-feat__pick[aria-label="Show In the goal on the board"]'));
    expect(q('.ml-fig-eval__explain').textContent).toBe('Pieces that already stand in the goal corner.');
    expect(host.querySelectorAll('.ml-fig-board__nb')).toHaveLength(1);
    const slider = q<HTMLInputElement>('.ml-fig-eval__weight input[type="range"]');
    expect(slider.getAttribute('aria-valuetext')).toBe('0.29, learned 0.29');
    expect(host.querySelector('.ml-fig-tag')).toBeNull();
    setRange(slider, 0);
    // the weight of "in the goal" is 0.285 and its value 1: the score drops by 28.5 to 150 (178.645 - 28.531 = 150.114)
    expect(readout('Score')).toBe('+150');
    expect(q('.ml-fig-feat__pick[aria-label="Show In the goal on the board"]').textContent).toContain('changed');
    click(q('.ml-fig-eval__weight .ml-btn'));
    expect(readout('Score')).toBe('+179');
    expect(host.querySelector('.ml-fig-tag')).toBeNull();
  });

  it('draws the pairs of touching pieces as lines and the jumps as arrows', async () => {
    await render(<EvalFigure catalog={classic} number={[2, 3]} />);
    click(q('.ml-fig-feat__pick[aria-label="Show Touching pairs on the board"]'));
    expect(host.querySelectorAll('.ml-fig-board__pair')).toHaveLength(7);
    click(q('.ml-fig-feat__pick[aria-label="Show Forward jumps on the board"]'));
    expect(host.querySelectorAll('.ml-fig-board__pair')).toHaveLength(0);
    expect(host.querySelectorAll('.ml-fig-board__arrow')).toHaveLength(4);
  });
});

describe('V7 (budget)', () => {
  it('starts at the default level 3 and reads depth and move of both series for each of the five levels', async () => {
    await render(<BudgetFigure catalog={classic} number={[2, 2]} />);
    const slider = q<HTMLInputElement>('input[type="range"]');
    expect(slider.getAttribute('aria-valuetext')).toBe('20,000 nodes, depth 6');
    expect(q('.ml-fig-budget__readout').textContent).toContain('20,000 nodes: depth 6, move (4,-5)->(3,-5)');
    expect(q('.ml-fig-budget__readout').textContent).toContain('Without enhancements: depth 3, move (1,-4)->(1,-2)');
    setRange(slider, 5);
    expect(slider.getAttribute('aria-valuetext')).toBe('500,000 nodes, depth 10');
    expect(q('.ml-fig-budget__readout').textContent).toContain('500,000 nodes: depth 10, move (4,-7)->(4,-6)');
    setRange(slider, 1);
    expect(q('.ml-fig-budget__readout').textContent).toContain('1,000 nodes: depth 3');
    expect(q('.ml-fig-budget__readout').textContent).toContain('Without enhancements: depth 2');
  });

  it('draws five points per series on a log axis and names the plot', async () => {
    await render(<BudgetFigure catalog={classic} number={[2, 2]} />);
    expect(host.querySelectorAll('svg.ml-fig-plot .ml-fig-plot__pt--1')).toHaveLength(5);
    expect(host.querySelectorAll('svg.ml-fig-plot .ml-fig-plot__pt--2')).toHaveLength(5);
    expect(q('svg.ml-fig-plot title').textContent).toBe('Node budget and search depth');
    expect(q('svg.ml-fig-plot desc').textContent).toContain('1,000 to 500,000');
  });
});
