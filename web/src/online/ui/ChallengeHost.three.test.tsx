// @vitest-environment jsdom
// The container of the challenge screens for games of three people (UI spec docs/plans/2026-12-15-online-ui.spec.md, slice 7 and "The online game on the play screen", rule 8; help spec
// docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Invitation with two guests", rules 3 and 4, and "The IP address in a game of three people"; ADR 0007, rows S7 and S8).
// Oracle: ADR 0007 row S7 ("When the player sends or accepts the challenge, the app stores the choice for this contact"): in a game of three the player accepts for both contacts, so the choice of each
// is stored; the help spec's rule 3: a blocked prompt sends nothing by itself, so "Accept" answers nothing; the view's `incoming[].third` names the co-guest by `contactId` and `name`.
// The fake game is a scripted `OnlineGames` (as in ChallengeHost.test.tsx); it decides nothing.
// Contribution: new tests for the branches of `ChallengeHost` that read `incoming.third` and `incoming.blocked`.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { byText, click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import type { OnlineGames } from '../game/index.ts';
import type { GameView, OnlineGamesView, OnlineVariant } from '../game/types.ts';
import { onlineCatalogs } from '../i18n/index';
import { startMoves } from './testing/start-moves';
import { clearDismissed } from './dismissed-cards';
import { ChallengeHost } from './ChallengeHost';
import type { ChallengeHostProps } from './ChallengeHost';

const V5: OnlineVariant = { jump: 'adjacent', rows: 5, camps: 'closed' };
const NOW = Date.UTC(2026, 11, 16, 10, 0, 0);
const GRANDMA = { id: 'g', name: 'Grandma', ipChoice: null } as const;
const OFFICE = { id: 'o', name: 'Office', ipChoice: null } as const;
const CLUB = { id: 'c', name: 'Club', ipChoice: 'direct' } as const;

class FakeGames {
  v: OnlineGamesView = { active: true, connection: { kind: 'online' }, incoming: [], game: null, suspended: [] };
  listeners = new Set<(v: OnlineGamesView) => void>();
  answer = vi.fn<OnlineGames['answer']>(async () => undefined);
  challenge = vi.fn<OnlineGames['challenge']>(async () => 'sent');
  cancelChallenge = vi.fn<OnlineGames['cancelChallenge']>();
  aiOffer = vi.fn<OnlineGames['aiOffer']>(() => null);
  view = (): OnlineGamesView => this.v;
  subscribe = (l: (v: OnlineGamesView) => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  set(v: Partial<OnlineGamesView>): Promise<void> {
    this.v = { ...this.v, ...v };
    return act(async () => void [...this.listeners].forEach((l) => l(this.v)));
  }
}
const entry = (extra: Record<string, unknown> = {}) => ({
  contactId: 'g', gameId: 'in-3', variant: V5, players: 3 as const, hostSeat: 0 as const, seat: 1 as const, third: { kind: 'person' as const, contactId: 'o', name: 'Office' }, blocked: null,
  kind: 'new' as const, start: [] as number[], arrivedAt: NOW, answerBy: NOW + 120_000, ...extra,
});

let m: Mounted;
let fake: FakeGames;
let store: { setContactSettings: ReturnType<typeof vi.fn<(id: string, patch: { ipChoice: 'direct' | 'hidden' }) => Promise<void>>> };
let changed: [string, string][];
let announced: string[];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date(NOW));
  m = mount();
  i18n.setLanguage('en');
  fake = new FakeGames();
  store = { setContactSettings: vi.fn(async () => undefined) };
  changed = [];
  announced = [];
});
afterEach(async () => {
  clearDismissed();
  await m.unmount();
  i18n.setLanguage('en');
  vi.useRealTimers();
});
const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (name: string | RegExp): HTMLButtonElement => byText(dialog()!, 'button', name) as HTMLButtonElement;
const host = (extra: Partial<ChallengeHostProps> = {}) =>
  m.render(
    <ChallengeHost
      games={fake as unknown as OnlineGames}
      store={store}
      contacts={[GRANDMA, OFFICE]}
      globalHideIp={false}
      challengeTo={null}
      onChallengeClosed={() => undefined}
      onChallengeFor={() => undefined}
      strip={<div />}
      showIncoming
      onAnnounce={(x) => announced.push(x)}
      onChangeIp={(id, mode) => void changed.push([id, mode])}
      initialVariant={V5}
      {...extra}
    />,
  );
