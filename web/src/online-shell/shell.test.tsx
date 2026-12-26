// @vitest-environment jsdom
// The eager shell of the online mode: header chip, tab, menu row of "Online privacy", footer link (UI spec, "Shared components" and flows 1 and 9; criteria 1 and 84).
// Oracle: the gallery (CHIP table of core.py: "Offline", "Connecting"/"Verbindet", "Online", "Not connected"/"Nicht verbunden"; the tab "Online"; the menu row "Online privacy"
// with "Online mode, hide your IP address, delete data" and the entry "Privacy notice and imprint"); design rule 1 of the README ("The lantern: the shape carries the state; the text always names it").
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { i18n } from '../i18n/i18n';
import { OnlineChip } from './OnlineChip';
import { OnlineTab } from './OnlineTab';
import { PrivacyMenuRow } from './PrivacyMenuRow';
import { FooterPrivacyLink } from './FooterPrivacyLink';
import { setChipKind } from './chip-state';
import { shellDe, shellEn } from './texts';
import { mount, text } from './testing/dom';
import type { Mounted } from './testing/dom';

let m: Mounted;
beforeEach(() => {
  m = mount();
  i18n.setLanguage('en');
  setChipKind('offline');
});
afterEach(async () => {
  await m.unmount();
  i18n.setLanguage('en');
  setChipKind('offline');
});

describe('the texts of the eager shell', () => {
  it('both languages have the same keys, all under online.shell.', () => {
    expect(Object.keys(shellDe).sort()).toEqual(Object.keys(shellEn).sort());
    expect(Object.keys(shellEn).length).toBeGreaterThanOrEqual(8);
    for (const k of Object.keys(shellEn)) expect(k.startsWith('online.shell.'), k).toBe(true);
  });
});

describe('OnlineChip (criterion 1: the chip says "Offline" after a page load)', () => {
  it('says Offline with no setup at all', async () => {
    await m.render(<OnlineChip />);
    expect(text(m.host.querySelector('.ml-badge'))).toBe('Offline');
  });
  it.each([
    ['offline', 'Offline', 'Offline'],
    ['connecting', 'Connecting', 'Verbindet'],
    ['online', 'Online', 'Online'],
    ['not-connected', 'Not connected', 'Nicht verbunden'],
  ] as const)('the state %s reads "%s" in English and "%s" in German', async (kind, en, de) => {
    await act(async () => setChipKind(kind));
    await m.render(<OnlineChip />);
    expect(text(m.host.querySelector('.ml-badge'))).toBe(en);
    await act(async () => i18n.setLanguage('de'));
    expect(text(m.host.querySelector('.ml-badge'))).toBe(de);
  });
  it('only the state online has the filled badge; the icon is hidden from screen readers and the text names the state', async () => {
    for (const kind of ['offline', 'connecting', 'not-connected'] as const) {
      await act(async () => setChipKind(kind)); // the chip of the previous round is still mounted
      await m.render(<OnlineChip />);
      expect(m.host.querySelector('.ml-badge--online'), kind).toBeNull();
    }
    await act(async () => setChipKind('online'));
    await m.render(<OnlineChip />);
    expect(m.host.querySelector('.ml-badge--online')).not.toBeNull();
    expect(m.host.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });
  it('follows a later change of the state', async () => {
    await m.render(<OnlineChip />);
    await act(async () => setChipKind('online'));
    expect(text(m.host.querySelector('.ml-badge'))).toBe('Online');
  });
});

describe('OnlineTab, PrivacyMenuRow, FooterPrivacyLink', () => {
  it('the tab is a link to #/online named Online; current only when the route is current', async () => {
    await m.render(<OnlineTab current={false} />);
    const a = m.host.querySelector('a')!;
    expect(a.getAttribute('href')).toBe('#/online');
    expect(text(a)).toBe('Online');
    expect(a.getAttribute('aria-current')).toBeNull();
    await m.render(<OnlineTab current />);
    expect(m.host.querySelector('a')!.getAttribute('aria-current')).toBe('page');
  });
  it('the menu row (state 9.1) links to #/online/privacy with the label and the hint, in both languages', async () => {
    await m.render(<PrivacyMenuRow />);
    const a = m.host.querySelector('a')!;
    expect(a.getAttribute('href')).toBe('#/online/privacy');
    expect(text(m.host)).toContain('Online privacy');
    expect(text(m.host)).toContain('Online mode, hide your IP address, delete data');
    await act(async () => i18n.setLanguage('de'));
    expect(text(m.host)).toContain('Online-Privatsphäre');
    expect(text(m.host)).toContain('Online-Modus, IP-Adresse verbergen, Daten löschen');
  });
  it('the footer link opens layer 3 without the online mode: #/privacy-notice, named Privacy notice and imprint / Datenschutz und Impressum (owner\'s decision of 2026-12-26)', async () => {
    await m.render(<FooterPrivacyLink />);
    expect(m.host.querySelector('a')!.getAttribute('href')).toBe('#/privacy-notice');
    expect(text(m.host)).toBe('Privacy notice and imprint');
    await act(async () => i18n.setLanguage('de'));
    expect(text(m.host)).toBe('Datenschutz und Impressum');
  });
});
