// @vitest-environment jsdom
// The Tab loop of a dialog skips what is inert (UI spec, "Accessibility", rule 1 and criterion 65: Tab stays inside, and every control of the dialog is reachable with the keyboard).
// Found by the browser test of slice 5: the dialog "Continue this game?" holds a small board with `inert` whose cells carry `tabindex="0"`; the loop took such a cell for its first element, so a Tab on the last
// control moved the focus to an element that cannot take it, and Back and Forward of the step control could not be reached with Tab.
// Oracle: the HTML meaning of `inert` (the element and its descendants take no focus); the loop's own rule (wrap from the last control to the first). Contribution: the filter of `useDialog` for inert elements.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useDialog } from './useDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Dialog({ inertFirst }: { inertFirst: boolean }): React.JSX.Element {
  const { ref, onKeyDown } = useDialog<HTMLElement>({});
  return (
    <section ref={ref} role="dialog" onKeyDown={onKeyDown}>
      {inertFirst && (
        <div inert>
          <button type="button" id="cell" tabIndex={0}>
            cell
          </button>
        </div>
      )}
      <button type="button" id="a">a</button>
      <button type="button" id="b">b</button>
    </section>
  );
}
let host: HTMLElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const press = async (el: Element, key: string, shiftKey = false): Promise<KeyboardEvent> => {
  const ev = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
  await act(async () => void el.dispatchEvent(ev));
  return ev;
};

describe('the Tab loop of a dialog', () => {
  it('wraps from the last control to the first one that can take the focus, not to an inert cell in front of it', async () => {
    await act(async () => root.render(<Dialog inertFirst />));
    const b = host.querySelector<HTMLElement>('#b')!;
    b.focus();
    const ev = await press(b, 'Tab');
    expect(ev.defaultPrevented).toBe(true);
    expect(document.activeElement?.id).toBe('a');
  });
  it('wraps from the first control to the last on Shift+Tab, and ignores the inert cell as the first element', async () => {
    await act(async () => root.render(<Dialog inertFirst />));
    const a = host.querySelector<HTMLElement>('#a')!;
    a.focus();
    const ev = await press(a, 'Tab', true);
    expect(ev.defaultPrevented).toBe(true);
    expect(document.activeElement?.id).toBe('b');
  });
  it('is as before for a dialog without an inert part', async () => {
    await act(async () => root.render(<Dialog inertFirst={false} />));
    const b = host.querySelector<HTMLElement>('#b')!;
    b.focus();
    await press(b, 'Tab');
    expect(document.activeElement?.id).toBe('a');
  });
});
