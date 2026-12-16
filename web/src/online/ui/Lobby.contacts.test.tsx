// @vitest-environment jsdom
// The lobby of slice 2 (UI spec, flow 4: states 4.1, 4.2, 4.3 and 4.9; criterion 18): the contact rows open the contact page, "Challenge" appears only where the spec allows it, the section
// "Adding contacts" lists the open invites and pairings, the buttons "Invite a contact" and "Paste an invite link", the switch "Show me online only in the lobby", and the iPhone hint.
// Oracle: the spec's rows 4.1 to 4.3 and 4.9, criterion 18 ("Presence shows only while `connection.kind === 'online'`; otherwise each contact reads "Not known while you are not connected" and none
// offers "Challenge""), design rule 2 of the gallery (a second tab that is online through another tab offers no "Challenge"), ADR 0007 "Controls" ("Hide my presence from this contact": no challenge).
// The gallery (`flows_a.py`, `lobby()`, `pending_section()`, `lobby_side()`) gives the words of the new parts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { byText, click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { Lobby } from './Lobby';
import type { LobbyProps } from './Lobby';

const NOW = Date.UTC(2026, 11, 16, 10, 0);
const contacts = [
  { id: 'a', name: 'Grandma', hidePresence: false },
  { id: 'b', name: 'Office', hidePresence: false },
  { id: 'c', name: 'Uncle', hidePresence: true },
];
let m: Mounted;
beforeEach(() => {
  m = mount();
  i18n.setLanguage('en');
});
afterEach(async () => {
  await m.unmount();
  i18n.setLanguage('en');
});
const lobby = (extra: Partial<LobbyProps> = {}) =>
  m.render(<Lobby strip={<section data-testid="strip" />} contacts={contacts} presenceMode="live" presence={{ a: 'online', b: 'offline' }} follower={false} now={NOW} timeZone="UTC" {...extra} />);
const challenge = (id: string) => <button type="button" data-challenge={id}>Challenge</button>;

describe('"Challenge" in the lobby (criterion 18, states 4.1, 1.5)', () => {
  it('stands next to a contact that is online, while this tab is connected, and nowhere else', async () => {
    await lobby({ challengeAction: challenge });
    const rows = [...m.host.querySelectorAll('.ml-ol-item')];
    expect(rows.map((r) => r.querySelector('[data-challenge]')?.getAttribute('data-challenge') ?? null)).toEqual(['a', null, null]); // online; offline; hidden
  });
  it('is absent while this tab is offline or activated but not connected, although a presence value is there', async () => {
    for (const presenceMode of ['offline', 'not-connected'] as const) {
      await lobby({ challengeAction: challenge, presenceMode, presence: { a: 'online' } });
      expect(m.host.querySelector('[data-challenge]'), presenceMode).toBeNull();
      expect(text(m.host.querySelectorAll('.ml-ol-item')[0]), presenceMode).toContain(presenceMode === 'offline' ? 'Not known while you are offline' : 'Not known while you are not connected');
    }
  });
  it('is absent in a follower tab (the games run in the other tab), absent for a contact that is hidden although it reads online, and absent without the prop', async () => {
    await lobby({ challengeAction: challenge, follower: true });
    expect(m.host.querySelector('[data-challenge]')).toBeNull();
    await lobby({ challengeAction: challenge, presence: { a: 'online', c: 'online' } });
    expect(m.host.querySelector('[data-challenge="c"]')).toBeNull();
    await lobby({ presence: { a: 'online' } });
    expect(m.host.querySelector('[data-challenge]')).toBeNull();
  });
  it('is absent for the presence states that cannot take a challenge: probing and unavailable', async () => {
    await lobby({ challengeAction: challenge, presence: { a: 'probing', b: 'unavailable' } });
    expect(m.host.querySelector('[data-challenge]')).toBeNull();
  });
});

describe('the contact rows (state 4.1)', () => {
  it('each name is a link that opens the contact page, named by the name alone', async () => {
    const open = vi.fn();
    await lobby({ onOpenContact: open });
    const links = [...m.host.querySelectorAll<HTMLAnchorElement>('a.ml-ol-item__name')];
    expect(links.map((a) => text(a))).toEqual(['Grandma', 'Office', 'Uncle']);
    await click(links[1]!);
    expect(open).toHaveBeenCalledWith('b');
  });
  it('the tap on a name does not change the address (no contact ID in an address)', async () => {
    await lobby({ onOpenContact: () => undefined });
    const a = m.host.querySelector<HTMLAnchorElement>('a.ml-ol-item__name')!;
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    a.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(a.getAttribute('href')).toBe('#/online');
  });
});

