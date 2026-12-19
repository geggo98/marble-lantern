// @vitest-environment jsdom
// The strength part of the engine sheet: the Adaptive | Manual switch, the slider that shows the adaptive position, dragging to manual,
// the style choice, the guest switch, the notices, and the net engine that disables all of it. Expected values come from the plan:
// "Adaptive · currently level 2.4 (between Casual and Standard)", Elo with ± only from 10 counted games, clamp notices.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NetSelectionStore } from '../app/net-selection';
import type { EngineChoice } from '../engines/registry';
import type { StrengthView } from '../strength/manager';
import type { StrengthChoice } from '../strength/choice';
import { profileForRating } from '../adaptive/profile-for-rating';
import { EngineSheet, presetByKey } from './EngineSheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const choice = (id: string, extra: { runtime?: string; analyses?: boolean } = {}): EngineChoice =>
  ({
    available: true,
    definition: { id },
    info: { id, labelKey: 'engine.cppWasm', runtime: 'wasm', language: 'C++', version: 'v', binaryBytes: 480_000, binaryGzipBytes: 474_000, ...extra },
  }) as unknown as EngineChoice;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

const view = (over: Partial<StrengthView> & { position?: number } = {}): StrengthView => {
  const next = profileForRating('2p-adj-r4', 838, 'considerate');
  const { position, ...rest } = over;
  return {
    settings: { mode: 'adaptive', style: 'considerate', guest: false },
    type: '2p-adj-r4', calibrated: true, rough: false, rating: 838, games: 3, clamped: null,
    next: { ...next, levelPosition: position ?? next.levelPosition }, spread: null, recent: null, playing: null, report: null, ...rest,
  };
};

