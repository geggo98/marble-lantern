// @vitest-environment jsdom
// The small parts of slice 2 (UI spec: states 4.9, 9.2, 10.4, 10.9; criterion 67 for the roles).
// Oracle: the gallery (`ios_hint()`, `flow10()`: "You have 96 contacts and open invites, the most this app keeps ...", "2 contacts on this device are damaged ..."); ADR 0007 W-IOS one-line hint
// ("Show me how" shows the install instruction, the key `pwa.install.ios`); ADR 0007 "Controls": the links to the contact pages appear only while the online mode is on; criterion 67: no alert outside
// the forms the spec lists, so these notices carry no `role="alert"`.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { byText, click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { ErrorNotice } from './ErrorNotice';
import { IosHintLine } from './IosHintLine';
import { OnlinePrivacyPage } from './OnlinePrivacyPage';
import type { PrivacyPageProps } from './OnlinePrivacyPage';

let m: Mounted;
beforeEach(() => {
  m = mount();
  i18n.setLanguage('en');
});
afterEach(async () => {
  await m.unmount();
  i18n.setLanguage('en');
});

describe('the iPhone hint line (state 4.9)', () => {
  it('says that Safari can delete the contacts and offers "Show me how", which shows the instruction of the app and keeps the line', async () => {
    await m.render(<IosHintLine />);
    expect(text(m.host)).toContain('Safari can delete your contacts. Add the app to your Home Screen');
    const how = byText(m.host, 'button', 'Show me how')!;
    expect(how.getAttribute('aria-expanded')).toBe('false');
    await click(how);
    expect(how.getAttribute('aria-expanded')).toBe('true');
    expect(text(m.host)).toContain(i18n.t('pwa.install.ios'));
    expect(text(m.host)).toContain('Safari can delete your contacts.');
  });
});

describe('the notices of the device data (states 10.4 and 10.9)', () => {
  it('contact limit: the text with the limit, no alert', async () => {
    await m.render(<ErrorNotice kind="contact-limit" count={96} />);
    expect(text(m.host)).toBe('You have 96 contacts and open invites, the most this app keeps. Delete a contact or cancel an invite to add someone new.');
    expect(m.host.querySelector('[role="alert"]')).toBeNull();
  });
  it('skipped contacts: the count in the plural form, in both languages', async () => {
    await m.render(<ErrorNotice kind="skipped-contacts" count={2} />);
    expect(text(m.host)).toBe('2 contacts on this device are damaged and are not shown. Add them again to play with them.');
    await act(async () => i18n.setLanguage('de')); // the mounted view follows the language
    await m.render(<ErrorNotice kind="skipped-contacts" count={2} />);
    expect(text(m.host)).toBe('2 Kontakte auf diesem Gerät sind beschädigt und werden nicht angezeigt. Füge sie neu hinzu, um mit ihnen zu spielen.');
    expect(m.host.querySelector('[role="alert"]')).toBeNull();
  });
  it('one skipped contact: the singular form (state 10.9), in both languages', async () => {
    await m.render(<ErrorNotice kind="skipped-contacts" count={1} />);
    expect(text(m.host)).toBe('1 contact on this device is damaged and is not shown. Add the person again to play with them.');
    await act(async () => i18n.setLanguage('de')); // the mounted view follows the language
    await m.render(<ErrorNotice kind="skipped-contacts" count={1} />);
    expect(text(m.host)).toBe('1 Kontakt auf diesem Gerät ist beschädigt und wird nicht angezeigt. Füge die Person neu hinzu, um mit ihr zu spielen.');
  });
});

describe('the links to the contact pages on "Online privacy" (state 9.2)', () => {
  const base: PrivacyPageProps = {
    mode: 'on', settings: { hideIp: false, lobbyOnly: false }, strip: null, iosRisk: false, relayMode: 'ws', deleted: false, canReset: true,
    onSwitch: () => undefined, onSetting: () => undefined, onReview: () => undefined, onDeleteAll: () => undefined, onReset: () => undefined,
  };
  const contacts = [{ id: 'a', name: 'Grandma' }, { id: 'b', name: 'Office' }];
  it('shows a section "Contacts" with one link per contact while the mode is on, each opening that contact', async () => {
    const onOpenContact = vi.fn();
    await m.render(<OnlinePrivacyPage {...base} contacts={contacts} onOpenContact={onOpenContact} />);
    const section = [...m.host.querySelectorAll('section')].find((s) => text(s.querySelector('h2')) === 'Contacts')!;
    expect([...section.querySelectorAll('a')].map((a) => text(a))).toEqual(['Grandma', 'Office']);
    await click(section.querySelectorAll('a')[1]!);
    expect(onOpenContact).toHaveBeenCalledWith('b');
  });
  it('shows nothing of the kind while the mode is off, paused or nothing is stored (the other controls appear only while it is on), and nothing for no contacts', async () => {
    for (const mode of ['off', 'paused', 'nothing'] as const) {
      await m.render(<OnlinePrivacyPage {...base} mode={mode} contacts={contacts} onOpenContact={() => undefined} />);
      expect(text(m.host), mode).not.toContain('Grandma');
    }
    await m.render(<OnlinePrivacyPage {...base} contacts={[]} onOpenContact={() => undefined} />);
    expect([...m.host.querySelectorAll('h2')].map((h) => text(h))).not.toContain('Contacts');
  });
});
