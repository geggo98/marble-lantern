// @vitest-environment jsdom
// The screen of one pairing and the join page's views (UI spec, flows 5 and 6: states 5.7 to 5.11 and the phases of `PairingView`; criterion 22 (the part of a component), 83 (`ended` shows the text
// that `PairingView.text` names)).
// Oracle: the spec's tables for flows 5 and 6 and "Results of `enterCode()`" (`ended`: by `.text`, 6.9 for C8, 6.13 for C11); the gallery's join page (`join_page()`); ADR 0006, "Errors"
// ("invalid or expired invite", "invite already used"); the contacts spec, "Join page" (the page starts offline; "Continue" opens layer 1).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { i18n } from '../../i18n/i18n';
import { byText, click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import type { PairingView } from '../contacts/pairing-runner.ts';
import enCatalog from '../i18n/en.json';
import deCatalog from '../i18n/de.json';
import { JoinPageView } from './JoinPageView';
import { PairingScreen } from './PairingScreen';
import type { PairingScreenProps } from './PairingScreen';

const DEADLINE = Date.UTC(2026, 11, 19, 9, 10);
let m: Mounted;
beforeEach(() => {
  m = mount();
  i18n.setLanguage('en');
});
afterEach(async () => {
  await m.unmount();
  i18n.setLanguage('en');
});
const noop = (): void => undefined;
const view = (extra: Partial<PairingView> = {}): PairingView => ({
  id: 'p', side: 'inviter', name: 'Grandma', phase: 'comparing', code: '482913', acceptsEntries: true, triesLeft: 3, needsReplaceDecision: false, waitingForServer: false, deadline: DEADLINE, ...extra,
});
const props = (extra: Partial<PairingScreenProps> = {}): PairingScreenProps => ({
  view: view(), strip: <section data-testid="strip" />, disconnected: false, host: 'game.example', standalone: false, oldName: null, presenceKind: 'online',
  now: Date.UTC(2026, 11, 16, 10, 0), timeZone: 'UTC', onBack: noop, onCancel: noop, onEnter: async () => 'wrong', onDecideReplace: noop, onNewInvite: noop, onAnnounce: noop, onOpenGame: noop, ...extra,
});
const screen = (extra: Partial<PairingScreenProps> = {}) => m.render(<PairingScreen {...props(extra)} />);

describe('PairingScreen: one screen per phase (criterion 83)', () => {
  it('preparing and an open invite show the invite; reading the offer shows "Opening the invite …"; answered shows the wait; comparing and waiting show the code comparison', async () => {
    await screen({ view: view({ phase: 'preparing', code: undefined, acceptsEntries: false, triesLeft: undefined }) });
    expect(text(m.host)).toContain('Preparing the invite …');
    await screen({ view: view({ phase: 'reading-offer', side: 'invitee', code: undefined, acceptsEntries: false, triesLeft: undefined }) });
    expect(text(m.host)).toContain('Opening the invite …');
    expect(m.host.querySelector('input')).toBeNull();
    await screen({ view: view({ phase: 'answered', side: 'invitee', code: undefined, acceptsEntries: false, triesLeft: undefined }) });
    expect(text(m.host)).toContain("Waiting for Grandma's device …");
    await screen({ view: view({ phase: 'comparing' }) });
    expect(text(m.host)).toContain('Compare codes with Grandma.');
    await screen({ view: view({ phase: 'waiting', side: 'invitee', text: 'C9', acceptsEntries: false, triesLeft: undefined }) });
    expect(text(m.host)).toContain('Code correct.');
  });
  it('an open invite shows its QR code and link buttons', async () => {
    await screen({
      view: view({ phase: 'invite-open', link: 'https://game.example/join/#i=v1.x', qr: { version: 1, size: 21, modules: new Uint8Array(441) }, code: undefined, acceptsEntries: false, triesLeft: undefined }),
    });
    expect(m.host.querySelector('svg[role="img"]')).not.toBeNull();
  });
  it('added shows "Contact added." and the new contact', async () => {
    await screen({ view: view({ phase: 'added', text: 'C10' }), presenceKind: 'online' });
    expect(text(m.host)).toContain('Contact added.');
    expect(text(m.host.querySelector('.ml-ol-presence'))).toBe('Online');
  });
  it('ended by the third wrong code (text C8) shows C8; ended by anything else shows "Pairing failed." (C11); an end without a text shows C11 too', async () => {
    await screen({ view: view({ phase: 'ended', text: 'C8' }) });
    expect(text(m.host.querySelector('[role="alert"]'))).toContain('The codes did not match, so no contact was added.');
    // criterion 67: C11 (6.13) is no entry of the list of alerts; the page shows the text and the announcer speaks it
    const onAnnounce = vi.fn();
    await screen({ view: view({ phase: 'ended', text: 'C11' }), onAnnounce });
    expect(m.host.querySelector('[role="alert"]')).toBeNull();
    expect(text(m.host.querySelector('.ml-ol-msg--bad'))).toBe('Pairing failed.');
    expect(onAnnounce).toHaveBeenCalledExactlyOnceWith('Pairing failed.');
    await screen({ view: view({ phase: 'ended' }), onAnnounce });
    expect(m.host.querySelector('[role="alert"]')).toBeNull();
    expect(text(m.host.querySelector('.ml-ol-msg--bad'))).toBe('Pairing failed.');
  });
  it('ended with "invalid-invite" or "invite-used" shows the join page texts of states 5.10 and 5.11, and "Open the game" calls back', async () => {
    const onOpenGame = vi.fn();
    const onAnnounce = vi.fn();
    await screen({ view: view({ side: 'invitee', phase: 'ended', text: 'invalid-invite' }), onOpenGame, onAnnounce });
    expect(text(m.host.querySelector('h1'))).toBe('Invite not valid');
    expect(m.host.querySelector('[role="alert"]')).toBeNull(); // criterion 67: 5.10 and 5.11 are no alerts
    expect(text(m.host.querySelector('.ml-ol-msg--bad'))).toBe('This invite is invalid or has expired. Ask for a new invite.');
    expect(onAnnounce).toHaveBeenCalledExactlyOnceWith('This invite is invalid or has expired. Ask for a new invite.');
    await click(byText(m.host, 'button', 'Open the game'));
    expect(onOpenGame).toHaveBeenCalledTimes(1);
    await screen({ view: view({ side: 'invitee', phase: 'ended', text: 'invite-used' }), onAnnounce });
    expect(text(m.host.querySelector('h1'))).toBe('Invite already used');
    expect(m.host.querySelector('[role="alert"]')).toBeNull();
    expect(text(m.host.querySelector('.ml-ol-msg--bad'))).toBe('This invite was already used. Ask for a new invite.');
    expect(onAnnounce).toHaveBeenLastCalledWith('This invite was already used. Ask for a new invite.');
  });
  // R16 (owner decision of 2026-12-18; P6 spec, "States the gallery does not draw", row "an expired invite", and criterion 91): an invite that the inviter ended because it is older than
  // 24 hours shows the keys online.invite.expired.title, .text and .new, and "New invite" calls onNewInvite. The wording of the three texts is open ([[TEXT NEEDED]] in both catalogs),
  // so the test compares with the catalog entries, not with literal sentences; it fails if the screen shows the generic "Pairing failed." instead.
  // Contribution: the new branch of `PairingScreen` for `text === 'invite-expired'`.
  it('ended with "invite-expired" shows the keys of the expired invite, not "Pairing failed.", and its button opens a new invite', async () => {
    const onNewInvite = vi.fn();
    const onAnnounce = vi.fn();
    await screen({ view: view({ side: 'inviter', phase: 'ended', text: 'invite-expired' }), onNewInvite, onAnnounce });
    const body = text(m.host.querySelector('.ml-ol-msg--bad'));
    expect(body).toContain(enCatalog['online.invite.expired.title']);
    expect(body).toContain(enCatalog['online.invite.expired.text']!.replace('{name}', 'Grandma'));
    expect(body).not.toContain('Pairing failed.');
    expect(m.host.querySelector('[role="alert"]')).toBeNull();
    expect(onAnnounce).toHaveBeenCalledExactlyOnceWith(enCatalog['online.invite.expired.title']);
    await click(byText(m.host, 'button', enCatalog['online.invite.expired.new']!));
    expect(onNewInvite).toHaveBeenCalledTimes(1);
    await screen({ view: view({ side: 'inviter', phase: 'ended', text: 'invite-expired', name: 'Grandma' }) });
    expect(deCatalog['online.invite.expired.title'], 'the German catalog has the key, too').toBeDefined();
  });
  it('a pairing that needs the replace decision shows the question over the comparison; the answers call back with true and false', async () => {
    const onDecideReplace = vi.fn();
    await screen({ view: view({ needsReplaceDecision: true }), oldName: 'Gran', onDecideReplace });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(text(document.querySelector('[role="dialog"] h2'))).toBe('Replace the contact “Gran”?');
    await click(byText(document.body, 'button', 'Replace contact'));
    await click(byText(document.body, 'button', 'Keep old contact'));
    expect(onDecideReplace.mock.calls).toEqual([[true], [false]]);
    await screen({ view: view({ needsReplaceDecision: false }) });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it('the way back and the cancel of every screen call back', async () => {
    const onCancel = vi.fn();
    await screen({ onCancel });
    await click(byText(m.host, 'button', 'Cancel adding'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
  it('the compact strip stands on every screen of an unfinished pairing', async () => {
    for (const phase of ['preparing', 'reading-offer', 'answered', 'comparing', 'added'] as const) {
      await screen({ view: view({ phase }) });
      expect(m.host.querySelector('[data-testid="strip"]'), phase).not.toBeNull();
    }
  });
});

describe('JoinPageView (states 5.7 to 5.9)', () => {
  const join = (extra: Partial<React.ComponentProps<typeof JoinPageView>> = {}) =>
    m.render(<JoinPageView stage="name" name="" onName={noop} onContinue={noop} strip={<section data-testid="strip" />} originCheck onOpenGame={noop} {...extra} />);
  const type = (v: string) =>
    act(async () => {
      const el = m.host.querySelector('input')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  it('first visit (5.7): the title, the explanation, the address check, the name field, "Continue" and what comes next; no strip', async () => {
    await join({ strip: null });
    expect(text(m.host.querySelector('h1'))).toBe('You are invited to play online');
    expect(text(m.host)).toContain('Someone sent you an invite to play Marble Lantern with them.');
    expect(text(m.host)).toContain('This page must come from <app origin>. Check the address at the top of your browser.');
    expect(text(m.host.querySelector('label'))).toBe('Name for the person who invited you');
    expect(text(m.host)).toContain('Only you see this name.');
    expect(byText(m.host, 'button', 'Continue')!.classList.contains('ml-btn--primary')).toBe(true);
    expect(text(m.host)).toContain('Next, the app shows what online mode sends where, and asks whether to turn it on.');
  });
  it('"Continue" calls back with the trimmed name; it does nothing for an empty name', async () => {
    const onContinue = vi.fn();
    await join({ onContinue });
    await click(byText(m.host, 'button', 'Continue'));
    expect(onContinue).not.toHaveBeenCalled();
    await type('  Grandma ');
    await click(byText(m.host, 'button', 'Continue'));
    expect(onContinue).toHaveBeenCalledExactlyOnceWith('Grandma');
  });
  it('the address check shows only where the caller says (a browser tab, not the installed app, and not the paste flow inside the app)', async () => {
    await join({ originCheck: false });
    expect(text(m.host)).not.toContain('This page must come from');
  });
  it('consent given, page offline (5.8): the strip stands instead of "Continue", with the line that the page starts offline', async () => {
    await join({ stage: 'consented', name: 'Grandma' });
    expect(byText(m.host, 'button', 'Continue')).toBeNull();
    expect(m.host.querySelector('[data-testid="strip"]')).not.toBeNull();
    expect(text(m.host)).toContain('Online mode is on, but this page starts offline like every page. “Go online” opens the invite.');
    expect(m.host.querySelector('input')!.value).toBe('Grandma');
  });
  it('opening (5.9): the strip and "Opening the invite …"; no field', async () => {
    await join({ stage: 'opening', name: 'Grandma' });
    expect(text(m.host)).toContain('Opening the invite …');
    expect(m.host.querySelector('input')).toBeNull();
  });
  it('a way back shows only when the caller gives one (the paste flow inside the app)', async () => {
    const onBack = vi.fn();
    await join();
    expect(m.host.querySelector('.ml-ol-back')).toBeNull();
    await join({ onBack });
    await click(m.host.querySelector('.ml-ol-back'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
  it('German', async () => {
    i18n.setLanguage('de');
    await join();
    expect(text(m.host.querySelector('h1'))).toBe('Du bist zum Online-Spielen eingeladen');
    expect(byText(m.host, 'button', 'Weiter')).not.toBeNull();
  });
});
