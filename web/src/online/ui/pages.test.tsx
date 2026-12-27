// @vitest-environment jsdom
// The pages of slice 1: layer 3 (privacy notice), the page behind layer 1, the lobby, "Online privacy" and the error notices (UI spec: flows 1, 2, 9, 10; criteria 2, 6, 8, 56, 66, 67, 77).
// Oracle: the ADR 0007 texts, the file docs/online-privacy-page.md, the gallery states 1.2, 1.3, 1.5, 2.6, 2.10, 2.11, 4.3, 9.2, 9.3, 9.4, 9.6, 9.8, 10.6 to 10.8, and the rule of ADR 0007, "Controls":
// "While the online mode is off, the Online privacy page shows only the warning W-GLOBAL, the Online mode switch, the links to layers 2 and 3 and, if online data are stored on the device,
// Delete all online data. The other controls appear only while the online mode is on".
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { byText, click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { parsePrivacyPage } from '../../../tooling/privacy-page';
import { ErrorNotice } from './ErrorNotice';
import { Lobby } from './Lobby';
import { OnlineOffPage } from './OnlineOffPage';
import { OnlinePrivacyPage } from './OnlinePrivacyPage';
import type { PrivacyPageProps } from './OnlinePrivacyPage';
import { PrivacyNoticePage } from './PrivacyNoticePage';

const file = parsePrivacyPage(readFileSync(resolve(process.cwd(), '../docs/online-privacy-page.md'), 'utf8'));
let m: Mounted;
beforeEach(() => {
  m = mount();
  i18n.setLanguage('en');
});
afterEach(async () => {
  await m.unmount();
  i18n.setLanguage('en');
});

describe('layer 3, the privacy notice (criteria 56 and 77)', () => {
  it('shows the 16 headings of the file in the language of the app, each with its number, and nothing of "For maintainers"', async () => {
    await m.render(<PrivacyNoticePage />);
    const heads = [...m.host.querySelectorAll('h2')].map((h) => text(h));
    expect(heads).toEqual(file.en.map((s) => `${s.n}. ${s.title}`));
    expect(text(m.host)).not.toContain('For maintainers');
    expect(text(m.host.querySelector('h1'))).toBe('Privacy notice');
    await act(async () => i18n.setLanguage('de'));
    expect([...m.host.querySelectorAll('h2')].map((h) => text(h))).toEqual(file.de.map((s) => `${s.n}. ${s.title}`));
    expect(text(m.host.querySelector('h1'))).toBe('Datenschutzerklärung');
  });
  it('shows the text of the file: the table of heading 1, the bullets of heading 4 with their bold lead, and the placeholders as they stand without a values file', async () => {
    await m.render(<PrivacyNoticePage />);
    const rows = [...m.host.querySelectorAll('table')[0]!.querySelectorAll('tr')].map((r) => text(r.children[0]));
    expect(rows).toEqual(['What', 'Who', 'Where', 'How long', 'Your choices']);
    expect(text(m.host)).toContain('<operator name> runs the app and is responsible for your data.');
    expect(m.host.querySelector('strong')?.textContent).toBeTruthy();
    expect(text(m.host)).toContain('The game server is a Cloudflare server.'); // the bold marks of the file are drawn, not shown
    expect(text(m.host)).not.toContain('**');
    expect(text(m.host)).not.toContain('`');
  });
  it('fills the square brackets of the three values from the constants of the app', async () => {
    await m.render(<PrivacyNoticePage />);
    expect(text(m.host)).not.toMatch(/\[(n|r|date|DPF date)\]/);
    expect(text(m.host)).toContain('Text version 1.0 of Dec 27, 2026');
  });
  it('offers the way back and a table of contents that does not leave the route', async () => {
    await m.render(<PrivacyNoticePage />);
    const toc = [...m.host.querySelectorAll('.ml-ol-toc a')];
    expect(toc).toHaveLength(16);
    for (const a of toc) expect(a.getAttribute('href')).toBe('#/privacy-notice');
    expect(byText(m.host, 'a, button', 'Back')).not.toBeNull();
  });
});

describe('the page behind layer 1 (state 1.3)', () => {
  it('says that online mode is off, offers "Turn on online mode …" and says that offline play works as before', async () => {
    const onTurnOn = vi.fn();
    await m.render(<OnlineOffPage onTurnOn={onTurnOn} />);
    expect(text(m.host.querySelector('h1'))).toBe('Online');
    expect(text(m.host)).toContain('Online mode is off. Before you turn it on, the app shows what it sends where.');
    expect(text(m.host)).toContain('Offline play works as before.');
    await click(byText(m.host, 'button', 'Turn on online mode …'));
    expect(onTurnOn).toHaveBeenCalledTimes(1);
  });
});

describe('the lobby (states 1.2, 1.4, 1.5, 1.6 and 4.3)', () => {
  const contacts = [
    { id: 'a', name: 'Grandma', hidePresence: false },
    { id: 'b', name: 'Office', hidePresence: false },
    { id: 'c', name: 'Uncle', hidePresence: true },
  ];
  const lobby = (extra: Partial<React.ComponentProps<typeof Lobby>> = {}) =>
    m.render(<Lobby strip={<section data-testid="strip" />} contacts={contacts} presenceMode="offline" presence={{}} follower={false} {...extra} />);
  it('while this tab is offline every contact reads "Not known while you are offline", except one that is hidden; there is no "Challenge"', async () => {
    await lobby();
    const rows = [...m.host.querySelectorAll('.ml-ol-item')].map((r) => text(r));
    expect(rows[0]).toContain('Grandma');
    expect(rows[0]).toContain('Not known while you are offline');
    expect(rows[1]).toContain('Not known while you are offline');
    expect(rows[2]).toContain('Uncle');
    expect(rows[2]).toContain('Hidden from each other');
    expect(byText(m.host, 'button', /Challenge/)).toBeNull();
    expect(m.host.querySelector('[data-testid="strip"]')).not.toBeNull();
    expect(text(m.host.querySelector('h1'))).toBe('Online');
    expect(text(m.host)).toContain('Only the people you added see you here. There is no search and no list of other players.');
  });
  it('the line about the other tab shows in a follower tab only', async () => {
    await lobby({ presenceMode: 'live', follower: false, presence: { a: 'online' } });
    expect(text(m.host)).not.toContain('Games run in the other tab.');
  });
  it('while activated but not connected it reads "Not known while you are not connected"', async () => {
    await lobby({ presenceMode: 'not-connected' });
    expect(text(m.host.querySelectorAll('.ml-ol-item')[0])).toContain('Not known while you are not connected');
  });
  it('in a follower tab it shows the presence that the first tab mirrors and says why there is no "Challenge" (1.5)', async () => {
    await lobby({ presenceMode: 'live', follower: true, presence: { a: 'online', b: 'offline' } });
    const rows = [...m.host.querySelectorAll('.ml-ol-item')].map((r) => text(r));
    expect(rows[0]).toContain('Online');
    expect(rows[1]).toContain('Offline');
    expect(text(m.host)).toContain('Games run in the other tab. To challenge someone from this tab, select “Play online in this tab” first');
    expect(byText(m.host, 'button', /Challenge/)).toBeNull();
  });
  it.each([
    ['online', 'Online'],
    ['offline', 'Offline'],
    ['probing', 'Checking …'],
    ['unavailable', 'Cannot be reached right now'],
    ['hidden', 'Hidden from each other'],
  ] as const)('a live presence %s reads "%s" as text, not by a colour alone (criterion 66)', async (state, word) => {
    await lobby({ presenceMode: 'live', presence: { a: state } });
    expect(text(m.host.querySelectorAll('.ml-ol-presence')[0])).toBe(word);
  });
  it('an empty list says that there are no contacts yet (4.3)', async () => {
    await lobby({ contacts: [] });
    expect(text(m.host)).toContain('No contacts yet');
    expect(text(m.host)).toContain('Invite someone you know.');
  });
  it('links to "Online privacy" with its hint', async () => {
    await lobby();
    const a = m.host.querySelector('a[href="#/online/privacy"]')!;
    expect(text(a)).toContain('Online privacy');
    expect(text(a)).toContain('Online mode, hide your IP address, delete data');
  });
});

describe('"Online privacy" (states 2.10, 2.11, 9.2 to 9.8; criteria 6 and 8)', () => {
  const base: PrivacyPageProps = {
    mode: 'on',
    settings: { hideIp: false, lobbyOnly: false },
    strip: <section data-testid="strip" />,
    iosRisk: false,
    relayMode: 'ws',
    deleted: false,
    canReset: true,
    onSwitch: vi.fn(),
    onSetting: vi.fn(),
    onReview: vi.fn(),
    onDeleteAll: vi.fn(),
    onReset: vi.fn(),
  };
  const render = async (p: Partial<PrivacyPageProps> = {}) => {
    const props = { ...base, onSwitch: vi.fn(), onSetting: vi.fn(), onReview: vi.fn(), onDeleteAll: vi.fn(), onReset: vi.fn(), ...p };
    await m.render(<OnlinePrivacyPage {...props} />);
    return props;
  };
  const sw = (label: string): HTMLInputElement => m.host.querySelector<HTMLInputElement>(`input[role="switch"][aria-labelledby="${[...m.host.querySelectorAll('label')].find((l) => text(l) === label)?.id}"]`) ?? (document.getElementById([...m.host.querySelectorAll('label')].find((l) => text(l) === label)!.htmlFor) as HTMLInputElement);

  it('always shows the global warning at the top, above the switch', async () => {
    for (const mode of ['nothing', 'off', 'on', 'paused'] as const) {
      await render({ mode });
      const warn = m.host.querySelector('.ml-netwarn__item')!;
      expect(text(warn.querySelector('h3'))).toBe('Your data can leave your country and the EU');
      expect(warn.compareDocumentPosition(m.host.querySelector('input[role="switch"]')!) & Node.DOCUMENT_POSITION_FOLLOWING, mode).toBeTruthy();
    }
  });
  it('mode off with data kept (2.10, 9.7): the switch is off; the links and "Delete all online data" show, no other control', async () => {
    const p = await render({ mode: 'off', settings: { hideIp: true, lobbyOnly: true } }); // the stored settings exist; the page shows none of them while the mode is off
    expect(sw('Online mode').checked).toBe(false);
    expect(text(m.host)).toContain('Off. The app sends nothing for online mode.');
    expect(byText(m.host, 'summary', 'More details')).not.toBeNull(); // layer 2 is one tap away here too (ADR 0007, "Layers")
    expect(text(m.host.querySelector('.ml-ol-links a[href="#/privacy-notice"]'))).toBe('Privacy notice and imprint');
    expect(text(m.host)).toContain('Your online identity and your contacts are still saved on this device.');
    expect(m.host.querySelectorAll('input[role="switch"]')).toHaveLength(1);
    expect(byText(m.host, 'button', 'Reset online identity')).toBeNull();
    await click(byText(m.host, 'button', 'Delete all online data'));
    expect(p.onDeleteAll).toHaveBeenCalledTimes(1);
    await click(sw('Online mode'));
    expect(p.onSwitch).toHaveBeenCalledWith(true);
  });
  it('mode nothing (2.11): nothing is stored, so "Delete all online data" is gone; after a delete the page says so', async () => {
    await render({ mode: 'nothing', settings: null, deleted: true });
    expect(byText(m.host, 'button', 'Delete all online data')).toBeNull();
    expect(text(m.host)).toContain('All online data on this device are deleted.');
    expect(sw('Online mode').checked).toBe(false);
    await render({ mode: 'nothing', settings: null, deleted: false });
    expect(text(m.host)).not.toContain('All online data on this device are deleted.');
  });
  it('mode on, this tab offline (9.2): the strip, the two settings with their switches, the costs, "Reset" and "Delete all online data"', async () => {
    const p = await render({ settings: { hideIp: true, lobbyOnly: false } });
    expect(m.host.querySelector('[data-testid="strip"]')).not.toBeNull();
    expect(sw('Online mode').checked).toBe(true);
    expect(text(m.host)).toContain('On: you can go online with “Go online”.');
    expect(sw('Hide your IP address in all games').checked).toBe(true);
    expect(sw('Show me online only in the lobby').checked).toBe(false);
    await click(sw('Hide your IP address in all games'));
    expect(p.onSetting).toHaveBeenCalledWith({ hideIp: false });
    await click(sw('Show me online only in the lobby'));
    expect(p.onSetting).toHaveBeenCalledWith({ lobbyOnly: true });
    await click(sw('Online mode'));
    expect(p.onSwitch).toHaveBeenCalledWith(false);
    await click(byText(m.host, 'button', 'Delete all online data'));
    await click(byText(m.host, 'button', 'Reset online identity'));
    expect(p.onDeleteAll).toHaveBeenCalledTimes(1);
    expect(p.onReset).toHaveBeenCalledTimes(1);
    expect(text(m.host)).toContain('Text version 1.0 of Dec 27, 2026');
  });
  it('costs in the relay mode ws (9.3, the default) and turn (9.8)', async () => {
    await render({ settings: { hideIp: true, lobbyOnly: false }, relayMode: 'ws' });
    const ws = text(m.host.querySelector('details'));
    expect(ws).toContain('What this costs');
    // Oracle: ADR 0007, "Controls", row "Hide my IP address from other players": in mode ws the other players see a Cloudflare address (their own app connects to Cloudflare's server), not the player's
    expect(ws).toContain('The other player does not see your IP address, only an address of Cloudflare.');
    expect(ws).not.toContain('The Cloudflare relay (TURN) sees');
    await act(async () => i18n.setLanguage('de'));
    await render({ settings: { hideIp: true, lobbyOnly: false }, relayMode: 'ws' });
    expect(text(m.host.querySelector('details'))).toContain('Dein Mitspieler sieht deine IP-Adresse nicht, nur eine Adresse von Cloudflare.');
    await act(async () => i18n.setLanguage('en'));
    await render({ settings: { hideIp: true, lobbyOnly: false }, relayMode: 'turn' });
    expect(text(m.host.querySelector('details'))).toContain('The Cloudflare relay (TURN) sees the IP addresses of both players.');
  });
  it('"Reset online identity" waits for an activated tab (gap G10) and says so; "Delete all online data" does not wait', async () => {
    const p = await render({ canReset: false });
    const reset = byText(m.host, 'button', 'Reset online identity')!;
    expect(reset.getAttribute('aria-disabled')).toBe('true');
    expect(text(m.host)).toContain('Reset works only while this tab is online, because the app first deletes your open invites on the server.');
    await click(reset);
    expect(p.onReset).not.toHaveBeenCalled();
    expect(byText(m.host, 'button', 'Delete all online data')?.getAttribute('aria-disabled')).toBeNull();
  });
  it('paused after a material change (9.4, criterion 6): the switch reads Paused, "Review the change" opens W-CHANGE, and the switch turns the mode off', async () => {
    const p = await render({ mode: 'paused' });
    expect(text(m.host.querySelector('.ml-ol-switchwrap__state'))).toBe('Paused');
    expect(text(m.host)).toContain('Paused until you decide about a change in how online mode handles your data.');
    expect(sw('Online mode').checked).toBe(true);
    expect(m.host.querySelectorAll('input[role="switch"]')).toHaveLength(1);
    await click(byText(m.host, 'button', 'Review the change'));
    expect(p.onReview).toHaveBeenCalledTimes(1);
    await click(sw('Online mode'));
    expect(p.onSwitch).toHaveBeenCalledWith(false);
  });
  it('in a Safari tab on iPhone it states the storage risk where the data are managed (9.6)', async () => {
    await render({ iosRisk: true });
    expect(text(m.host)).toContain('Safari can delete your contacts. Add the app to your Home Screen.');
    expect(text(m.host)).toContain(i18n.t('pwa.install.ios'));
    await render({ iosRisk: false });
    expect(text(m.host)).not.toContain('Safari can delete your contacts');
  });
  it('every switch has a visible label that is its accessible name, and the state is a word (criterion 66)', async () => {
    await render();
    for (const input of m.host.querySelectorAll<HTMLInputElement>('input[role="switch"]')) {
      expect(m.host.querySelector(`label[for="${input.id}"]`), input.id).not.toBeNull();
    }
    expect(text(m.host.querySelector('.ml-ol-switchwrap__state'))).toBe('On');
  });
  it('has exactly one live region at most: the page itself holds none (the announcer belongs to the screen)', async () => {
    await render();
    expect(m.host.querySelectorAll('[role="status"], [role="alert"], [aria-live]')).toHaveLength(0);
  });
});

describe('error notices (states 10.6 to 10.8; criterion 67: no role="alert" outside the forms)', () => {
  it.each([
    ['delete-blocked', 'Deleting is not finished yet: another tab of this app still uses the data.'],
    ['identity-damaged', 'The online identity on this device is damaged, so the app cannot go online with it.'],
    ['too-new', 'The online data on this device come from a newer version of the app.'],
  ] as const)('%s says what happened', async (kind, sentence) => {
    await m.render(<ErrorNotice kind={kind} />);
    expect(text(m.host)).toContain(sentence);
    expect(m.host.querySelector('[role="alert"], [role="status"]')).toBeNull();
  });
  it('a damaged identity offers "Reset online identity", a newer data version offers "Reload"', async () => {
    const onReset = vi.fn();
    const onReload = vi.fn();
    await m.render(<ErrorNotice kind="identity-damaged" onReset={onReset} onReload={onReload} />);
    await click(byText(m.host, 'button', 'Reset online identity'));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(byText(m.host, 'button', 'Reload')).toBeNull();
    await m.render(<ErrorNotice kind="too-new" onReset={onReset} onReload={onReload} />);
    await click(byText(m.host, 'button', 'Reload'));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(byText(m.host, 'button', 'Reset online identity')).toBeNull();
  });
});
