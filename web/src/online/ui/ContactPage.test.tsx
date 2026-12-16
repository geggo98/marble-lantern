// @vitest-environment jsdom
// The contact page and its dialog of slice 2 (UI spec, flow 4: states 4.4 to 4.8, 4.10 and 4.11; criteria 24 and 26).
// Oracle: ADR 0007, "Controls" (the rows "Hide my IP address for this contact", "Hide my presence from this contact", "Delete contact", "Rename contact") and "Labels of the controls" for the
// words; the paragraph after the Controls table for the global setting ("The per-contact switches then show as on and cannot be turned off, and the stored per-contact choices stay unchanged");
// W-DELETE-CONTACT for the dialog ("Keep the games" has the focus, the two choices have the same size and style, without saved games only the first two sentences and [Delete] [Cancel]);
// the gallery (`flows_a.py`, `contact_page()`, `delete_contact()`) for the layout and for the words that no ADR holds.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { byText, click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { ContactPage } from './ContactPage';
import type { ContactPageProps } from './ContactPage';
import { DeleteContactDialog } from './DeleteContactDialog';

const CREATED = Date.UTC(2026, 11, 3, 12, 0);
let m: Mounted;
beforeEach(() => {
  m = mount();
  i18n.setLanguage('en');
});
afterEach(async () => {
  await m.unmount();
  i18n.setLanguage('en');
});
const noop = (): void => undefined;
const props = (extra: Partial<ContactPageProps> = {}): ContactPageProps => ({
  contact: { id: 'a', name: 'Grandma', createdAt: CREATED, hidePresence: false, ipChoice: null },
  presenceKind: 'online',
  globalHideIp: false,
  timeZone: 'UTC',
  onBack: noop,
  onRename: noop,
  onSetIpHidden: noop,
  onSetHidePresence: noop,
  onDelete: noop,
  ...extra,
});
const page = (extra: Partial<ContactPageProps> = {}) => m.render(<ContactPage {...props(extra)} />);
const switches = (): HTMLInputElement[] => [...m.host.querySelectorAll<HTMLInputElement>('input[role="switch"]')];
const labelOf = (el: HTMLElement): string => text(m.host.querySelector(`label[for="${el.id}"]`));

