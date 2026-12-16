// @vitest-environment jsdom
// The dialog "Continue this game?" with the step control and "Two players on this device" (UI spec, flow 11 and "StartDialog in the eager shell"; criteria 49, 50, 80; gallery states 11.1, 11.2, 12.8).
// Oracle: the game spec, "Continuing a position" (the player chooses the start ply k from 0 to the length of H with a control that steps through the plies and shows each position; the default is the
// length of H, one less when that position has an outcome; a position with an outcome cannot be chosen; seats: the engine as the side on move or as the other side, two players on this device,
// a challenge) and the gallery texts "Ply 13 of 13", "Back", "Forward", "Position at ply 13", "Choose the ply to continue from". The histories are those of `wonGame2()` (119 plies, side 0 wins at ply 119).
// Contribution: the step control and the two new buttons of `StartDialog`; each branch of the stepping (both ends, the default one less after an outcome).
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wonGame2 } from '../engines/testing/won-game';
import { i18n } from '../i18n/i18n';
import { StartDialog } from './StartDialog';
import type { StartDialogModel } from './StartDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
const q = <T extends HTMLElement = HTMLElement>(s: string): T | null => document.querySelector<T>(s);
const button = (name: string): HTMLButtonElement | null => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === name) ?? null;
const click = async (el: Element | null): Promise<void> => {
  if (!el) throw new Error('no element to click');
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
};
const won = wonGame2().history; // 119 plies, the last position has an outcome
const SHORT = won.slice(0, 2);

function modelOf(moves: readonly number[], extra: Partial<Extract<StartDialogModel, { kind: 'link' }>> = {}): StartDialogModel {
  return { kind: 'link', ply: moves.length, sideToMove: (moves.length % 2) as 0 | 1, steps: { moves }, onContinueAs: vi.fn(), onTwoPlayers: vi.fn(), onNew: vi.fn(), ...extra };
}
async function open(model: StartDialogModel): Promise<void> {
  await act(async () => root.render(<StartDialog model={model} />));
}

beforeEach(() => {
  i18n.setLanguage('en');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  i18n.setLanguage('en');
});

describe('without `steps` the dialog is the dialog of before (an offline build of a game of three, a link that needs no step control)', () => {
  it('shows no step control and no "Two players on this device"', async () => {
    await open({ kind: 'link', ply: 4, sideToMove: 0, onContinueAs: vi.fn(), onNew: vi.fn() });
    expect(q('output')).toBeNull();
    expect(button('Two players on this device')).toBeNull();
    expect(button('Back')).toBeNull();
  });
});

describe('the step control (gallery 11.1 and 11.2)', () => {
  // Oracle: WCAG 2.2 SC 2.4.3 Focus Order, and UI spec criteria 60 and 65 (focus stays inside the modal dialog); a button that is `disabled` while it holds the focus drops the focus to <body>
  // (measured in Chromium 156 by the reviewer), so the ends of the history use `aria-disabled` as the reset button of the rules panel does.
  // Contribution: the `disabled` attribute of Back and Forward at both ends (the branches `at <= 0` and `at >= plies.length - 1`).
  it('never sets the `disabled` attribute on Back or Forward, so the focus stays on the button that reaches an end of the history', async () => {
    await open(modelOf(SHORT));
    const noAttr = (): void => {
      expect(button('Forward')?.hasAttribute('disabled')).toBe(false);
      expect(button('Back')?.hasAttribute('disabled')).toBe(false);
    };
    noAttr(); // default ply 2: Forward is at its end
    button('Back')!.focus();
    await click(button('Back')); // ply 1
    button('Forward')!.focus();
    await click(button('Forward')); // ply 2: the focused Forward reaches the end
    noAttr();
    expect(document.activeElement).toBe(button('Forward'));
    await click(button('Forward')); // a click at the end changes nothing
    expect(q('output')?.textContent).toBe('Ply 2 of 2');
    button('Back')!.focus();
    await click(button('Back'));
    await click(button('Back')); // ply 0: the focused Back reaches the other end
    expect(q('output')?.textContent).toBe('Ply 0 of 2');
    noAttr();
    expect(document.activeElement).toBe(button('Back'));
  });
  it('stands at the length of the history, says "Ply 2 of 2", and Forward cannot go further (both sides of the upper end)', async () => {
    await open(modelOf(SHORT));
    expect(q('output')?.textContent).toBe('Ply 2 of 2');
    expect(button('Forward')?.getAttribute('aria-disabled')).toBe('true');
    expect(button('Back')?.getAttribute('aria-disabled')).toBe('false');
    await click(button('Back'));
    expect(q('output')?.textContent).toBe('Ply 1 of 2');
    expect(button('Forward')?.getAttribute('aria-disabled')).toBe('false');
    await click(button('Forward'));
    expect(q('output')?.textContent).toBe('Ply 2 of 2');
  });
  it('Back stops at ply 0, and Back is disabled there (both sides of the lower end)', async () => {
    await open(modelOf(SHORT));
    await click(button('Back'));
    await click(button('Back'));
    expect(q('output')?.textContent).toBe('Ply 0 of 2');
    expect(button('Back')?.getAttribute('aria-disabled')).toBe('true');
    await click(button('Back')); // a click on a disabled button changes nothing
    expect(q('output')?.textContent).toBe('Ply 0 of 2');
  });
  it('stands one ply earlier when the last position has an outcome, and Forward stops there (the position at ply 119 cannot be chosen)', async () => {
    expect(won).toHaveLength(119);
    await open(modelOf(won));
    expect(q('output')?.textContent).toBe('Ply 118 of 119');
    expect(button('Forward')?.getAttribute('aria-disabled')).toBe('true');
    await click(button('Back'));
    expect(q('output')?.textContent).toBe('Ply 117 of 119');
    await click(button('Forward'));
    expect(q('output')?.textContent).toBe('Ply 118 of 119');
  });
  it('is a labelled group whose value is an <output>, and shows the position of the chosen ply with its text alternative', async () => {
    await open(modelOf(SHORT));
    const group = q('output')!.closest('[role="group"]')!;
    expect(group.getAttribute('aria-label') ?? document.getElementById(group.getAttribute('aria-labelledby') ?? '')?.textContent).toBe('Choose the ply to continue from');
    expect(q('[role="img"]')?.getAttribute('aria-label')).toBe('Position at ply 2');
    await click(button('Back'));
    expect(q('[role="img"]')?.getAttribute('aria-label')).toBe('Position at ply 1');
  });
  it('speaks German in the German app', async () => {
    i18n.setLanguage('de');
    await open(modelOf(SHORT));
    expect(q('output')?.textContent).toBe('Halbzug 2 von 2');
    expect(button('Zurück')).not.toBeNull();
    expect(button('Vor')).not.toBeNull();
    expect(button('Zu zweit an diesem Gerät')).not.toBeNull();
  });
});

