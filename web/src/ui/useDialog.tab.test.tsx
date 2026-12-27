// @vitest-environment jsdom
// Tab in a dialog that holds a link (`useDialog`). WebKit's own Tab skips links, so a link at the end of a consent sheet let the focus leave the dialog (go-live review of 2026-12-27).
// Oracle: WCAG 2.4.3 and the UI spec, "Accessibility", rule 1 ("Tab stays inside"): the hook itself takes every step that leads to a link, in both directions, and the wrap round.
// Contribution: the steps of `onKeyDown` to and from a link; jsdom has no Tab of its own, so a step that the hook leaves to the browser shows as an event that is not prevented.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { mount } from '../online-shell/testing/dom';
import type { Mounted } from '../online-shell/testing/dom';
import { useDialog } from './useDialog';

function Dialog(): React.JSX.Element {
  const { ref, onKeyDown } = useDialog<HTMLDivElement>({});
  return (
    <div ref={ref} role="dialog" tabIndex={-1} onKeyDown={onKeyDown}>
      <button type="button">one</button>
      <button type="button">two</button>
      <a href="#x">link</a>
    </div>
  );
}
let m: Mounted;
beforeEach(() => void (m = mount()));
afterEach(() => m.unmount());
const el = (label: string): HTMLElement => (label === 'dialog' ? m.host.querySelector<HTMLElement>('[role="dialog"]')! : [...m.host.querySelectorAll<HTMLElement>('button, a')].find((b) => b.textContent === label)!);
async function tab(from: string, shiftKey = false): Promise<{ prevented: boolean; at: string }> {
  el(from).focus();
  const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
  await act(async () => void el(from).dispatchEvent(e));
  return { prevented: e.defaultPrevented, at: document.activeElement?.textContent ?? '' };
}

describe('Tab in a dialog with a link', () => {
  it.each([
    ['two', false, 'link'],
    ['link', false, 'one'],
    ['one', true, 'link'],
    ['dialog', true, 'link'],
  ] as const)('from %s (Shift: %s) the hook moves the focus to %s', async (from, shift, to) => {
    await m.render(<Dialog />);
    expect(await tab(from, shift)).toEqual({ prevented: true, at: to });
  });
  it('leaves a step between two buttons to the browser', async () => {
    await m.render(<Dialog />);
    expect(await tab('one')).toEqual({ prevented: false, at: 'one' });
    expect(await tab('two', true)).toEqual({ prevented: false, at: 'two' });
  });
});

// Oracle: the same rule ("Tab stays inside", and Tab moves on). WebKit's own Tab does not leave a `<summary>` that a mouse click focused, so the hook takes every step from a summary.
// Contribution: the branch of `onKeyDown` for a summary as the start of a step, in both directions.
describe('Tab from a summary in a dialog', () => {
  function WithSummary(): React.JSX.Element {
    const { ref, onKeyDown } = useDialog<HTMLDivElement>({});
    return (
      <div ref={ref} role="dialog" tabIndex={-1} onKeyDown={onKeyDown}>
        <button type="button">one</button>
        <details>
          <summary>rules</summary>
          <button type="button">hidden</button>
        </details>
        <button type="button">two</button>
      </div>
    );
  }
  it.each([
    [false, 'two'],
    [true, 'one'],
  ] as const)('Shift: %s: the hook moves the focus to %s', async (shiftKey, to) => {
    await m.render(<WithSummary />);
    const summary = m.host.querySelector('summary')!;
    summary.focus();
    const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
    await act(async () => void summary.dispatchEvent(e));
    expect({ prevented: e.defaultPrevented, at: document.activeElement?.textContent }).toEqual({ prevented: true, at: to });
  });
});