describe('the contact page (state 4.4)', () => {
  it('shows the name as the heading, the presence, the day of the pairing, a way back, and the controls with the labels of ADR 0007', async () => {
    await page();
    expect(text(m.host.querySelector('h1'))).toBe('Grandma');
    expect(text(m.host.querySelector('.ml-ol-presence'))).toBe('Online');
    expect(text(m.host)).toContain('Added on Dec 3, 2026');
    expect(text(m.host.querySelector('.ml-ol-back'))).toBe('Online');
    expect(switches().map(labelOf)).toEqual(['Hide your IP address in games with this contact', 'Hide from this contact']);
    expect(byText(m.host, 'button', 'Rename contact')).not.toBeNull();
    expect(byText(m.host, 'button', 'Delete this contact')).not.toBeNull();
    expect(text(m.host)).toContain('Games with Grandma then run through a Cloudflare server. They can be a little slower.');
    expect(text(m.host)).toContain('Neither of you sees the other online, and you cannot play each other');
  });
  it('in German it uses the German labels of the ADR table', async () => {
    i18n.setLanguage('de');
    await page();
    expect(switches().map(labelOf)).toEqual(['IP-Adresse in Spielen mit diesem Kontakt verbergen', 'Vor diesem Kontakt verbergen']);
    expect(byText(m.host, 'button', 'Kontakt umbenennen')).not.toBeNull();
    expect(byText(m.host, 'button', 'Diesen Kontakt löschen')).not.toBeNull();
    expect(text(m.host)).toContain('Hinzugefügt am 03.12.2026');
  });
  it('each switch shows the stored choice and writes through its callback: IP "hidden" is on, "direct" and no choice are off', async () => {
    const onSetIpHidden = vi.fn();
    const onSetHidePresence = vi.fn();
    await page({ onSetIpHidden, onSetHidePresence, contact: { id: 'a', name: 'Grandma', createdAt: CREATED, hidePresence: true, ipChoice: 'hidden' } });
    expect(switches().map((s) => s.checked)).toEqual([true, true]);
    await click(switches()[0]!);
    await click(switches()[1]!);
    expect(onSetIpHidden).toHaveBeenCalledWith(false);
    expect(onSetHidePresence).toHaveBeenCalledWith(false);
    for (const ipChoice of ['direct', null] as const) {
      await page({ onSetIpHidden, contact: { id: 'a', name: 'Grandma', createdAt: CREATED, hidePresence: false, ipChoice } });
      expect(switches()[0]!.checked, String(ipChoice)).toBe(false);
    }
    await click(switches()[0]!);
    expect(onSetIpHidden).toHaveBeenLastCalledWith(true);
  });
  it('"Delete this contact" calls back at every tap, with and without saved games (the dialog decides what it asks)', async () => {
    const onDelete = vi.fn();
    await page({ onDelete });
    await click(byText(m.host, 'button', 'Delete this contact'));
    await click(byText(m.host, 'button', 'Delete this contact'));
    expect(onDelete).toHaveBeenCalledTimes(2);
  });
  it('the way back calls back and does not change the address', async () => {
    const onBack = vi.fn();
    await page({ onBack });
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    m.host.querySelector('.ml-ol-back')!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

describe('the global setting wins (state 4.5, criterion 26)', () => {
  it('the per-contact IP switch shows as on and cannot be changed, whatever the stored choice is, and says why', async () => {
    const onSetIpHidden = vi.fn();
    for (const ipChoice of ['direct', 'hidden', null] as const) {
      await page({ globalHideIp: true, onSetIpHidden, contact: { id: 'a', name: 'Grandma', createdAt: CREATED, hidePresence: false, ipChoice } });
      const sw = switches()[0]!;
      expect(sw.checked, String(ipChoice)).toBe(true);
      expect(sw.getAttribute('aria-disabled'), String(ipChoice)).toBe('true');
      expect(text(sw.closest('.ml-ol-row'))).toContain('On for all games. You can change that in Online privacy.');
      expect(text(sw.closest('.ml-ol-row'))).not.toContain('Games with Grandma then run');
      await click(sw);
    }
    expect(onSetIpHidden).not.toHaveBeenCalled(); // the stored choice stays unchanged underneath
  });
  it('with the global setting off again, the stored choice shows again', async () => {
    await page({ globalHideIp: true, contact: { id: 'a', name: 'Grandma', createdAt: CREATED, hidePresence: false, ipChoice: 'direct' } });
    expect(switches()[0]!.checked).toBe(true);
    await page({ globalHideIp: false, contact: { id: 'a', name: 'Grandma', createdAt: CREATED, hidePresence: false, ipChoice: 'direct' } });
    expect(switches()[0]!.checked).toBe(false);
    expect(switches()[0]!.getAttribute('aria-disabled')).toBeNull();
  });
  it('the other switch stays changeable under the global setting', async () => {
    const onSetHidePresence = vi.fn();
    await page({ globalHideIp: true, onSetHidePresence });
    expect(switches()[1]!.getAttribute('aria-disabled')).toBeNull();
    await click(switches()[1]!);
    expect(onSetHidePresence).toHaveBeenCalledWith(true);
  });
});

describe('a contact that is hidden (state 4.6) and the place of "Challenge"', () => {
  const challenge = <button type="button" data-challenge="">Challenge</button>;
  it('hidden: no "Challenge", the word "Hidden from each other" and the note of the spec key contact.hidden_note', async () => {
    await page({ challenge, presenceKind: 'hidden', contact: { id: 'a', name: 'Grandma', createdAt: CREATED, hidePresence: true, ipChoice: null } });
    expect(m.host.querySelector('[data-challenge]')).toBeNull();
    expect(text(m.host.querySelector('.ml-ol-presence'))).toBe('Hidden from each other');
    expect(text(m.host.querySelector('[role="note"]'))).toBe('While you hide from this contact, neither of you can challenge the other. To play, turn off “Hide from this contact” below.');
  });
  it('not hidden: the slot of slice 3 shows, and no note', async () => {
    await page({ challenge });
    expect(m.host.querySelector('[data-challenge]')).not.toBeNull();
    expect(m.host.querySelector('[role="note"]')).toBeNull();
  });
  it('not hidden and without the slot: nothing of "Challenge"', async () => {
    await page();
    expect(byText(m.host, 'button', /Challenge/)).toBeNull();
  });
});

describe('rename, inline (state 4.7)', () => {
  const open = async (extra: Partial<ContactPageProps> = {}) => {
    await page(extra);
    await click(byText(m.host, 'button', 'Rename contact'));
  };
  const input = (): HTMLInputElement => m.host.querySelector<HTMLInputElement>('input[type="text"]')!;
  const type = (v: string) =>
    act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(input(), v);
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
  it('replaces the head by a field labelled "Name", filled with the name, the hint "Only you see this name.", "Save" and "Cancel"', async () => {
    await open();
    expect(text(m.host.querySelector('label'))).toBe('Name');
    expect(input().value).toBe('Grandma');
    expect(text(m.host.querySelector('.ml-ol-field__hint'))).toBe('Only you see this name.');
    expect(byText(m.host, 'button', 'Save')).not.toBeNull();
    expect(byText(m.host, 'button', 'Cancel')).not.toBeNull();
    expect(m.host.querySelector('h1')).toBeNull();
    expect(document.activeElement).toBe(input());
  });
  it('"Save" writes the trimmed new name once and closes; the heading shows what the page is given', async () => {
    const onRename = vi.fn();
    await open({ onRename });
    await type('  Oma  ');
    await click(byText(m.host, 'button', 'Save'));
    expect(onRename).toHaveBeenCalledExactlyOnceWith('Oma');
    expect(m.host.querySelector('input[type="text"]')).toBeNull();
    expect(text(m.host.querySelector('h1'))).toBe('Grandma'); // the page shows the stored name once the store tells the lobby
    expect(document.activeElement).toBe(byText(m.host, 'button', 'Rename contact'));
  });
  it('"Save" does nothing for an empty name (the store refuses it) and for a name that did not change it only closes', async () => {
    const onRename = vi.fn();
    await open({ onRename });
    await type('   ');
    expect(byText(m.host, 'button', 'Save')!.getAttribute('aria-disabled')).toBe('true');
    await click(byText(m.host, 'button', 'Save'));
    expect(onRename).not.toHaveBeenCalled();
    expect(m.host.querySelector('input[type="text"]')).not.toBeNull();
    await type('Grandma');
    await click(byText(m.host, 'button', 'Save'));
    expect(onRename).not.toHaveBeenCalled();
    expect(m.host.querySelector('input[type="text"]')).toBeNull();
  });
  it('"Cancel" closes without a write and returns the focus to "Rename contact"', async () => {
    const onRename = vi.fn();
    await open({ onRename });
    await type('Oma');
    await click(byText(m.host, 'button', 'Cancel'));
    expect(onRename).not.toHaveBeenCalled();
    expect(text(m.host.querySelector('h1'))).toBe('Grandma');
    expect(document.activeElement).toBe(byText(m.host, 'button', 'Rename contact'));
  });
});

describe('the question when deleting a contact (states 4.8, 4.10, 4.11; criterion 24)', () => {
  const dlg = (extra: Partial<React.ComponentProps<typeof DeleteContactDialog>> = {}) =>
    m.render(<DeleteContactDialog name="Grandma" games={3} runningGame={false} onKeep={noop} onDeleteGames={noop} onDelete={noop} onCancel={noop} {...extra} />);
  const dialog = (): HTMLElement => document.querySelector<HTMLElement>('[role="dialog"]')!;
  const btn = (label: string) => byText(dialog(), 'button', label);

  it('with saved games: the title, the two sentences, and three answers; "Keep the games" has the focus', async () => {
    await dlg();
    expect(text(document.getElementById(dialog().getAttribute('aria-labelledby')!))).toBe('Delete Grandma?');
    const body = text(dialog());
    expect(body).toContain("This deletes Grandma's keys and the name on this device. To play again, you have to add Grandma again.");
    expect(body).toContain('You have 3 saved games with Grandma. Keep them? Kept games show the name Grandma but are no longer linked to a contact.');
    expect([...dialog().querySelectorAll('button')].map((b) => text(b))).toEqual(['Keep the games', 'Delete the games too', 'Cancel']);
    expect(document.activeElement).toBe(btn('Keep the games'));
  });
  it('one saved game is already a question: [Keep the games] [Delete the games too] [Cancel] (the boundary between "no games" and "games"; the singular form of the text)', async () => {
    await dlg({ games: 1 });
    expect([...dialog().querySelectorAll('button')].map((b) => text(b))).toEqual(['Keep the games', 'Delete the games too', 'Cancel']);
    expect(text(dialog())).toContain('You have 1 saved game with Grandma. Keep it? A kept game shows the name Grandma but is no longer linked to a contact.');
    await dlg({ games: 2 });
    expect(text(dialog())).toContain('You have 2 saved games with Grandma.');
  });
  it('the two choices weigh the same: the same element, no primary button among them', async () => {
    await dlg();
    const [keep, del] = [btn('Keep the games')!, btn('Delete the games too')!];
    expect(keep.className).toBe(del.className);
    expect(keep.classList.contains('ml-btn--primary')).toBe(false);
    expect(keep.parentElement).toBe(del.parentElement);
  });
  it('each answer calls its own callback once', async () => {
    const cb = { onKeep: vi.fn(), onDeleteGames: vi.fn(), onDelete: vi.fn(), onCancel: vi.fn() };
    await dlg(cb);
    await click(btn('Keep the games'));
    await click(btn('Delete the games too'));
    await click(btn('Cancel'));
    expect([cb.onKeep.mock.calls.length, cb.onDeleteGames.mock.calls.length, cb.onCancel.mock.calls.length, cb.onDelete.mock.calls.length]).toEqual([1, 1, 1, 0]);
  });
  it('without saved games: only the first sentences, [Delete] and [Cancel], and the focus is on Cancel (state 4.10)', async () => {
    const cb = { onDelete: vi.fn(), onKeep: vi.fn(), onDeleteGames: vi.fn() };
    await dlg({ games: 0, ...cb });
    expect(text(dialog())).not.toContain('saved games');
    expect([...dialog().querySelectorAll('button')].map((b) => text(b))).toEqual(['Delete', 'Cancel']);
    expect(document.activeElement).toBe(btn('Cancel'));
    await click(btn('Delete'));
    expect(cb.onDelete).toHaveBeenCalledTimes(1);
    expect(cb.onKeep).not.toHaveBeenCalled();
    expect(cb.onDeleteGames).not.toHaveBeenCalled();
  });
  it('during a game with this contact a line says that the game ends first (state 4.11), between the two paragraphs', async () => {
    await dlg({ runningGame: true });
    const paras = [...dialog().querySelectorAll('p, [role="note"]')].map((p) => text(p));
    const i = paras.findIndex((p) => p.startsWith('Your running game with Grandma ends first. Grandma sees that you left.'));
    expect(i).toBe(1);
    expect(paras[0]).toContain("This deletes Grandma's keys");
    expect(paras[2]).toContain('You have 3 saved games');
    await dlg({ runningGame: false });
    expect(text(dialog())).not.toContain('ends first');
  });
  it('Escape cancels', async () => {
    const onCancel = vi.fn();
    await dlg({ onCancel });
    await act(async () => void dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
  it('speaks German, with the plural of the games', async () => {
    i18n.setLanguage('de');
    await dlg({ games: 3 });
    expect(text(dialog())).toContain('Du hast 3 gespeicherte Spiele mit Grandma. Behalten?');
    expect([...dialog().querySelectorAll('button')].map((b) => text(b))).toEqual(['Spiele behalten', 'Spiele auch löschen', 'Abbrechen']);
    expect(text(document.getElementById(dialog().getAttribute('aria-labelledby')!))).toBe('Grandma löschen?');
  });
});
