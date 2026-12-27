// @vitest-environment jsdom
// The focus on the heading of the screen that a link of the start dialog leads to.
// Oracle: the owner's requirement of 2026-12-27 ("focus lands sensibly on the target screen"), and the dialog pattern of this app (useDialog): a modal dialog holds the focus, and nothing takes the
// focus from a person who has moved it.
// Contribution: covers the branches of useHeadingFocus: no request, heading there, heading later, dialog open, focus moved by the person.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useHeadingFocus } from './useHeadingFocus';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
function Probe({ request }: { request: number }): null {
  useHeadingFocus(request);
  return null;
}
const page = (html: string): void => {
  host.innerHTML = `<div class="ml-app"><button>elsewhere</button><main>${html}</main></div>`;
};
const ask = async (request: number): Promise<void> => {
  await act(async () => root.render(<Probe request={request} />));
};
const later = async (change: () => void): Promise<void> => {
  change();
  await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
};
const main = (): HTMLElement => host.querySelector('main')!;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = '';
});

describe('useHeadingFocus', () => {
  it('does nothing without a request', async () => {
    page('<h1>Title</h1>');
    await ask(0);
    expect(document.activeElement).toBe(document.body);
  });
  it('focuses the heading that is there, and makes it focusable', async () => {
    page('<h1>Title</h1>');
    await ask(1);
    expect(document.activeElement).toBe(main().querySelector('h1'));
    expect(main().querySelector('h1')!.getAttribute('tabindex')).toBe('-1');
  });
  it('waits for a heading that loads later', async () => {
    page('');
    await ask(1);
    await later(() => void (main().innerHTML = '<h1>Late</h1>'));
    expect(document.activeElement?.textContent).toBe('Late');
  });
  it('leaves the focus to a dialog of the new screen', async () => {
    page('');
    await ask(1);
    await later(() => {
      main().innerHTML = '<h1>Lobby</h1>';
      document.body.insertAdjacentHTML('beforeend', '<div role="dialog"></div>');
    });
    expect(document.activeElement).toBe(document.body);
  });
  it('does not take the focus back from a person who moved it while the screen loaded', async () => {
    page('');
    await ask(1);
    const button = host.querySelector('button')!;
    await later(() => {
      button.focus();
      main().innerHTML = '<h1>Late</h1>';
    });
    expect(document.activeElement).toBe(button);
  });
});
