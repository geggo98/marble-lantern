// @vitest-environment jsdom
// Where the focus goes when a dialog closes (`useDialog`, option `returnFocusTo`). Review of UI slice 3: the control that opened a dialog can be replaced while the dialog stands (a "Challenge" button
// leaves the lobby while its contact is in a game and comes back), so the target is read when the dialog closes, not when it opens.
// Oracle: WCAG 2.4.3 and the UI spec, "Accessibility", rule 1 ("focus returns to the control that opened the dialog"): the control that is there when the dialog closes. Contribution: kills "the target
// is read once, at the opening".
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mount } from '../online-shell/testing/dom';
import type { Mounted } from '../online-shell/testing/dom';
import { useDialog } from './useDialog';

function Dialog(props: { back: React.RefObject<HTMLElement | null> | undefined }): React.JSX.Element {
  const { ref, onKeyDown } = useDialog<HTMLDivElement>({ returnFocusTo: props.back });
  return (
    <div ref={ref} role="dialog" tabIndex={-1} onKeyDown={onKeyDown}>
      <button type="button">inside</button>
    </div>
  );
}
let m: Mounted;
beforeEach(() => void (m = mount()));
afterEach(() => m.unmount());
const button = (label: string): HTMLButtonElement => {
  const b = document.createElement('button');
  b.textContent = label;
  document.body.appendChild(b);
  return b;
};

describe('the return of the focus', () => {
  it('goes to the target that the ref holds when the dialog closes, also when the ref pointed elsewhere at the opening', async () => {
    const first = button('first');
    const second = button('second');
    const back = { current: first as HTMLElement | null };
    await m.render(<Dialog back={back} />);
    expect(document.activeElement?.textContent).toBe('inside');
    back.current = second; // the opener was replaced while the dialog stood
    await m.render(<div />);
    expect(document.activeElement).toBe(second);
    first.remove();
    second.remove();
  });
  it('goes to the control that had the focus at the opening when no ref is given', async () => {
    const opener = button('opener');
    opener.focus();
    await m.render(<Dialog back={undefined} />);
    await m.render(<div />);
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
  it('goes to the control that had the focus at the opening when the ref holds nothing', async () => {
    const opener = button('opener');
    opener.focus();
    await m.render(<Dialog back={{ current: null }} />);
    await m.render(<div />);
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
  it('does not focus a target that is gone', async () => {
    const gone = button('gone');
    const back = { current: gone as HTMLElement | null };
    await m.render(<Dialog back={back} />);
    gone.remove();
    await m.render(<div />);
    expect(document.activeElement).toBe(document.body);
  });
});
