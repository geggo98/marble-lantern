// @vitest-environment jsdom
// The optional props of the eager components that an online game fills (UI spec, "Online parts inside eager components", slot table; criterion 84): `SeatsCard` (`badge`, per-seat names),
// `MoveList` (`mark`, `note`), `GuideSettings` (`line`) and `ActionBar` (`lead`). With each prop absent the DOM is what it was before P6; with it set, its content stands where the table says.
// Oracle: the slot table of the spec ("next to each name", "after the move with that index", "below the list", "inside the card Move guides", "in place of ActionBar") and design rule "the marks are text".
// Contribution: kills a prop that is ignored, one that renders in the wrong place, and an absent prop that changes the DOM.
import { describe, expect, it } from 'vitest';
import { ActionBar } from './ActionBar';
import { GuideSettings } from './GuideSettings';
import { MoveList, SeatsCard } from './Panels';
import { mount, text } from '../online-shell/testing/dom';
import type { MoveDescription } from './board-model';

const seats = [
  { seat: 0, style: 'a' as const, name: 'You', onMove: true },
  { seat: 1, style: 'b' as const, name: 'Grandma', onMove: false },
];
const move = (side: number, from: number, to: number): MoveDescription => ({ side: side as MoveDescription['side'], from, to, path: [from, to], jump: false });

describe('SeatsCard', () => {
  it('renders as before with no badge prop: no extra element in a row', async () => {
    const m = mount();
    await m.render(<SeatsCard seats={seats} hotSeat={false} />);
    const rows = [...m.host.querySelectorAll('.ml-seats__row')];
    expect(rows).toHaveLength(2);
    expect(m.host.querySelector('[data-seat-badge]')).toBeNull();
    await m.unmount();
  });
  it('puts the badge of a seat next to its name, in that seat\'s row only', async () => {
    const m = mount();
    await m.render(<SeatsCard seats={seats} hotSeat={false} badge={(seat) => <span data-seat-badge={seat}>badge {seat}</span>} />);
    const rows = [...m.host.querySelectorAll('.ml-seats__row')];
    expect(text(rows[0]!.querySelector('[data-seat-badge]'))).toBe('badge 0');
    expect(text(rows[1]!.querySelector('[data-seat-badge]'))).toBe('badge 1');
    // after the name, so a reader hears "Grandma, AI help"
    expect(text(rows[1]!).indexOf('Grandma')).toBeLessThan(text(rows[1]!).indexOf('badge 1'));
    await m.unmount();
  });
});

describe('MoveList', () => {
  const moves = [move(1, 1, 2), move(0, 3, 4), move(1, 5, 6)];
  const style = (side: number) => (side === 1 ? ('a' as const) : ('b' as const));
  it('renders as before with neither mark nor note', async () => {
    const m = mount();
    await m.render(<MoveList moves={moves} styleOf={style} defaultOpen />);
    expect(m.host.querySelector('[data-move-mark]')).toBeNull();
    expect(m.host.querySelector('[data-moves-note]')).toBeNull();
    await m.unmount();
  });
  it('puts the mark of move i inside the move i, after its text, and only where the function answers', async () => {
    const m = mount();
    await m.render(<MoveList moves={moves} styleOf={style} defaultOpen mark={(i) => (i === 1 ? <span data-move-mark={i}>KI</span> : null)} />);
    const marked = [...m.host.querySelectorAll('.ml-moves__move')];
    expect(marked).toHaveLength(3);
    expect(marked[0]!.querySelector('[data-move-mark]')).toBeNull();
    expect(text(marked[1]!.querySelector('[data-move-mark]'))).toBe('KI');
    expect(marked[2]!.querySelector('[data-move-mark]')).toBeNull();
    expect(marked[1]!.lastElementChild?.getAttribute('data-move-mark')).toBe('1'); // after the move's text
    await m.unmount();
  });
  it('puts the note below the list, inside the card', async () => {
    const m = mount();
    await m.render(<MoveList moves={moves} styleOf={style} defaultOpen note={<p data-moves-note>AI: made with AI help.</p>} />);
    const card = m.host.querySelector('.ml-moves')!;
    const note = card.querySelector('[data-moves-note]')!;
    const list = card.querySelector('.ml-moves__list')!;
    expect(note).not.toBeNull();
    expect(list.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(list.contains(note)).toBe(false);
    await m.unmount();
  });
});

describe('GuideSettings', () => {
  const props = { level: 'targets' as const, onChange: () => undefined, status: 'off' as const };
  it('has no extra line without the prop', async () => {
    const m = mount();
    await m.render(<GuideSettings {...props} />);
    expect(m.host.querySelector('[data-guides-line]')).toBeNull();
    await m.unmount();
  });
  it('shows the line inside the card, under the level choice', async () => {
    const m = mount();
    await m.render(<GuideSettings {...props} line={<p data-guides-line>The other players see which help you use: Targets.</p>} />);
    const card = m.host.querySelector('.ml-guides-card')!;
    const line = card.querySelector('[data-guides-line]')!;
    expect(line.textContent).toBe('The other players see which help you use: Targets.');
    const levels = card.querySelector('[data-guides-levels]')!;
    expect(levels.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await m.unmount();
  });
});

describe('ActionBar', () => {
  const base = { disabled: false, canUndo: true, menuOpen: false, menuId: 'm', menuRef: { current: null }, onUndo: () => undefined, onNewGame: () => undefined, onMenu: () => undefined };
  it('has Undo and New game without a lead', async () => {
    const m = mount();
    await m.render(<ActionBar {...base} />);
    expect([...m.host.querySelectorAll('button')].map((b) => text(b))).toEqual(['Undo', 'New game', 'Menu']);
    await m.unmount();
  });
  it('puts the lead in place of Undo, and keeps New game (it asks first in a live game, criterion 41) and the menu button', async () => {
    const m = mount();
    await m.render(<ActionBar {...base} lead={<button type="button">End game</button>} />);
    expect([...m.host.querySelectorAll('button')].map((b) => text(b))).toEqual(['End game', 'New game', 'Menu']);
    await m.unmount();
  });
});
