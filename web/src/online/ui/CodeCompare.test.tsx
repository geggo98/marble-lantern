// @vitest-environment jsdom
// The code comparison of slice 2 (UI spec, flow 6: states 6.1 to 6.14; "Results of `enterCode()`"; criteria 23 and 83).
// Oracle: ADR 0006, "What the SAS screen says" (texts C1 to C11 and the rules "Controls and markup": the own code unmasked, grouped 3 + 3, not selectable, no copy or share control; the field is
// `type="text"`, `inputmode="numeric"`, `autocomplete="off"`; the page sets `format-detection` `telephone=no`; C4 appears only in a browser tab, not in the installed app; the screen never shows
// the expected code); the spec's table "Results of `enterCode()`" (one state per value; the text comes from `PairingView.text` where both exist); criterion 23; the gallery (`sas_screen()`,
// `flow6()`) for the layout and the words that no ADR holds. The tries of 6.7 and 6.8 are "2 tries left" and "1 try left" in the gallery.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { byText, click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import type { EntryOutcome } from '../contacts/pairing-runner.ts';
import { CodeCompare } from './CodeCompare';
import type { CodeCompareProps } from './CodeCompare';
import { PairingDone } from './PairingDone';
import { PairingEnded } from './PairingEnded';
import { ReplaceContactDialog } from './ReplaceContactDialog';
import { WaitingForInviter } from './WaitingForInviter';

const DEADLINE = Date.UTC(2026, 11, 18, 9, 10); // Friday
const NOW = Date.UTC(2026, 11, 16, 10, 0);
let m: Mounted;
beforeEach(() => {
  m = mount();
  i18n.setLanguage('en');
});
afterEach(async () => {
  await m.unmount();
  i18n.setLanguage('en');
  document.head.querySelectorAll('meta[name="format-detection"]').forEach((e) => e.remove());
});
const noop = (): void => undefined;
const view = (extra: Partial<CodeCompareProps['view']> = {}): CodeCompareProps['view'] => ({
  side: 'inviter', name: 'Grandma', phase: 'comparing', code: '482913', acceptsEntries: true, triesLeft: 3, deadline: DEADLINE, ...extra,
});
const props = (extra: Partial<CodeCompareProps> = {}): CodeCompareProps => ({
  view: view(), strip: <section data-testid="strip" />, standalone: false, now: NOW, timeZone: 'UTC', onEnter: async () => 'wrong', onCancel: noop, onAnnounce: noop, ...extra,
});
const screen = (extra: Partial<CodeCompareProps> = {}) => m.render(<CodeCompare {...props(extra)} />);
const field = (): HTMLInputElement => m.host.querySelector<HTMLInputElement>('input')!;
const type = (v: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), v);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
const check = () => click(byText(m.host, 'button', 'Check'));