const pick = (el: HTMLSelectElement, value: string): Promise<void> =>
  act(async () => {
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
const seatSelects = (): HTMLSelectElement[] => [...dialog()!.querySelectorAll<HTMLSelectElement>('select[data-seat]')];
const settle = (): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

describe('an incoming challenge of three people (slice 7: the co-guest is named before Accept)', () => {
  it('shows the challenger and the co-guest from the contact list, and "Accept" stores the choice of both contacts before it answers true', async () => {
    const order: string[] = [];
    store.setContactSettings.mockImplementation(async (id, p) => void order.push(`store ${id} ${p.ipChoice}`));
    fake.answer.mockImplementation(async (id, a) => void order.push(`answer ${id} ${a}`));
    await host();
    await fake.set({ incoming: [entry()] });
    expect(text(byText(dialog()!, 'p', /^Grandma challenges you to a game of three/))).toBe('Grandma challenges you to a game of three with Office. Grandma begins. The challenge ends in 120 seconds.');
    const boxes = [...dialog()!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes).toHaveLength(2);
    await click(boxes[1]!); // hide from the co-guest only
    await click(button('Accept'));
    await settle();
    expect(order).toEqual(['store g direct', 'store o hidden', 'answer g true']);
  });
  it('a co-guest with a stored choice shows its line and writes nothing; "Change" asks for the page of that contact, not the challenger\'s', async () => {
    await host({ contacts: [GRANDMA, CLUB] });
    await fake.set({ incoming: [entry({ third: { kind: 'person', contactId: 'c', name: 'Club' } })] });
    expect(text(dialog()!.querySelector('.ml-ol-line'))).toContain('Direct: Club sees your IP address');
    await click(dialog()!.querySelector('.ml-ol-line .ml-ol-linkbtn'));
    expect(changed).toEqual([['c', 'direct']]);
    await click(button('Accept'));
    await settle();
    expect(store.setContactSettings).toHaveBeenCalledTimes(1); // the challenger's first choice only
    expect(store.setContactSettings).toHaveBeenCalledWith('g', { ipChoice: 'direct' });
  });
  it('a co-guest who is no contact of this player: the view says so, "Accept" answers nothing and stores nothing, "Decline" answers false', async () => {
    await host();
    await fake.set({ incoming: [entry({ third: { kind: 'person', contactId: 'zz', name: null }, blocked: 'not-a-contact' })] });
    expect(text(dialog()!)).toContain('You do not have the other player as a contact, so this game cannot connect.');
    await click(button('Accept'));
    await settle();
    expect(fake.answer).not.toHaveBeenCalled();
    expect(store.setContactSettings).not.toHaveBeenCalled();
    await click(button('Decline'));
    await settle();
    expect(fake.answer).toHaveBeenLastCalledWith('g', false);
  });
  it('a co-guest from whom this side hides its presence: the line names the co-guest', async () => {
    await host();
    await fake.set({ incoming: [entry({ blocked: 'hidden' })] });
    expect(text(dialog()!)).toContain('You hide your presence from Office, so this game cannot connect.');
    await click(button('Accept'));
    await settle();
    expect(fake.answer).not.toHaveBeenCalled();
  });
  it('the AI on the third seat: one notice, and accepting stores the challenger\'s choice only', async () => {
    await host();
    await fake.set({ incoming: [entry({ third: { kind: 'ai', strength: 2 } })] });
    expect(text(byText(dialog()!, 'p', /^Grandma challenges you to a game of three/))).toContain('with the AI player (Standard)');
    await click(button('Accept'));
    await settle();
    expect(store.setContactSettings.mock.calls).toEqual([['g', { ipChoice: 'direct' }]]);
    expect(fake.answer).toHaveBeenLastCalledWith('g', true);
  });
  it('the seat of the receiver and of the host decide who begins: the receiver on seat 2 behind a host on seat 1 names the co-guest on seat 0', async () => {
    await host();
    await fake.set({ incoming: [entry({ seat: 2, hostSeat: 1 })] });
    expect(text(byText(dialog()!, 'p', /^Grandma challenges you to a game of three/))).toBe('Grandma challenges you to a game of three with Office. Office begins. The challenge ends in 120 seconds.');
  });
});

describe('sending a challenge of three people (slice 7)', () => {
  const players3 = (): HTMLInputElement => [...dialog()!.querySelectorAll<HTMLInputElement>('input[name="players"]')].find((r) => r.value === '3')!;
  it('stores the choice of each guest, then challenges with the seats in the order of the lists', async () => {
    const order: string[] = [];
    store.setContactSettings.mockImplementation(async (id, p) => void order.push(`store ${id} ${p.ipChoice}`));
    fake.challenge.mockImplementation(async () => (order.push('challenge'), 'sent'));
    await host({ challengeTo: 'g' });
    await click(players3());
    const boxes = [...dialog()!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    await click(boxes[0]!); // hide from Grandma
    await click(button('Send challenge'));
    await settle();
    expect(order).toEqual(['store g hidden', 'store o direct', 'challenge']);
    expect(fake.challenge).toHaveBeenLastCalledWith({ variant: V5, seats: [{ kind: 'me' }, { kind: 'contact', contactId: 'g' }, { kind: 'contact', contactId: 'o' }], start: [] });
  });
  it('a contact with a stored choice is not written again; the AI seat writes nothing for itself', async () => {
    await host({ challengeTo: 'g', contacts: [GRANDMA, CLUB] });
    await click(players3());
    await pick(seatSelects()[2]!, 'ai');
    await click(button('Send challenge'));
    await settle();
    expect(store.setContactSettings.mock.calls).toEqual([['g', { ipChoice: 'direct' }]]);
    expect(fake.challenge).toHaveBeenLastCalledWith({ variant: V5, seats: [{ kind: 'me' }, { kind: 'contact', contactId: 'g' }, { kind: 'ai', strength: 2 }], start: [] });
  });
  it('the global setting shows no notice for either guest and writes nothing', async () => {
    await host({ challengeTo: 'g', globalHideIp: true });
    await click(players3());
    expect(dialog()!.querySelector('input[type="checkbox"]')).toBeNull();
    await click(button('Send challenge'));
    await settle();
    expect(store.setContactSettings).not.toHaveBeenCalled();
  });
  it('"not-contacts" keeps the dialog open and says that both other players must be contacts', async () => {
    fake.challenge.mockImplementation(async () => 'not-contacts');
    const closed = vi.fn();
    await host({ challengeTo: 'g', onChallengeClosed: closed });
    await click(players3());
    await click(button('Send challenge'));
    await settle();
    expect(closed).not.toHaveBeenCalled();
    expect(text(dialog()!.querySelector('[role="alert"]'))).toBe('Both other players must be your contacts.'); // final text of the writer review of 2026-12-18 (UI spec, "Final texts of slice 7")
  });
  it('"offline" of a game of three closes the dialog and names both guests, because the result does not say which one is gone', async () => {
    fake.challenge.mockImplementation(async () => 'offline');
    await host({ challengeTo: 'g' });
    await click(players3());
    await click(button('Send challenge'));
    await settle();
    await host({ challengeTo: null }); // the page closed the dialog, as `onChallengeClosed` asks
    expect(text(dialog()!)).toContain(onlineCatalogs.en['online.three.offline'].replace('{name}', 'Grandma').replace('{co}', 'Office'));
  });
  it('a continued position of three players goes out with its start position, and the dialog keeps three', async () => {
    const start = startMoves(6, V5, 3);
    await host({ challengeTo: 'g', start, startPlayers: 3 });
    expect(seatSelects()).toHaveLength(3);
    await click(button('Send challenge'));
    await settle();
    expect(fake.challenge).toHaveBeenLastCalledWith({ variant: V5, seats: [{ kind: 'me' }, { kind: 'contact', contactId: 'g' }, { kind: 'contact', contactId: 'o' }], start });
  });
  it('a game of two goes out as before with the same dialog open', async () => {
    await host({ challengeTo: 'g' });
    await click(button('Send challenge'));
    await settle();
    expect(fake.challenge).toHaveBeenLastCalledWith({ variant: V5, seats: [{ kind: 'me' }, { kind: 'contact', contactId: 'g' }], start: [] });
  });
});

// ---- the screens that follow a challenge of three: the wait for both answers, and the end with one guest missing
const base3 = { contactId: 'g', gameId: 'game-3', role: 'host', variant: V5, players: 3, localSeat: 0, hostSeat: 0, kind: 'new', startPly: 0, levels: [], rebuildAt: null } as const;
const seats3 = [
  { seat: 0, who: 'local', contactId: null, strength: null, help: 'none', lastKnown: false },
  { seat: 1, who: 'contact', contactId: 'g', strength: null, help: null, lastKnown: false },
  { seat: 2, who: 'contact', contactId: 'o', strength: null, help: null, lastKnown: false },
];
const links3 = [
  { seat: 1, contactId: 'g', phase: 'down' },
  { seat: 2, contactId: 'o', phase: 'down' },
];
const game3 = (extra: Record<string, unknown>): GameView => ({ ...base3, seats: seats3, links: links3, ...extra }) as unknown as GameView;

describe('a challenge of three that was sent (slice 7: states 7.5 and 7.6 to 7.8 for two guests)', () => {
  it('the waiting screen names both guests, says that it waits for both answers, counts the seconds and withdraws with cancelChallenge()', async () => {
    await host();
    await fake.set({ game: game3({ phase: 'challenging', answerBy: NOW + 120_000 }) });
    expect(text(dialog()!.querySelector('.ml-ol-who'))).toBe('You challenged Grandma and Office to a game of three. Waiting for both answers. The challenge ends in 120 seconds.');
    expect(text(document.getElementById(dialog()!.getAttribute('aria-labelledby')!))).toBe(onlineCatalogs.en['online.three.title'].replace('{name}', 'Grandma').replace('{co}', 'Office'));
    await click(button('Withdraw challenge'));
    expect(fake.cancelChallenge).toHaveBeenCalledTimes(1);
  });
  it('a continued game of three says so with its ply, in the words of the catalog', async () => {
    await host();
    await fake.set({ game: game3({ phase: 'challenging', answerBy: NOW + 119_000, kind: 'continued', startPly: 6 }) });
    const want = onlineCatalogs.en['online.three.challenging_continued.other'].replace('{name}', 'Grandma').replace('{co}', 'Office').replace('{k}', '6').replace('{n}', '119');
    expect(text(dialog()!.querySelector('.ml-ol-who'))).toBe(want);
  });
  it('the announcer says the sentence once', async () => {
    await host();
    await fake.set({ game: game3({ phase: 'challenging', answerBy: NOW + 120_000 }) });
    expect(announced).toEqual(['You challenged Grandma and Office to a game of three. Waiting for both answers. The challenge ends in 120 seconds.']);
  });
  it.each([
    ['declined', 'Office declined.'],
    ['no-answer', 'Office did not answer in time.'],
    ['busy', 'Office is playing another game.'],
  ] as const)('the end %s names the guest that is missing (seat 2), not the first contact', async (detail, line) => {
    await host();
    await fake.set({ game: game3({ phase: 'over', reason: 'not-started', detail, saved: false, by: 2, commonPly: null, cause: null, undoPly: null }) });
    expect(text(dialog()!.querySelector('.ml-ol-msg__body'))).toBe(line);
  });
  it('the guest that declined can be seat 1: the card names Grandma', async () => {
    await host();
    await fake.set({ game: game3({ phase: 'over', reason: 'not-started', detail: 'declined', saved: false, by: 1, commonPly: null, cause: null, undoPly: null }) });
    expect(text(dialog()!.querySelector('.ml-ol-msg__body'))).toBe('Grandma declined.');
  });
  it('"Play with the AI instead of Office" sends the offer of aiOffer() as a new challenge and closes the card', async () => {
    const offer = { variant: V5, seats: [{ kind: 'me' }, { kind: 'contact', contactId: 'g' }, { kind: 'ai', strength: 2 }] as const, start: [] };
    fake.aiOffer.mockImplementation(() => ({ ...offer, seats: [...offer.seats] }));
    await host();
    await fake.set({ game: game3({ phase: 'over', reason: 'not-started', detail: 'declined', saved: false, by: 2, commonPly: null, cause: null, undoPly: null }) });
    expect(button('Play with the AI instead of Office').className).toContain('ml-btn--primary'); // the way on is the primary action; "Back to the lobby" is the other
    expect(button('Back to the lobby').className).not.toContain('primary');
    await click(button('Play with the AI instead of Office'));
    await settle();
    expect(fake.challenge).toHaveBeenCalledWith({ variant: V5, seats: [{ kind: 'me' }, { kind: 'contact', contactId: 'g' }, { kind: 'ai', strength: 2 }], start: [] });
    expect(dialog()).toBeNull(); // sent: the card is closed, the waiting screen of the new game takes its place when the view shows it
  });
  it('a result of "offline" names the guest that accepted, because that guest has to accept again', async () => {
    fake.aiOffer.mockImplementation(() => ({ variant: V5, seats: [{ kind: 'me' }, { kind: 'contact', contactId: 'g' }, { kind: 'ai', strength: 2 }], start: [] }));
    fake.challenge.mockImplementation(async () => 'offline');
    await host();
    await fake.set({ game: game3({ phase: 'over', reason: 'not-started', detail: 'declined', saved: false, by: 2, commonPly: null, cause: null, undoPly: null }) });
    await click(button('Play with the AI instead of Office'));
    await settle();
    expect(text(dialog()!.querySelector('[role="alert"]'))).toBe('Grandma is not online any more.');
  });
  it('a game of two never shows the button, even when aiOffer() would answer', async () => {
    fake.aiOffer.mockImplementation(() => ({ variant: V5, seats: [{ kind: 'me' }, { kind: 'contact', contactId: 'g' }, { kind: 'ai', strength: 2 }], start: [] }));
    await host();
    await fake.set({ game: { ...base3, players: 2, seats: [], phase: 'over', reason: 'not-started', detail: 'declined', saved: false, by: null, commonPly: null, cause: null, undoPly: null } as unknown as GameView });
    expect(byText(dialog()!, 'button', /Play with the AI/)).toBeNull();
  });
  it('the result of that challenge shows below the buttons when it is not "sent"', async () => {
    fake.aiOffer.mockImplementation(() => ({ variant: V5, seats: [{ kind: 'me' }, { kind: 'contact', contactId: 'g' }, { kind: 'ai', strength: 2 }], start: [] }));
    fake.challenge.mockImplementation(async () => 'busy');
    await host();
    await fake.set({ game: game3({ phase: 'over', reason: 'not-started', detail: 'no-answer', saved: false, by: 2, commonPly: null, cause: null, undoPly: null }) });
    await click(button('Play with the AI instead of Office'));
    await settle();
    expect(text(dialog()!.querySelector('[role="alert"]'))).toBe('You already have a game or a challenge open. End it first.');
  });
  it('without an offer (the game did not end through a missing guest) there is no such button, and the card has one way on', async () => {
    await host();
    await fake.set({ game: game3({ phase: 'over', reason: 'not-started', detail: 'cancelled', saved: false, by: null, commonPly: null, cause: null, undoPly: null }) });
    expect(byText(dialog()!, 'button', /Play with the AI/)).toBeNull();
    expect(button('Back to the lobby').className).toContain('ml-btn--primary'); // the only way on is the primary action
    expect(text(dialog()!.querySelector('.ml-ol-msg__body'))).toBe('The game was cancelled before it started.');
  });
});