describe('"Adding contacts" (state 4.1)', () => {
  const adding = [
    { id: 'p1', name: 'Choir', kind: 'invite' as const, until: Date.UTC(2026, 11, 17, 14, 30) },
    { id: 'p2', name: 'Sister', kind: 'compare' as const, until: Date.UTC(2026, 11, 18, 9, 10) },
  ];
  it('lists an open invite with "Invite open until …" and a pairing with "Compare codes before …", each name a link to its screen', async () => {
    const open = vi.fn();
    await lobby({ adding, onOpenPairing: open });
    expect(text(m.host.querySelectorAll('h2')[1])).toBe('Adding contacts');
    const items = [...m.host.querySelectorAll('section')].find((s) => text(s.querySelector('h2')) === 'Adding contacts')!.querySelectorAll('.ml-ol-item');
    expect([...items].map((i) => [text(i.querySelector('a')), text(i.querySelector('.ml-ol-muted'))])).toEqual([
      ['Choir', 'Invite open until tomorrow, 14:30'],
      ['Sister', 'Compare codes before Friday, 09:10'],
    ]);
    await click(items[1]!.querySelector('a'));
    expect(open).toHaveBeenCalledWith('p2');
  });
  it('speaks German with the German weekday', async () => {
    i18n.setLanguage('de');
    await lobby({ adding });
    expect(text(m.host)).toContain('Einladung offen bis morgen, 14:30');
    expect(text(m.host)).toContain('Codes vergleichen bis Freitag, 09:10');
  });
  it('is missing when nothing is being added', async () => {
    await lobby({ adding: [] });
    expect(text(m.host)).not.toContain('Adding contacts');
    await lobby({});
    expect(text(m.host)).not.toContain('Adding contacts');
  });
});

describe('the side column (states 4.1 to 4.3, 4.9)', () => {
  it('"Invite a contact" is the primary action, "Paste an invite link" the second; both call back; without the prop neither shows (an offline tab has no session)', async () => {
    const invite = { onInvite: vi.fn(), onPaste: vi.fn() };
    await lobby({ invite });
    const a = byText(m.host, 'button', 'Invite a contact')!;
    const b = byText(m.host, 'button', 'Paste an invite link')!;
    expect(a.classList.contains('ml-btn--primary')).toBe(true);
    expect(b.classList.contains('ml-btn--primary')).toBe(false);
    await click(a);
    await click(b);
    expect(invite.onInvite).toHaveBeenCalledTimes(1);
    expect(invite.onPaste).toHaveBeenCalledTimes(1);
    await lobby({});
    expect(byText(m.host, 'button', 'Invite a contact')).toBeNull();
  });
  it('the empty lobby (4.3) offers the same "Invite a contact"', async () => {
    await lobby({ contacts: [], invite: { onInvite: () => undefined, onPaste: () => undefined } });
    expect(text(m.host)).toContain('No contacts yet');
    expect(byText(m.host, 'button', 'Invite a contact')).not.toBeNull();
  });
  it('the switch "Show me online only in the lobby" shows its state in a word and writes through the callback (4.2)', async () => {
    const onChange = vi.fn();
    await lobby({ lobbyOnly: { checked: false, onChange } });
    const sw = m.host.querySelector<HTMLInputElement>('input[role="switch"]')!;
    expect(text(m.host.querySelector(`label[for="${sw.id}"]`))).toBe('Show me online only in the lobby');
    expect(sw.checked).toBe(false);
    expect(text(sw.closest('.ml-ol-row'))).toContain('Off');
    expect(text(sw.closest('.ml-ol-row'))).toContain('Contacts then see you online only while this lobby is open, a game runs or you add a contact. You get challenges only while the lobby is open.');
    await click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
    await lobby({ lobbyOnly: { checked: true, onChange } });
    expect(m.host.querySelector<HTMLInputElement>('input[role="switch"]')!.checked).toBe(true);
    expect(text(m.host.querySelector('.ml-ol-switchwrap'))).toContain('On');
  });
  it('the switch is missing without the prop', async () => {
    await lobby({});
    expect(m.host.querySelector('input[role="switch"]')).toBeNull();
  });
  it('the iPhone hint stands at the top of the side column (4.9)', async () => {
    await lobby({ sideTop: <p data-testid="hint">hint</p> });
    const side = m.host.querySelectorAll('.ml-ol-col')[1]!;
    expect(side.firstElementChild?.getAttribute('data-testid')).toBe('hint');
  });
});