describe('the screen of the inviter (state 6.1; texts C1, C2, C3, C5)', () => {
  it('shows who, the own code, the channel line, the address check, the field and the tries, in the reading order of the ADR', async () => {
    await screen();
    expect(text(m.host.querySelector('h1'))).toBe('Add Grandma');
    const order = ['Compare codes with Grandma.', 'Your code: read it to Grandma digit by digit.', 'Do this in person, on a voice or video call', 'Ask Grandma to read out the web address', "Code on Grandma's device:"];
    const body = text(m.host.querySelector('.ml-ol-sas'));
    let at = -1;
    for (const part of order) {
      const i = body.indexOf(part);
      expect(i, part).toBeGreaterThan(at);
      at = i;
    }
    expect(body).toContain('It must be <app origin>. If it is different, cancel. If Grandma opened the invite in the installed app, there is no address to read.');
    expect(body).toContain('Never in that same chat.');
    expect(text(m.host.querySelector('.ml-ol-tries'))).toBe('3 tries left');
    expect(text(m.host)).toContain('Compare the codes before Friday, 09:10.');
    expect(m.host.querySelector('[data-testid="strip"]')).not.toBeNull();
  });
  it('shows the own code in two groups of three, each digit once, not as a number, and with the digits spelled out for a screen reader', async () => {
    await screen();
    const groups = [...m.host.querySelectorAll('.ml-ol-code__digits [aria-hidden="true"]')].map((g) => text(g));
    expect(groups).toEqual(['482', '913']);
    expect(text(m.host.querySelector('.ml-ol-code__digits .ml-visually-hidden'))).toBe('4 8 2 9 1 3');
  });
  it('has no copy, share or send control for the own code, and the own code is in no field', async () => {
    await screen();
    const labels = [...m.host.querySelectorAll('button')].map((b) => text(b));
    expect(labels.filter((l) => /copy|share|send|kopier|teil/i.test(l))).toEqual([]);
    expect(field().value).toBe('');
    expect(m.host.querySelectorAll('input').length).toBe(1);
    expect(m.host.querySelector('textarea')).toBeNull();
  });
  it('the field is a text field with inputmode numeric and autocomplete off, never a one-time code, and is described by C2 and the tries', async () => {
    await screen();
    expect(field().type).toBe('text');
    expect(field().getAttribute('inputmode')).toBe('numeric');
    expect(field().getAttribute('autocomplete')).toBe('off');
    expect(field().getAttribute('autocomplete')).not.toBe('one-time-code');
    const ids = field().getAttribute('aria-describedby')!.split(' ');
    const described = ids.map((id) => text(document.getElementById(id)));
    expect(described[0]).toContain('Do this in person, on a voice or video call');
    expect(described.join(' ')).toContain('3 tries left');
  });
  it('sets format-detection telephone=no while it is shown, and removes it again', async () => {
    await screen();
    const meta = document.head.querySelector('meta[name="format-detection"]');
    expect(meta?.getAttribute('content')).toBe('telephone=no');
    await m.render(<div />);
    expect(document.head.querySelector('meta[name="format-detection"]')).toBeNull();
  });
  it('"Why compare codes?" is closed at first and holds C5 and the reason (state 6.4)', async () => {
    await screen();
    const why = m.host.querySelector('details')!;
    expect(why.open).toBe(false);
    expect(text(why.querySelector('summary'))).toBe('Why compare codes?');
    expect(text(why)).toContain('The codes are not secret. Anyone may hear them.');
    expect(text(why)).toContain('Each device checks a code that came from the other person, not through the internet.');
  });
  it('"Cancel adding" calls back', async () => {
    const onCancel = vi.fn();
    await screen({ onCancel });
    await click(byText(m.host, 'button', 'Cancel adding'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('the screen of the invitee (state 6.2; text C4)', () => {
  it('in a browser tab it asks to check the address (C4) and does not ask the address of the other side (C3)', async () => {
    await screen({ view: view({ side: 'invitee', code: '706251' }) });
    expect(text(m.host)).toContain('This page must come from <app origin>. Check the address at the top of your browser.');
    expect(text(m.host)).not.toContain('Ask Grandma to read out the web address');
    expect([...m.host.querySelectorAll('.ml-ol-code__digits [aria-hidden="true"]')].map((g) => text(g))).toEqual(['706', '251']);
  });
  it('in the installed app C4 is missing (there is no address bar), and so is C3', async () => {
    await screen({ view: view({ side: 'invitee' }), standalone: true });
    expect(text(m.host)).not.toContain('This page must come from');
    expect(text(m.host)).not.toContain('read out the web address');
  });
  it('the inviter in the installed app still reads C3 (the text itself says there is no address to read there)', async () => {
    await screen({ standalone: true });
    expect(text(m.host)).toContain('Ask Grandma to read out the web address');
  });
});

describe('what each entry shows (criterion 83; the table "Results of `enterCode()`")', () => {
  it('the check passes what the player typed to `onEnter`, untouched (the runner ignores the space)', async () => {
    const onEnter = vi.fn<(typed: string) => Promise<EntryOutcome>>(async () => 'wrong');
    await screen({ onEnter });
    await type('706 215');
    await check();
    expect(onEnter).toHaveBeenCalledExactlyOnceWith('706 215');
  });
  it('the Enter key in the field checks as well', async () => {
    const onEnter = vi.fn(async () => 'wrong' as EntryOutcome);
    await screen({ onEnter });
    await type('706215');
    await act(async () => void field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(onEnter).toHaveBeenCalledTimes(1);
  });
  // Review finding 3 (UI slice 2), criterion 67: `role="alert"` occurs only in 5.6 and 6.6 to 6.9. State 6.5 (own code, C6) and the note `not-yet` are no entries of that list: they stand in the
  // page and the announcer speaks them (UI spec, "Accessibility", rule 3).
  it('own (C6): the text of the view, in no alert but told to the announcer, the field keeps the entry, the dots stay at three', async () => {
    const onAnnounce = vi.fn();
    await screen({ view: view({ text: 'C6' }), onAnnounce });
    expect(m.host.querySelector('[role="alert"]')).toBeNull();
    expect(text(m.host.querySelector('.ml-ol-msg--bad'))).toBe("That is the code on your screen. Type the code that Grandma's device shows.");
    expect(onAnnounce).toHaveBeenCalledExactlyOnceWith("That is the code on your screen. Type the code that Grandma's device shows.");
    expect(text(m.host.querySelector('.ml-ol-tries'))).toBe('3 tries left');
  });
  it('wrong (C7): "2 tries left", then "1 try left", in the right form, with the dots', async () => {
    await screen({ view: view({ text: 'C7', triesLeft: 2 }) });
    expect(text(m.host.querySelector('[role="alert"]'))).toContain('This code does not match. Ask Grandma to read their code again, digit by digit, and type it once more.');
    expect(text(m.host.querySelector('[role="alert"]'))).toContain('someone may have changed the invite. 2 tries left.');
    expect(m.host.querySelectorAll('.ml-ol-tries__dots i[data-left]').length).toBe(2);
    expect(text(m.host.querySelector('.ml-ol-tries'))).toBe('2 tries left');
    await screen({ view: view({ text: 'C7', triesLeft: 1 }) });
    expect(text(m.host.querySelector('[role="alert"]'))).toContain('someone may have changed the invite. 1 try left.');
    expect(text(m.host.querySelector('.ml-ol-tries'))).toBe('1 try left');
    expect(m.host.querySelectorAll('.ml-ol-tries__dots i[data-left]').length).toBe(1);
  });
  it('wrong in German: "Noch 2 Versuche" and "Noch 1 Versuch"', async () => {
    i18n.setLanguage('de');
    await screen({ view: view({ text: 'C7', triesLeft: 2 }) });
    expect(text(m.host.querySelector('.ml-ol-tries'))).toBe('Noch 2 Versuche');
    await screen({ view: view({ text: 'C7', triesLeft: 1 }) });
    expect(text(m.host.querySelector('.ml-ol-tries'))).toBe('Noch 1 Versuch');
    expect(text(m.host.querySelector('[role="alert"]'))).toContain('Noch 1 Versuch.');
  });
  it('format: "Type the six digits of the code." in an alert after the result, the field marked invalid; typing again clears it', async () => {
    await screen({ onEnter: async () => 'format' });
    await type('70625');
    await check();
    expect(text(m.host.querySelector('[role="alert"]'))).toBe('Type the six digits of the code.');
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(field().value).toBe('70625');
    expect(text(m.host.querySelector('.ml-ol-tries'))).toBe('3 tries left');
    await type('706251');
    expect(m.host.querySelector('[role="alert"]')).toBeNull();
  });
  it('not-yet: the typed code stays, the note says the device is not ready (no alert; the announcer is told), and the field is not cleared', async () => {
    const onAnnounce = vi.fn();
    await screen({ onEnter: async () => 'not-yet', onAnnounce });
    await type('706251');
    await check();
    expect(m.host.querySelector('[role="alert"]')).toBeNull();
    expect(text(m.host.querySelector('.ml-ol-msg--bad'))).toBe('Your device is not ready to check the code yet. Wait a moment, then tap “Check” again.');
    expect(onAnnounce).toHaveBeenCalledExactlyOnceWith('Your device is not ready to check the code yet. Wait a moment, then tap “Check” again.');
    expect(field().value).toBe('706251');
  });
  it('match, waiting for the other device (C9): the text, in no alert, the field and "Check" accept nothing more; the announcer is told once', async () => {
    const onAnnounce = vi.fn();
    await screen({ view: view({ text: 'C9', acceptsEntries: false, triesLeft: undefined }), onAnnounce });
    expect(text(m.host.querySelector('.ml-ol-msg--good'))).toBe("Code correct. Waiting for Grandma's device. Stay in contact with Grandma and keep this screen open until both devices show “Contact added”.");
    expect(m.host.querySelector('[role="alert"]')).toBeNull();
    expect(field().disabled).toBe(true);
    expect(byText(m.host, 'button', 'Check')!.getAttribute('aria-disabled')).toBe('true');
    expect(m.host.querySelector('.ml-ol-tries')).toBeNull();
    expect(onAnnounce).toHaveBeenCalledExactlyOnceWith("Code correct. Waiting for Grandma's device. Stay in contact with Grandma and keep this screen open until both devices show “Contact added”.");
    await screen({ view: view({ text: 'C9', acceptsEntries: false, triesLeft: undefined }), onAnnounce });
    expect(onAnnounce).toHaveBeenCalledTimes(1);
  });
  it('the field of an inviter that has not accepted the confirmation yet is disabled and keeps what is typed; a tap on "Check" asks nothing (state `not-yet`)', async () => {
    const onEnter = vi.fn(async () => 'wrong' as EntryOutcome);
    await screen({ view: view({ acceptsEntries: false }), onEnter });
    expect(field().disabled).toBe(true);
    await click(byText(m.host, 'button', 'Check'));
    expect(onEnter).not.toHaveBeenCalled();
  });
  it('the German text carries the possessive of the German rule ("Omas Gerät")', async () => {
    i18n.setLanguage('de');
    await screen({ view: view({ name: 'Oma', text: 'C6' }) });
    expect(text(m.host.querySelector('.ml-ol-msg--bad'))).toContain('Tippe den Code ein, den Omas Gerät zeigt.');
    expect(text(m.host.querySelector('label'))).toBe('Code auf Omas Gerät:');
  });
  it('an alert stands only where the spec lists one: the form errors; a good message is no alert', async () => {
    await screen();
    expect(m.host.querySelector('[role="alert"]')).toBeNull();
    expect(m.host.querySelector('[role="status"]')).toBeNull(); // the page has one status region, the announcer of the container
  });
});

describe('the other screens of the pairing', () => {
  it('waiting for the inviter (6.3): the line with the name, the explanation with the deadline, and "Cancel adding"; no code and no field', async () => {
    const onCancel = vi.fn();
    await m.render(<WaitingForInviter name="Grandma" deadline={DEADLINE} now={NOW} timeZone="UTC" strip={null} onCancel={onCancel} />);
    expect(text(m.host)).toContain("Waiting for Grandma's device …");
    expect(text(m.host)).toContain('Grandma has to confirm your answer first. Then both devices show a code. Keep this screen open or come back later; the pairing waits in the lobby until Friday, 09:10.');
    expect(m.host.querySelector('input')).toBeNull();
    await click(byText(m.host, 'button', 'Cancel adding'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
  it('contact added (6.11, C10): the text, the new contact in a row, and the way back', async () => {
    const onBack = vi.fn();
    await m.render(<PairingDone name="Grandma" presenceKind="online" strip={null} onBack={onBack} />);
    expect(text(m.host.querySelector('.ml-ol-msg--good'))).toBe('Contact added.');
    expect(text(m.host.querySelector('.ml-ol-item'))).toContain('Grandma');
    expect(text(m.host.querySelector('.ml-ol-presence'))).toBe('Online');
    expect(m.host.textContent).not.toMatch(/verified|geprüft/i); // no "verified" badge (owner decision 4)
    await click(byText(m.host, 'button', 'Back to the lobby'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
  it('ended after three wrong codes (6.9, C8) and every other end (6.13, C11): their own texts, "Make a new invite" first, and the way back', async () => {
    const cb = { onNewInvite: vi.fn(), onBack: vi.fn() };
    await m.render(<PairingEnded name="Grandma" reason="C8" strip={null} {...cb} />);
    expect(text(m.host.querySelector('[role="alert"]'))).toBe('The codes did not match, so no contact was added. Someone may have changed the invite. Make a new invite and show it as a QR code in person, or send it in another app than before.');
    const buttons = [...m.host.querySelectorAll('button')].map((b) => text(b));
    expect(buttons).toEqual(['Make a new invite', 'Back to the lobby']);
    expect(byText(m.host, 'button', 'Make a new invite')!.classList.contains('ml-btn--primary')).toBe(true);
    await click(byText(m.host, 'button', 'Make a new invite'));
    await click(byText(m.host, 'button', 'Back to the lobby'));
    expect([cb.onNewInvite.mock.calls.length, cb.onBack.mock.calls.length]).toEqual([1, 1]);
    await m.render(<PairingEnded name="Grandma" reason="C11" strip={null} {...cb} />);
    expect(m.host.querySelector('[role="alert"]')).toBeNull(); // criterion 67: 6.13 is no alert
    expect(text(m.host.querySelector('.ml-ol-msg--bad'))).toBe('Pairing failed.');
  });
  it('replace an existing contact (6.12): names the old contact, and the answers weigh the same; "Keep old contact" is the one with the focus and ends the pairing', async () => {
    const cb = { onReplace: vi.fn(), onKeep: vi.fn() };
    await m.render(<ReplaceContactDialog newName="Grandma" oldName="Gran" {...cb} />);
    const dlg = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(text(document.getElementById(dlg.getAttribute('aria-labelledby')!))).toBe('Replace the contact “Gran”?');
    expect(text(dlg)).toContain("You already have a contact for this person's device: Gran. Replace it with Grandma? Your settings for Gran stay.");
    expect(text(dlg)).toContain('If you keep the old contact, this pairing ends.');
    const [a, b] = [byText(dlg, 'button', 'Replace contact')!, byText(dlg, 'button', 'Keep old contact')!];
    expect(a.className).toBe(b.className);
    expect(document.activeElement).toBe(b);
    await click(a);
    await click(b);
    expect([cb.onReplace.mock.calls.length, cb.onKeep.mock.calls.length]).toEqual([1, 1]);
  });
});
