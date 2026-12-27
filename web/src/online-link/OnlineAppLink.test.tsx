// @vitest-environment jsdom
// The link of the offline build to the online version (footer and menu row of the play screen).
// Oracle: the owner's wish of 2026-12-19: "the Pages version must not just disable the online mode, it must point to the online version with a link"; the task's rules: a plain anchor with
// rel='noopener noreferrer' and no referrer; strings only through typed eager i18n keys in German and English, with `[[TEXT NEEDED: purpose]]` placeholders until the writer fills them.
// Owner decision of 2026-12-27 (start-dialog design): the link goes straight to the online lobby of the network version, `<address>#/online`; the variant `start` is the row in the start dialog, whose notice describes the link and is no part of its name.
// Contribution: covers all variants of OnlineAppLink and both languages of the texts; the attribute tests kill a link that leaks the referrer or the window.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { i18n } from '../i18n/i18n';
import { mount, text } from '../online-shell/testing/dom';
import type { Mounted } from '../online-shell/testing/dom';
import { OnlineAppLink } from './OnlineAppLink';
import { linkDe, linkEn } from './texts';

const URL_ = 'https://play.example.test/marble/';
let m: Mounted;
beforeEach(() => {
  m = mount();
  i18n.setLanguage('en');
});
afterEach(async () => {
  await m.unmount();
  i18n.setLanguage('en');
});

describe('the texts', () => {
  it('both languages have the same keys, all under online.link.; a text is a purpose placeholder `[[TEXT NEEDED: purpose]]` until a writer fills it, never empty', () => {
    expect(Object.keys(linkEn).length).toBeGreaterThanOrEqual(2);
    expect(Object.keys(linkDe).sort()).toEqual(Object.keys(linkEn).sort());
    for (const k of Object.keys(linkEn)) {
      expect(k.startsWith('online.link.'), k).toBe(true);
      for (const t of [linkEn[k as keyof typeof linkEn], linkDe[k as keyof typeof linkDe]]) {
        expect(t, k).toBeTruthy();
        if (t!.includes('TEXT NEEDED')) expect(t, k).toMatch(/^\[\[TEXT NEEDED: .+\]\]$/);
      }
    }
  });
});

describe.each(['footer', 'menu', 'start'] as const)('OnlineAppLink, variant %s', (variant) => {
  it('is one plain anchor to the given address: no script, no other element that loads something', async () => {
    await m.render(<OnlineAppLink url={URL_} variant={variant} />);
    const anchors = m.host.querySelectorAll('a');
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.getAttribute('href')).toBe(`${URL_}#/online`);
    expect(m.host.querySelectorAll('script, link, iframe, img, form, button').length).toBe(0);
  });
  it('opens without the opener and without the referrer: rel="noopener noreferrer" and referrerpolicy="no-referrer"', async () => {
    await m.render(<OnlineAppLink url={URL_} variant={variant} />);
    const a = m.host.querySelector('a')!;
    expect((a.getAttribute('rel') ?? '').split(/\s+/).sort()).toEqual(['noopener', 'noreferrer']);
    expect(a.getAttribute('referrerpolicy')).toBe('no-referrer');
  });
  it('shows the notice and the link text of the active language, German too', async () => {
    await m.render(<OnlineAppLink url={URL_} variant={variant} />);
    expect(text(m.host)).toContain(linkEn['online.link.notice' as keyof typeof linkEn]!);
    expect(text(m.host.querySelector('a'))).toBe(linkEn['online.link.anchor' as keyof typeof linkEn]);
    await act(async () => i18n.setLanguage('de'));
    expect(text(m.host)).toContain(linkDe['online.link.notice' as keyof typeof linkDe]!);
    expect(text(m.host.querySelector('a'))).toBe(linkDe['online.link.anchor' as keyof typeof linkDe]);
  });
});

describe('the start variant', () => {
  it('is a row of the start dialog: the notice describes the link and is no part of it', async () => {
    await m.render(<OnlineAppLink url={URL_} variant="start" />);
    const a = m.host.querySelector('a')!;
    const notice = m.host.querySelector(`[id="${a.getAttribute('aria-describedby')}"]`);
    expect(m.host.querySelector('.ml-start__way a.ml-start__way-link')).toBe(a);
    expect(text(notice)).toBe(linkEn['online.link.notice']);
    expect(a.contains(notice)).toBe(false);
  });
});

describe('the variants differ only in the frame', () => {
  it('the footer variant is an inline span, the menu variant a card with a hint, like the row "Online privacy" of signal-URL builds', async () => {
    await m.render(<OnlineAppLink url={URL_} variant="footer" />);
    expect(m.host.querySelector('span.ml-online-link')).not.toBeNull();
    expect(m.host.querySelector('.ml-card')).toBeNull();
    await m.render(<OnlineAppLink url={URL_} variant="menu" />);
    expect(m.host.querySelector('.ml-card.ml-online-link')).not.toBeNull();
    expect(m.host.querySelector('.ml-card .ml-hint')).not.toBeNull();
    expect(m.host.querySelector('.ml-card a.ml-btn')).not.toBeNull();
  });
});
