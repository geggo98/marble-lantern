// Not shipped: the DOM helpers of the tests of this directory and of web/src/online/ui (the repo has no testing library; this is the pattern of ui/StartDialog.test.tsx).
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export interface Mounted {
  host: HTMLElement;
  root: Root;
  render(node: React.ReactNode): Promise<void>;
  unmount(): Promise<void>;
}
export function mount(): Mounted {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  return {
    host,
    root,
    render: (node) => act(async () => root.render(node)),
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}
export const click = (el: Element | null): Promise<void> => {
  if (!el) throw new Error('click: no element');
  return act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
};
export const flush = (): Promise<void> => act(async () => new Promise<void>((r) => setTimeout(r, 0)));
/** Runs the pending microtasks and timers of `ms` fake milliseconds inside act. */
export const tick = (ms: number, vi: { advanceTimersByTimeAsync(ms: number): Promise<unknown> }): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
export const text = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
export const byText = (root: ParentNode, selector: string, wanted: string | RegExp): HTMLElement | null =>
  Array.from(root.querySelectorAll<HTMLElement>(selector)).find((e) => (typeof wanted === 'string' ? text(e) === wanted : wanted.test(text(e)))) ?? null;