interface Opts { view?: StrengthView; engine?: string; level?: number }
function open(o: Opts = {}) {
  const onApply = vi.fn();
  const strengthApply = vi.fn<(engine: string, c: StrengthChoice) => void>();
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <EngineSheet
        choices={[choice('cpp-wasm'), choice('net-wasm'), choice('server:browser', { runtime: 'server', analyses: false })]}
        currentId={(o.engine ?? 'cpp-wasm') as 'cpp-wasm'}
        level={o.level ?? 2}
        netStore={new NetSelectionStore({ initial: { engine: 'cpp-wasm', sims: 200 }, storage: null, wasm: true, probe: () => Promise.resolve({ available: true }) })}
        onApply={onApply}
        onClose={() => undefined}
        strength={{ view: o.view ?? view(), onApply: strengthApply }}
      />,
    );
  });
  return { onApply, strengthApply };
}
const q = <T extends Element = HTMLElement>(s: string): T => document.querySelector<T>(s)!;
const slider = (): HTMLInputElement => q<HTMLInputElement>('[data-strength-slider]');
const apply = (): void => act(() => void q<HTMLButtonElement>('.ml-sheet__actions .ml-btn--primary').click());
const pressed = (attr: string, value: string): boolean => q(`[${attr}="${value}"]`).getAttribute('aria-pressed') === 'true';
const drag = (value: string): void => {
  const input = slider();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('adaptive mode in the sheet', () => {
  it('shows Adaptive and Considerate selected, and the thumb at the position of the rating', () => {
    open({ view: view({ position: 1.4 }) });
    expect(pressed('data-strength-mode-option', 'adaptive')).toBe(true);
    expect(pressed('data-strength-style-option', 'considerate')).toBe(true);
    expect(Number(slider().value)).toBeCloseTo(1.4, 6);
    expect(q('[data-testid="strength-readout"]').textContent).toBe('Adaptive · currently level 2.4 (between Casual and Standard)');
  });

  it('names the preset when the position is on one, and "below" under level 1', () => {
    open({ view: view({ position: 2 }) });
    expect(q('[data-testid="strength-readout"]').textContent).toBe('Adaptive · currently level 3 (Standard)');
    act(() => root!.unmount());
    open({ view: view({ position: -1.5 }) });
    expect(q('[data-testid="strength-readout"]').textContent).toContain('below level 1');
    expect(Number(slider().value)).toBeCloseTo(-1.5, 6);
  });

  it('the track reaches left of level 1 and the presets keep their five detents and names', () => {
    open();
    expect(Number(slider().min)).toBe(-3);
    expect(Number(slider().max)).toBe(4);
    const ticks = [...document.querySelectorAll('.ml-strength__ticks span')].map((s) => s.textContent);
    expect(ticks).toEqual(['50', '1k', '5k', '20k', '100k', '500k']);
  });

  it('shows the engine-scale rating without ± before 10 counted games and with ± from 10', () => {
    open({ view: view({ games: 9, spread: null }) });
    expect(q('[data-testid="strength-elo"]').textContent).toBe('Your strength in Elo, measured against the engine levels: 838');
    act(() => root!.unmount());
    open({ view: view({ games: 10, spread: 60 }) });
    expect(q('[data-testid="strength-elo"]').textContent).toBe('Your strength in Elo, measured against the engine levels: 838 ± 60');
  });

  it('says so at the ends of the table and for an uncalibrated variant', () => {
    open({ view: view({ clamped: 'weakest', calibrated: false }) });
    expect(q('[data-strength-clamp="weakest"]').textContent).toBe('The engine cannot play any weaker. You may win less than 50 % of your games.');
    expect(q('[data-strength-uncalibrated]')).not.toBeNull();
    act(() => root!.unmount());
    open({ view: view({ clamped: 'strongest' }) });
    expect(q('[data-strength-clamp="strongest"]').textContent).toBe('The engine cannot play any stronger. You may win more than 50 % of your games.');
    expect(document.querySelector('[data-strength-uncalibrated]')).toBeNull();
  });

  it('says "rough" only when the view is rough, and in the words of the key strength_rough', () => {
    open({ view: view({ rough: true }) });
    expect(q('[data-strength-rough]').textContent).toBe('The engine\'s strength in the next game is only roughly known: estimated, or measured with a wide margin. The engine still adapts to you game by game.');
    expect(document.querySelector('[data-strength-uncalibrated]')).toBeNull(); // calibrated and rough are separate notices
    act(() => root!.unmount());
    open({ view: view({ rough: false }) });
    expect(document.querySelector('[data-strength-rough]')).toBeNull();
  });

  it('Apply in adaptive mode hands over the mode and the style, no level', () => {
    const { strengthApply, onApply } = open();
    apply();
    expect(strengthApply).toHaveBeenCalledWith('cpp-wasm', { mode: 'adaptive', style: 'considerate', guest: false });
    expect(onApply).not.toHaveBeenCalled();
  });
});

describe('dragging, switching and the other controls', () => {
  it('dragging the slider switches to Manual at the nearest preset', () => {
    const { strengthApply } = open({ view: view({ position: 1.4 }) });
    drag('3.2');
    expect(pressed('data-strength-mode-option', 'manual')).toBe(true);
    expect(Number(slider().value)).toBe(3);
    expect(document.querySelector('[data-testid="strength-readout"]')).toBeNull();
    expect(q('.ml-strength__level').textContent).toBe('Strong'); // level_4
    apply();
    expect(strengthApply).toHaveBeenCalledWith('cpp-wasm', { mode: 'manual', level: 3, style: 'considerate', guest: false });
  });

  it('dragging into the zone left of level 1 gives level 1 (the presets start at 0)', () => {
    const { strengthApply } = open();
    drag('-2');
    apply();
    expect(strengthApply).toHaveBeenCalledWith('cpp-wasm', { mode: 'manual', level: 0, style: 'considerate', guest: false });
  });

  it('switching to Manual carries on at the preset nearest to the adaptive position', () => {
    const { strengthApply } = open({ view: view({ position: 1.6 }) });
    act(() => q<HTMLButtonElement>('[data-strength-mode-option="manual"]').click());
    expect(Number(slider().value)).toBe(2);
    apply();
    expect(strengthApply).toHaveBeenCalledWith('cpp-wasm', { mode: 'manual', level: 2, style: 'considerate', guest: false });
  });

  it('the style buttons and the guest switch go into the choice', () => {
    const { strengthApply } = open();
    act(() => q<HTMLButtonElement>('[data-strength-style-option="cooperative"]').click());
    expect(pressed('data-strength-style-option', 'cooperative')).toBe(true);
    act(() => q<HTMLInputElement>('[data-strength-guest]').click());
    apply();
    expect(strengthApply).toHaveBeenCalledWith('cpp-wasm', { mode: 'adaptive', style: 'cooperative', guest: true });
  });

  it('the guest switch is offered in adaptive mode only', () => {
    open({ view: view({ settings: { mode: 'manual', style: 'classic', guest: false } }), level: 3 });
    expect(document.querySelector('[data-strength-guest]')).toBeNull();
    expect(Number(slider().value)).toBe(3);
  });

  it('a style above level 3 in manual mode says that the engine plays classic there', () => {
    open({ view: view({ settings: { mode: 'manual', style: 'considerate', guest: false } }), level: 3 });
    expect(document.querySelector('[data-strength-style-capped]')).not.toBeNull();
    act(() => root!.unmount());
    open({ view: view({ settings: { mode: 'manual', style: 'considerate', guest: false } }), level: 2 });
    expect(document.querySelector('[data-strength-style-capped]')).toBeNull();
  });
});

describe('net engine', () => {
  it('selecting a net engine disables the adaptive controls and shows the hint; the slider goes', () => {
    open();
    expect(slider()).not.toBeNull();
    act(() => q('[data-engine="net-wasm"]').click());
    expect(document.querySelector('[data-strength-slider]')).toBeNull();
    expect(q('[data-strength-net-hint]').textContent).toContain('classical engine');
    expect(q<HTMLButtonElement>('[data-strength-mode-option="adaptive"]').disabled).toBe(true);
    expect(q<HTMLButtonElement>('[data-strength-mode-option="manual"]').disabled).toBe(true);
    expect(document.querySelector('[data-strength-style-option]')).toBeNull();
  });
});

// Requirement (N4): an engine that cannot score moves (a server engine, `analyses: false`) offers no adaptive strength and no play style,
// and says why. Unlike a net engine it has a node budget, so it keeps the manual slider, and it has no net groups (model, simulations):
// those belong to net engines alone (the first N4 fix showed them for a server engine too).
describe('an engine that cannot analyse (server)', () => {
  it('selecting it gives the hint, locks the mode switch, keeps the manual slider and shows no style and no net groups', () => {
    open();
    act(() => q('[data-engine="server:browser"]').click());
    expect(q('[data-strength-net-hint]').textContent).toContain('classical engine');
    expect(q<HTMLButtonElement>('[data-strength-mode-option="adaptive"]').disabled).toBe(true);
    expect(q<HTMLButtonElement>('[data-strength-mode-option="manual"]').disabled).toBe(true);
    expect(slider()).not.toBeNull();
    expect(document.querySelector('[data-strength-style-option]')).toBeNull();
    expect(document.querySelector('[data-strength-adaptive]')).toBeNull();
    expect(document.querySelector('[data-net-group]')).toBeNull();
  });
  it('a net engine, in contrast, has no slider and does show the net groups', () => {
    open();
    act(() => q('[data-engine="net-wasm"]').click());
    expect(document.querySelector('[data-strength-slider]')).toBeNull();
    expect(document.querySelector('[data-net-group]')).not.toBeNull();
  });
  it('shows them again when the person picks a classical engine that analyses', () => {
    open({ engine: 'server:browser' });
    expect(document.querySelector('[data-strength-net-hint]')).not.toBeNull();
    act(() => q('[data-engine="cpp-wasm"]').click());
    expect(document.querySelector('[data-strength-net-hint]')).toBeNull();
    expect(slider()).not.toBeNull();
    expect(q<HTMLButtonElement>('[data-strength-mode-option="adaptive"]').disabled).toBe(false);
  });
});

describe('without the strength prop the sheet is the plain one', () => {
  it('shows no mode switch and applies with the level', () => {
    const onApply = vi.fn();
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<EngineSheet choices={[choice('cpp-wasm')]} currentId="cpp-wasm" level={2} onApply={onApply} onClose={() => undefined} />));
    expect(document.querySelector('[data-strength-switch]')).toBeNull();
    apply();
    expect(onApply).toHaveBeenCalledWith('cpp-wasm', 2);
  });
});

