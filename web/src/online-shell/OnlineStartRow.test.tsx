// @vitest-environment jsdom
// The row of the start dialog that leads to the online lobby (network build).
// Oracle: the start-dialog design approved by the owner on 2026-12-27 (variant A): a link to `#/online` with the texts "Online: with friends over the internet" /
// "Online: mit Freunden übers Internet" and, as its description and no part of its name, "Opens the online lobby. You stay offline until you select “Go online” there." /
// "Öffnet die Online-Lobby. Du bleibst offline, bis du dort „Online gehen“ wählst."
// Contribution: covers OnlineStartRow and its two keys in both languages; the description test kills a description that becomes part of the link name.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { i18n } from '../i18n/i18n';
import { OnlineStartRow } from './OnlineStartRow';
import { mount, text } from './testing/dom';
import type { Mounted } from './testing/dom';

let m: Mounted;
beforeEach(() => {
  m = mount();
  i18n.setLanguage('en');
});
afterEach(async () => {
  await m.unmount();
  i18n.setLanguage('en');
});

describe('OnlineStartRow', () => {
  it('is one link to the lobby, described by the hint, in English and German', async () => {
    await m.render(<OnlineStartRow />);
    const links = m.host.querySelectorAll('a');
    expect(links).toHaveLength(1);
    const a = links[0]!;
    const hint = (): Element | null => m.host.querySelector(`[id="${a.getAttribute('aria-describedby')}"]`);
    expect(a.getAttribute('href')).toBe('#/online');
    expect(text(a)).toBe('Online: with friends over the internet');
    expect(text(hint())).toBe('Opens the online lobby. You stay offline until you select “Go online” there.');
    expect(a.contains(hint()), 'the description is no part of the link name').toBe(false);
    await act(async () => i18n.setLanguage('de'));
    expect(text(a)).toBe('Online: mit Freunden übers Internet');
    expect(text(hint())).toBe('Öffnet die Online-Lobby. Du bleibst offline, bis du dort „Online gehen“ wählst.');
  });
});
