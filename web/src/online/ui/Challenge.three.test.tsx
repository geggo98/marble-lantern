// @vitest-environment jsdom
// The challenge screen of the player who challenges two contacts, or one contact and the AI (UI spec docs/plans/2026-12-15-online-ui.spec.md, slice 7; help spec
// docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Seats and what the host decides", "Invitation with two guests" and the draft table "Three players": "Players: 2 · 3", "Seat [n]: You · [name] ·
// AI player", "[name] and [name] must be contacts of each other").
// Oracle: the help spec's rules for the seats ("the host's seat, and for each other seat either a contact or, in a game of three, the AI. At most one seat is the AI. Seat 0 moves first, then 1, then 2");
// `SeatChoice` and `challenge()` of `web/src/online/game/index.ts` ("exactly one `me`, one `contact`, and in a game of three the `ai` (0 to 4) on the third seat"); the strength names are those of the start dialog
// ("Beginner" to "Maximum", index 0 to 4, default 2 = "Standard": help spec, "Seats and what the host decides"); ADR 0007 rows S7 and S8 and "The host sends its address only to the two guests whom it
// chose. Its challenge screen shows W-IP or the line of S8 per guest".
// Contribution: new tests for the branches of `ChallengeDialog` that belong to `others`, the seat lists, the AI strength and the IP notice per guest.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { i18n } from '../../i18n/i18n';
import { onlineCatalogs } from '../i18n/index';
import { byText, click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import type { OnlineVariant } from '../game/types.ts';
import { startMoves } from './testing/start-moves';
import { ChallengeDialog } from './ChallengeDialog';
import type { ChallengeDialogProps } from './ChallengeDialog';

const V4: OnlineVariant = { jump: 'adjacent', rows: 4, camps: 'closed' };
const noop = (): void => undefined;
let m: Mounted;
beforeEach(() => {
  m = mount();
  i18n.setLanguage('en');
});
afterEach(async () => {
  await m.unmount();
  i18n.setLanguage('en');
});
const dialog = (): HTMLElement => document.querySelector<HTMLElement>('[role="dialog"]')!;
const button = (name: string | RegExp): HTMLButtonElement => byText(dialog(), 'button', name) as HTMLButtonElement;
const props = (extra: Partial<ChallengeDialogProps> = {}): ChallengeDialogProps => ({
  name: 'Grandma',
  contactId: 'g',
  others: [{ id: 'o', name: 'Office', ipMode: 'first' }],
  strip: <div />,
  start: [],
  initialVariant: V4,
  ipMode: 'first',
  pending: false,
  error: null,
  onSend: noop,
  onCancel: noop,
  onChangeIp: noop,
  ...extra,
});
const challenge = (extra: Partial<ChallengeDialogProps> = {}) => m.render(<ChallengeDialog {...props(extra)} />);
const players = (n: 2 | 3): HTMLInputElement => [...dialog().querySelectorAll<HTMLInputElement>('input[name="players"]')].find((r) => r.value === String(n))!;
const seatSelects = (): HTMLSelectElement[] => [...dialog().querySelectorAll<HTMLSelectElement>('select[data-seat]')];
const pick = (el: HTMLSelectElement, value: string): Promise<void> =>
  act(async () => {
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
const optionTexts = (el: HTMLSelectElement): string[] => [...el.options].map((o) => text(o));
const three = async (extra: Partial<ChallengeDialogProps> = {}): Promise<void> => {
  await challenge(extra);
  await click(players(3));
};

describe('the choice of the number of players (help spec: "Players: 2 · 3")', () => {
  it('a contact list with no other contact offers two players only: no "Players" choice', async () => {
    await challenge({ others: [] });
    expect(dialog().querySelector('input[name="players"]')).toBeNull();
    await challenge({ others: undefined as never });
    expect(dialog().querySelector('input[name="players"]')).toBeNull();
  });
  it('with another contact the choice stands first, starts on 2 and shows no seat list', async () => {
    await challenge();
    expect(text(dialog().querySelector('fieldset legend'))).toBe('Players');
    expect(players(2).checked).toBe(true);
    expect(players(3).checked).toBe(false);
    expect(seatSelects()).toHaveLength(0);
  });
  it('"3" shows three seat lists, "2" takes them away again', async () => {
    await three();
    expect(seatSelects()).toHaveLength(3);
    await click(players(2));
    expect(seatSelects()).toHaveLength(0);
  });
  it('a game of two sends the choice as before, without a list of seats', async () => {
    const onSend = vi.fn();
    await challenge({ onSend });
    await click(button('Send challenge'));
    expect(onSend).toHaveBeenCalledTimes(1);
    const choice = onSend.mock.calls[0]![0] as Record<string, unknown>;
    expect(choice.three).toBeUndefined();
    expect(choice).toMatchObject({ hostSeat: 0, hide: false });
  });
});

describe('the seats of a game of three', () => {
  it('starts as You, the contact that was tapped, and the other contact, each seat with its label "Seat 1" to "Seat 3"', async () => {
    await three();
    const sels = seatSelects();
    expect(sels.map((s) => text(dialog().querySelector(`label[for="${s.id}"]`)))).toEqual(['Seat 1', 'Seat 2', 'Seat 3']);
    expect(sels.map((s) => text(s.selectedOptions[0]))).toEqual(['You', 'Grandma', 'Office']);
    expect(optionTexts(sels[0]!)).toEqual(['You', 'Grandma', 'Office', 'AI player']);
  });
  it('says that the two contacts must be contacts of each other, and says it for two contacts only', async () => {
    await three();
    expect(byText(dialog(), 'p', 'Grandma and Office must be contacts of each other.')).not.toBeNull();
    await pick(seatSelects()[2]!, 'ai');
    expect(byText(dialog(), 'p', /must be contacts of each other/)).toBeNull();
  });
  it('"Send challenge" sends the seats in seat order, with the sender on seat 0, the tapped contact and the other one', async () => {
    const onSend = vi.fn();
    await three({ onSend });
    await click(button('Send challenge'));
    expect(onSend.mock.calls[0]![0]).toMatchObject({
      hostSeat: 0,
      three: { seats: [{ kind: 'me' }, { kind: 'contact', contactId: 'g' }, { kind: 'contact', contactId: 'o' }] },
    });
  });
  it('the order of the seats is the order of the lists: the sender on seat 1 makes the host seat 1, and seat 0 begins', async () => {
    const onSend = vi.fn();
    await three({ onSend });
    const [s0, s1] = seatSelects() as [HTMLSelectElement, HTMLSelectElement];
    await pick(s0, 'c:g');
    await pick(s1, 'me');
    await click(button('Send challenge'));
    expect(onSend.mock.calls[0]![0]).toMatchObject({
      hostSeat: 1,
      three: { seats: [{ kind: 'contact', contactId: 'g' }, { kind: 'me' }, { kind: 'contact', contactId: 'o' }] },
    });
  });
  it('the AI on the third seat: a list of strengths with "Standard" selected, no notice for it, and the strength goes out as its index 0 to 4', async () => {
    const onSend = vi.fn();
    await three({ onSend });
    await pick(seatSelects()[2]!, 'ai');
    const strength = dialog().querySelector<HTMLSelectElement>('select[data-strength]')!;
    expect(text(strength.selectedOptions[0])).toBe('Standard');
    expect(optionTexts(strength)).toEqual(['Beginner', 'Casual', 'Standard', 'Strong', 'Maximum']); // the names of the start dialog, `level_1` to `level_5` of web/src/ui/texts.ts
    expect(dialog().querySelectorAll('.ml-ol-ip__title')).toHaveLength(1); // only Grandma gets the address
    await click(button('Send challenge'));
    expect(onSend.mock.calls[0]![0]).toMatchObject({ three: { seats: [{ kind: 'me' }, { kind: 'contact', contactId: 'g' }, { kind: 'ai', strength: 2 }] } });
    await pick(strength, '4');
    await click(button('Send challenge'));
    expect(onSend.mock.calls[1]![0]).toMatchObject({ three: { seats: [{ kind: 'me' }, { kind: 'contact', contactId: 'g' }, { kind: 'ai', strength: 4 }] } });
  });
  it('the strength list has a label of its own; its text is still waiting for a writer, so the test reads the catalog', async () => {
    await three();
    await pick(seatSelects()[2]!, 'ai');
    const strength = dialog().querySelector<HTMLSelectElement>('select[data-strength]')!;
    expect(text(dialog().querySelector(`label[for="${strength.id}"]`))).toBe(onlineCatalogs.en['online.three.ai_strength']);
  });
  it('a seat list that cannot be sent (two "You", the tapped contact twice or missing, two AI players) shows the line that says so, and "Send challenge" does nothing', async () => {
    const onSend = vi.fn();
    await three({ onSend, others: [{ id: 'o', name: 'Office', ipMode: 'first' }, { id: 'c', name: 'Club', ipMode: 'first' }] });
    const why = onlineCatalogs.en['online.three.seats_incomplete'];
    const invalid = async (seat: number, value: string, reset: string): Promise<void> => {
      await pick(seatSelects()[seat]!, value);
      expect(byText(dialog(), 'p', why), `${seat}=${value}`).not.toBeNull();
      expect(button('Send challenge').getAttribute('aria-disabled')).toBe('true');
      await click(button('Send challenge'));
      expect(onSend).not.toHaveBeenCalled();
      await pick(seatSelects()[seat]!, reset);
      expect(byText(dialog(), 'p', why)).toBeNull();
    };
    await invalid(2, 'me', 'c:o'); // two "You"
    await invalid(1, 'c:o', 'c:g'); // the tapped contact missing and Office twice
    await invalid(2, 'c:g', 'c:o'); // the tapped contact twice
    await pick(seatSelects()[1]!, 'ai');
    await pick(seatSelects()[2]!, 'ai'); // the tapped contact missing and two AI players
    expect(byText(dialog(), 'p', why)).not.toBeNull();
  });
  it('seats without "You" (AI, Grandma, AI) and seats without the tapped contact (You, Office, AI) are refused', async () => {
    const onSend = vi.fn();
    await three({ onSend, others: [{ id: 'o', name: 'Office', ipMode: 'first' }] });
    await pick(seatSelects()[0]!, 'ai');
    await pick(seatSelects()[2]!, 'ai'); // seats: AI, Grandma, AI: no "You"
    await click(button('Send challenge'));
    expect(onSend).not.toHaveBeenCalled();
    await pick(seatSelects()[0]!, 'me');
    await pick(seatSelects()[1]!, 'c:o'); // seats: You, Office, AI: the contact that was tapped is not among them
    expect(button('Send challenge').getAttribute('aria-disabled')).toBe('true');
    await click(button('Send challenge'));
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe('the IP notice of each guest (ADR 0007, S7 and S8; help spec, "The host sends its address only to the two guests whom it chose")', () => {
  it('two contacts: one notice with its own box for each, and the boxes go out by contact', async () => {
    const onSend = vi.fn();
    await three({ onSend });
    const titles = [...dialog().querySelectorAll('.ml-ol-ip__title')].map((e) => text(e));
    expect(titles).toEqual(['Your IP address in games with Grandma', 'Your IP address in games with Office']);
    const boxes = [...dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(new Set(boxes.map((b) => b.id)).size).toBe(2);
    await click(boxes[1]!);
    await click(button('Send challenge'));
    expect(onSend.mock.calls[0]![0]).toMatchObject({ hide: false, three: { hide: { g: false, o: true } } });
  });
  it('a stored choice of the other contact shows its line, with "Change" for that contact', async () => {
    const onChangeIpFor = vi.fn();
    await three({ others: [{ id: 'o', name: 'Office', ipMode: 'hidden' }], onChangeIpFor });
    expect(text(dialog().querySelectorAll('.ml-ol-line > span')[0])).toBe('Hidden: through a Cloudflare server');
    await click(dialog().querySelector('.ml-ol-line .ml-ol-linkbtn'));
    expect(onChangeIpFor).toHaveBeenCalledWith('o');
  });
  it('when the sender moves a contact to another seat the notice follows the contact, not the seat', async () => {
    await three();
    const [, s1, s2] = seatSelects() as [HTMLSelectElement, HTMLSelectElement, HTMLSelectElement];
    await pick(s1, 'c:o');
    await pick(s2, 'c:g');
    const titles = [...dialog().querySelectorAll('.ml-ol-ip__title')].map((e) => text(e));
    expect(titles).toEqual(['Your IP address in games with Grandma', 'Your IP address in games with Office']);
  });
});

describe('a game of three that continues a position (owner decision R5)', () => {
  it('shows the board of the start position for three players, hides the side choice of two, and goes out as three seats with the start position', async () => {
    const onSend = vi.fn();
    const start = startMoves(6, { jump: 'adjacent', rows: 4, camps: 'closed' }, 3);
    await challenge({ onSend, start, startPlayers: 3 });
    expect(dialog().querySelector('input[name="players"]')).toBeNull(); // the position has three players, and a continued game keeps them
    expect(seatSelects()).toHaveLength(3);
    expect(dialog().querySelector('figure[role="img"]')).not.toBeNull();
    expect(dialog().querySelector('input[name="side"]')).toBeNull();
    await click(button('Send challenge'));
    expect(onSend.mock.calls[0]![0]).toMatchObject({ three: { seats: [{ kind: 'me' }, { kind: 'contact', contactId: 'g' }, { kind: 'contact', contactId: 'o' }] } });
  });
});

describe('a continued game of two players keeps two (the position decides the count)', () => {
  it('offers no choice of players and no seat list, and sends no `three`', async () => {
    const onSend = vi.fn();
    await challenge({ onSend, start: startMoves(4, V4) });
    expect(dialog().querySelector('input[name="players"]')).toBeNull();
    expect(seatSelects()).toHaveLength(0);
    await click(button('Send challenge'));
    expect((onSend.mock.calls[0]![0] as Record<string, unknown>).three).toBeUndefined();
  });
  it('a three-player position with no other contact still has three seats: the AI takes the third', async () => {
    await challenge({ others: [], start: startMoves(6, V4, 3), startPlayers: 3 });
    expect(seatSelects().map((s) => text(s.selectedOptions[0]))).toEqual(['You', 'Grandma', 'AI player']);
  });
});

describe('the seats of a restart (help spec, "Restarting a desynced game": the AI takes the seat of the link on which the violation was found)', () => {
  const others2 = [{ id: 'o', name: 'Office', ipMode: 'first' as const }, { id: 'c', name: 'Club', ipMode: 'first' as const }];
  it('a restart that names the seats starts the lists on them, with the strength of the AI', async () => {
    const onSend = vi.fn();
    await challenge({ onSend, others: others2, start: startMoves(6, V4, 3), startPlayers: 3, initialSeats: [{ kind: 'contact', contactId: 'g' }, { kind: 'me' }, { kind: 'ai', strength: 3 }] });
    expect(seatSelects().map((s) => text(s.selectedOptions[0]))).toEqual(['Grandma', 'You', 'AI player']);
    expect(dialog().querySelector<HTMLSelectElement>('select[data-strength]')!.value).toBe('3');
    await click(button('Send challenge'));
    expect(onSend.mock.calls[0]![0]).toMatchObject({ hostSeat: 1, three: { seats: [{ kind: 'contact', contactId: 'g' }, { kind: 'me' }, { kind: 'ai', strength: 3 }] } });
  });
  it('seats that do not include the contact that was tapped are not used: the lists start as for any challenge', async () => {
    await challenge({ others: others2, start: startMoves(6, V4, 3), startPlayers: 3, initialSeats: [{ kind: 'me' }, { kind: 'contact', contactId: 'o' }, { kind: 'contact', contactId: 'c' }] });
    expect(seatSelects().map((s) => text(s.selectedOptions[0]))).toEqual(['You', 'Grandma', 'Office']);
  });
  it('seats of a game of two are not used for a position of three, and seats that name a contact that is gone are not used', async () => {
    await challenge({ others: others2, start: startMoves(6, V4, 3), startPlayers: 3, initialSeats: [{ kind: 'me' }, { kind: 'contact', contactId: 'g' }] });
    expect(seatSelects().map((s) => text(s.selectedOptions[0]))).toEqual(['You', 'Grandma', 'Office']);
    // a fresh dialog: the same element at the same place would keep the state of the one before
    await m.render(<ChallengeDialog key="gone" {...props({ others: others2, start: startMoves(6, V4, 3), startPlayers: 3, initialSeats: [{ kind: 'me' }, { kind: 'contact', contactId: 'g' }, { kind: 'contact', contactId: 'gone' }] })} />);
    expect(seatSelects().map((s) => text(s.selectedOptions[0]))).toEqual(['You', 'Grandma', 'Office']);
  });
});

describe('in German', () => {
  it('the labels are the draft texts, with the final wording of the writer review of 2026-12-18 (UI spec, "Final texts of slice 7")', async () => {
    i18n.setLanguage('de');
    await three();
    expect(text(dialog().querySelector('fieldset legend'))).toBe('Spieler');
    expect(seatSelects().map((s) => text(dialog().querySelector(`label[for="${s.id}"]`)))).toEqual(['Platz 1', 'Platz 2', 'Platz 3']);
    expect(optionTexts(seatSelects()[0]!)).toEqual(['Du', 'Grandma', 'Office', 'KI-Spieler']);
    expect(byText(dialog(), 'p', 'Grandma und Office müssen untereinander Kontakte sein.')).not.toBeNull();
  });
});