describe('another link takes the dialog (a pasted link while the dialog stands)', () => {
  it('starts again at the default of the new history, not at the ply that the player stepped to in the old one', async () => {
    await open(modelOf(SHORT));
    await click(button('Back'));
    expect(q('output')?.textContent).toBe('Ply 1 of 2');
    await open(modelOf(won.slice(0, 4)));
    expect(q('output')?.textContent).toBe('Ply 4 of 4');
    await click(button('Back'));
    await open(modelOf(won.slice(0, 4))); // the same array content in a new array is another link: it starts again
    expect(q('output')?.textContent).toBe('Ply 4 of 4');
  });
});

describe('the buttons work on the chosen ply (criterion 50: each opens the dialog at its ply and continues from it)', () => {
  it('"Continue as the side on move" and "as the other side" pass the chosen ply, and the side on move is the one of that ply', async () => {
    const onContinueAs = vi.fn();
    await open(modelOf(SHORT, { onContinueAs }));
    // ply 2: seat 0 is on move
    await click(button('Continue as the side on move'));
    expect(onContinueAs).toHaveBeenLastCalledWith(0, 2);
    await click(button('Continue as the other side'));
    expect(onContinueAs).toHaveBeenLastCalledWith(1, 2);
    // ply 1: seat 1 is on move
    await click(button('Back'));
    await click(button('Continue as the side on move'));
    expect(onContinueAs).toHaveBeenLastCalledWith(1, 1);
    await click(button('Continue as the other side'));
    expect(onContinueAs).toHaveBeenLastCalledWith(0, 1);
  });
  it('"Two players on this device" passes the chosen ply', async () => {
    const onTwoPlayers = vi.fn();
    await open(modelOf(SHORT, { onTwoPlayers }));
    await click(button('Back'));
    await click(button('Two players on this device'));
    expect(onTwoPlayers).toHaveBeenCalledTimes(1);
    expect(onTwoPlayers).toHaveBeenCalledWith(1);
  });
  it('"Start a new game" and "Keep my current game" are as before', async () => {
    const onNew = vi.fn();
    const onCancel = vi.fn();
    await act(async () => root.render(<StartDialog model={modelOf(SHORT, { onNew })} onCancel={onCancel} />));
    await click(button('Start a new game'));
    expect(onNew).toHaveBeenCalledTimes(1);
    await click(button('Keep my current game'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
  it('the side on move gets the first focus when the link names no side, and the side the link names when it does (as before the step control)', async () => {
    await open(modelOf(SHORT));
    expect(q('[data-choice="link-side-to-move"]')?.hasAttribute('data-autofocus')).toBe(true);
    await open(modelOf(SHORT, { preferred: 1 }));
    expect(q('[data-choice="link-other-side"]')?.hasAttribute('data-autofocus')).toBe(true);
  });
});

describe('the online slot (criterion 80: the dialog imports nothing of the online mode; the slot is a render prop)', () => {
  it('is called with the chosen ply, again after a step, and its parts stand in the dialog: the source line above the position, the notice before the choices, the challenge after "Two players"', async () => {
    const online = vi.fn((ply: number) => ({
      source: <p data-testid="slot-source">source {ply}</p>,
      notice: <p data-testid="slot-notice">notice {ply}</p>,
      challenge: <button type="button" data-testid="slot-challenge">challenge {ply}</button>,
    }));
    await open(modelOf(SHORT, { online }));
    expect(online).toHaveBeenLastCalledWith(2);
    await click(button('Back'));
    expect(online).toHaveBeenLastCalledWith(1);
    expect(q('[data-testid="slot-source"]')?.textContent).toBe('source 1');
    const order = (a: string, b: string): boolean => !!(q(a)!.compareDocumentPosition(q(b)!) & Node.DOCUMENT_POSITION_FOLLOWING);
    const out = 'output';
    expect(order('[data-testid="slot-source"]', out)).toBe(true);
    expect(order(out, '[data-testid="slot-notice"]')).toBe(true);
    expect(order('[data-testid="slot-notice"]', '[data-choice="link-side-to-move"]')).toBe(true);
    expect(order('[data-choice="link-two"]', '[data-testid="slot-challenge"]')).toBe(true);
    expect(order('[data-testid="slot-challenge"]', '[data-choice="link-new"]')).toBe(true);
  });
  it('without the prop (an offline build, a tier that has not loaded) nothing of it shows', async () => {
    await open(modelOf(SHORT));
    expect(q('[data-testid="slot-source"]')).toBeNull();
    expect(button('Challenge a contact')).toBeNull();
  });
});