// Requirement (D3): the keyboard moves from the fractional thumb position to the previous or next PRESET in the pressed direction (a step
// of one preset from an exact preset); a pointer drag keeps the nearest preset; the switch to Manual is announced in a live region.
describe('keyboard on the adaptive slider', () => {
  const key = (name: string): void => {
    act(() => {
      slider().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    });
  };
  const level = (): number => Number(slider().value);
  const manual = (): boolean => pressed('data-strength-mode-option', 'manual');

  it('ArrowLeft from position 1.635 gives preset 1 (never the nearest, which is 2)', () => {
    const { strengthApply } = open({ view: view({ position: 1.635 }) });
    key('ArrowLeft');
    expect(manual()).toBe(true);
    expect(level()).toBe(1);
    apply();
    expect(strengthApply).toHaveBeenCalledWith('cpp-wasm', { mode: 'manual', level: 1, style: 'considerate', guest: false });
  });
  it('ArrowLeft from exactly 2 gives 1', () => {
    open({ view: view({ position: 2 }) });
    key('ArrowLeft');
    expect(level()).toBe(1);
  });
  it('ArrowRight from exactly 2 gives 3', () => {
    open({ view: view({ position: 2 }) });
    key('ArrowRight');
    expect(level()).toBe(3);
  });
  it('the direction decides, not the nearest preset: ArrowLeft from 1.3 gives 1, ArrowRight from 1.7 gives 2', () => {
    open({ view: view({ position: 1.3 }) });
    key('ArrowLeft');
    expect(level()).toBe(1);
    act(() => root?.unmount());
    document.body.innerHTML = '';
    open({ view: view({ position: 1.7 }) });
    key('ArrowRight');
    expect(level()).toBe(2);
  });
  it('ArrowRight from 1.635 gives 2', () => {
    open({ view: view({ position: 1.635 }) });
    key('ArrowRight');
    expect(level()).toBe(2);
  });
  it('a position a hair off a preset counts as that preset (2.0000001 steps by one)', () => {
    open({ view: view({ position: 2.0000001 }) });
    key('ArrowLeft');
    expect(level()).toBe(1);
  });
  it.each([['ArrowDown', 1], ['ArrowUp', 2], ['PageDown', 1], ['PageUp', 2]])('%s from 1.635 gives %i', (name, expected) => {
    open({ view: view({ position: 1.635 }) });
    key(name);
    expect(level()).toBe(expected);
  });
  it('Home gives the first preset, End the last', () => {
    open({ view: view({ position: 1.635 }) });
    key('End');
    expect(level()).toBe(4);
    key('Home');
    expect(level()).toBe(0);
  });
  it('stays inside the presets: ArrowLeft at 0.4 gives 0, ArrowRight at 3.7 gives 4, ArrowRight at 4 stays 4', () => {
    open({ view: view({ position: 0.4 }) });
    key('ArrowLeft');
    expect(level()).toBe(0);
    act(() => root?.unmount());
    document.body.innerHTML = '';
    open({ view: view({ position: 3.7 }) });
    key('ArrowRight');
    expect(level()).toBe(4);
    key('ArrowRight');
    expect(level()).toBe(4);
  });
  // Gap G1: the track left of level 1 (positions down to -3) has no manual level: the manual levels are the presets 0 to 4 (the drag handler
  // clamps to them, labels.ts names that zone "Beginner−"). So from there the keys cannot go further down: Left stays at the weakest preset
  // and never at a stronger one than Right gives; the direction never flips.
  it('from a position left of level 1 ArrowLeft, ArrowDown and PageDown stay at the weakest preset 0', () => {
    for (const name of ['ArrowLeft', 'ArrowDown', 'PageDown']) {
      expect(presetByKey(name, -1.5)).toBe(0);
      expect(presetByKey(name, -3)).toBe(0);
      expect(presetByKey(name, -0.2)).toBe(0);
      expect(presetByKey(name, 0)).toBe(0);
    }
  });
  it('from 0.2 ArrowLeft gives 0, from -1.5 ArrowRight gives 0 as well (the first preset), from 0.2 ArrowRight gives 1', () => {
    expect(presetByKey('ArrowLeft', 0.2)).toBe(0);
    expect(presetByKey('ArrowRight', -1.5)).toBe(0);
    expect(presetByKey('ArrowRight', 0.2)).toBe(1);
  });
  it('over the whole track the decreasing keys never give more than the increasing ones, and never a preset above the position (at or above 0)', () => {
    for (let position = -3; position <= 4; position += 0.05) {
      const down = presetByKey('ArrowLeft', position)!;
      const up = presetByKey('ArrowRight', position)!;
      expect(down).toBeLessThanOrEqual(up);
      expect(down).toBeGreaterThanOrEqual(0);
      if (position >= 0) expect(down).toBeLessThanOrEqual(position + 1e-9);
      else expect(down).toBe(0);
    }
  });
  it('in the sheet ArrowLeft from -1.5 gives preset 0 in Manual', () => {
    open({ view: view({ position: -1.5 }) });
    key('ArrowLeft');
    expect(manual()).toBe(true);
    expect(level()).toBe(0);
  });
  it('announces the switch to Manual in a live region, before and after it stays empty or says so', () => {
    open({ view: view({ position: 1.635 }) });
    const live = q('[data-strength-announce]');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toBe('');
    key('ArrowLeft');
    expect(live.textContent).toBe('Strength mode is now “Manual”: the engine no longer adapts to you.');
  });
  it('a drag announces it as well and still snaps to the nearest preset (1.635 -> 2)', () => {
    open({ view: view({ position: 1.0 }) });
    drag('1.635');
    expect(level()).toBe(2);
    expect(q('[data-strength-announce]').textContent).toContain('“Manual”');
  });
  it('choosing Adaptive again clears the message', () => {
    open({ view: view({ position: 1.635 }) });
    key('ArrowLeft');
    act(() => q<HTMLButtonElement>('[data-strength-mode-option="adaptive"]').click());
    expect(q('[data-strength-announce]').textContent).toBe('');
  });
});
