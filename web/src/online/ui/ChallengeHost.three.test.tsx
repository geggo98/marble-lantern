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
import type { OnlineGamesView, OnlineVariant } from '../game/types.ts';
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
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date(NOW));
  m = mount();
  i18n.setLanguage('en');
  fake = new FakeGames();
  store = { setContactSettings: vi.fn(async () => undefined) };
  changed = [];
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
      onAnnounce={() => undefined}
      onChangeIp={(id, mode) => void changed.push([id, mode])}
      initialVariant={V5}
      {...extra}
    />,
  );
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
