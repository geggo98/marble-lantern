// @vitest-environment jsdom
// The interface between the network tier and the eager components (UI spec, "Online parts inside eager components", rule 2: `PlaySlots`, `NO_PLAY_SLOTS`, `setPlaySlots`, `usePlaySlots`; criterion 84).
// Oracle: the spec's list of exports and "`setPlaySlots(null)` when the game leaves the screen"; "it imports `react` and, from `web/src/online/`, types only".
// Contribution: kills a store that never notifies, a null that keeps the old record, and an import of code of the online tier.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NO_PLAY_SLOTS, setPlaySlots, usePlaySlots } from './play-slots';
import type { PlaySlots } from './play-slots';
import { mount } from './testing/dom';

function Probe(): React.JSX.Element {
  const slots = usePlaySlots();
  return <p data-testid="probe">{slots.statusText ?? 'none'}</p>;
}

afterEach(() => setPlaySlots(null));

describe('play-slots', () => {
  it('NO_PLAY_SLOTS is the frozen empty record', () => {
    expect(Object.isFrozen(NO_PLAY_SLOTS)).toBe(true);
    expect(Object.keys(NO_PLAY_SLOTS)).toEqual([]);
  });
  it('usePlaySlots gives the empty record until a tier sets slots', async () => {
    const m = mount();
    await m.render(<Probe />);
    expect(m.host.textContent).toBe('none');
    await m.unmount();
  });
  it('setPlaySlots re-renders every reader with the new record, and setPlaySlots(null) takes it back', async () => {
    const m = mount();
    await m.render(<Probe />);
    const slots: PlaySlots = { statusText: 'Checking that both boards match …' };
    const { act } = await import('react');
    await act(async () => setPlaySlots(slots));
    expect(m.host.textContent).toBe('Checking that both boards match …');
    await act(async () => setPlaySlots(null));
    expect(m.host.textContent).toBe('none');
    await m.unmount();
  });
  it('imports react and types only: no value import but react (criterion 84, static)', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/online-shell/play-slots.ts'), 'utf8');
    const imports = [...src.matchAll(/^import\s+(type\s+)?[^;]*?from\s+'([^']+)'/gm)];
    expect(imports.length).toBeGreaterThan(0); // the scan sees the imports
    const values = imports.filter(([, type]) => type === undefined).map(([, , from]) => from);
    expect(values).toEqual(['react']);
  });
});
