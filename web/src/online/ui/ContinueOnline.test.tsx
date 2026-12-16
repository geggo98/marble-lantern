// @vitest-environment jsdom
/**
 * The online parts of the dialog "Continue this game?" (UI spec, flow 11, states 11.1, 11.5, 11.6, 11.10, 12.8; criteria 49, 51).
 * Oracle: "ContinueOnline calls probeConsent() itself. It renders the source name, the AI mark of the shown ply, 'Challenge a contact' and the reload line with 'Go online'"; 11.6: "ContinueOnline renders nothing:
 * probeConsent() off or null; the same rendering while the local tier loads"; 11.5: the same dialog for a link from a live game, from a friend and for a reload, with "Challenge a contact" because the online mode is on and no
 * "Was this an online game?" line; 11.10: after a reload, with the online mode on, the line "Was this an online game? Go online to resume it." and its button "Go online" (the click of D8); "The levels travel in memory
 * ... the same address after a reload shows no AI marks"; the ply of the mark is the ply that the step control shows (the move that led to the shown position: index ply - 1).
 * Contribution: `ContinueSource`, `ContinueNotice`, `ContinueChallenge` and `continue-request.ts`.
 */
import 'fake-indexeddb/auto';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { byText, click, flush, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { CONSENT_VERSION } from '../consent.ts';
import { optIn, optOut } from '../contacts/store.ts';
import { freshIndexedDb, rawGet, rawPut } from '../contacts/testing.ts';
import { ContinueChallenge, ContinueNotice, ContinueSource } from './ContinueOnline';
import { clearContinue, peekContinue } from './continue-request';
import { forgetOpenedGame, rememberOpenedGame } from './opened-game';

const goOnline = vi.hoisted(() => vi.fn(async () => ({ kind: 'ready' })));
vi.mock('./load-network', () => ({ goOnline }));
// the activation state of the tab: the real gate stays offline here; one test puts it online
const gate = vi.hoisted(() => ({ kind: 'offline-default' as 'offline-default' | 'online' }));
vi.mock('../gate.ts', async (orig) => ({ ...(await orig<typeof import('../gate.ts')>()), activation: () => ({ kind: gate.kind }) as never }));

let m: Mounted;
beforeEach(() => {
  freshIndexedDb();
  m = mount();
  i18n.setLanguage('en');
  forgetOpenedGame();
  clearContinue();
  goOnline.mockClear();
  gate.kind = 'offline-default';
  window.location.hash = '#g=v1.AgvAAA';
});
afterEach(async () => {
  await m.unmount();
  i18n.setLanguage('en');
});
const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await flush();
};
const MOVES = [1, 2, 3, 4];
const VARIANT = { jump: 'adjacent', players: 2 } as const;

describe('"Challenge a contact" (11.5, 11.6, 11.9; criterion 51)', () => {
  it('shows only while the online mode is on with the current consent', async () => {
    await optIn('en');
    await m.render(<ContinueChallenge moves={MOVES} variant={VARIANT} ply={4} />);
    await settle();
    expect(byText(m.host, 'button', 'Challenge a contact')).not.toBeNull();
  });
  it('shows nothing where no database exists, while the mode is off, and while it is paused after a material change (11.6)', async () => {
    // each state mounts a fresh component: the consent is probed when it mounts
    await m.render(<ContinueChallenge key="none" moves={MOVES} variant={VARIANT} ply={4} />);
    await settle();
    expect(m.host.textContent).toBe(''); // no database
    await optIn('en');
    await optOut();
    await m.render(<ContinueChallenge key="off" moves={MOVES} variant={VARIANT} ply={4} />);
    await settle();
    expect(m.host.textContent).toBe(''); // off, data kept
    await optIn('en');
    await m.render(<ContinueChallenge key="on" moves={MOVES} variant={VARIANT} ply={4} />);
    await settle();
    expect(m.host.textContent).not.toBe(''); // the control: with the consent current the same component does show (the test sees a change)
    const record = (await rawGet<{ consentVersion: number }>('meta', 'consent'))!;
    await rawPut('meta', { ...record, consentVersion: CONSENT_VERSION - 1 }, 'consent');
    await m.render(<ContinueChallenge key="paused" moves={MOVES} variant={VARIANT} ply={4} />);
    await settle();
    expect(m.host.textContent).toBe(''); // paused
  });
  it('shows nothing before the consent probe has answered (the local tier is loading)', async () => {
    await optIn('en');
    await m.render(<ContinueChallenge moves={MOVES} variant={VARIANT} ply={4} />);
    expect(m.host.textContent).toBe('');
    await settle();
    expect(m.host.textContent).not.toBe('');
  });
  it('a tap asks the lobby to challenge with the first `ply` moves and the variant, and goes there; it sends nothing and connects nothing (D8)', async () => {
    await optIn('en');
    await m.render(<ContinueChallenge moves={MOVES} variant={VARIANT} ply={2} />);
    await settle();
    await click(byText(m.host, 'button', 'Challenge a contact'));
    expect(peekContinue()).toEqual({ moves: [1, 2], variant: VARIANT });
    expect(window.location.hash).toBe('#/online');
    expect(goOnline).not.toHaveBeenCalled();
  });
  it('reads German', async () => {
    i18n.setLanguage('de');
    await optIn('en');
    await m.render(<ContinueChallenge moves={MOVES} variant={VARIANT} ply={4} />);
    await settle();
    expect(byText(m.host, 'button', 'Einen Kontakt herausfordern')).not.toBeNull();
  });
});

describe('the request for a continued challenge (continue-request.ts)', () => {
  it('keeps its own copy of the moves, and clears on request', async () => {
    const moves = [1, 2];
    const { requestContinue } = await import('./continue-request');
    requestContinue({ moves, variant: VARIANT });
    moves.push(3);
    expect(peekContinue()?.moves).toEqual([1, 2]);
    clearContinue();
    expect(peekContinue()).toBeNull();
  });
});

describe('the source line and the AI mark (12.8, 11.1; criterion 49)', () => {
  const ADDRESS = '#g=v1.AgvAAA';
  it('names the game that was opened, and shows the mark of the shown ply when its move was made with AI help', async () => {
    rememberOpenedGame({ address: ADDRESS, levels: [0, 2, 1, 0], sourceName: 'Climbing club' });
    await m.render(<ContinueSource address={ADDRESS} ply={2} />);
    expect(text(m.host.querySelector('.ml-ol-source'))).toContain('From your game with Climbing club');
    expect(m.host.querySelector('[data-move-mark]')?.getAttribute('aria-label')).toBe('made with AI help');
    expect(text(m.host.querySelector('[data-move-mark]'))).toBe('AI');
  });
  it('shows no mark when the shown ply was made without AI help: the move before it (index ply - 1) counts, not the next one', async () => {
    rememberOpenedGame({ address: ADDRESS, levels: [0, 2, 1, 0], sourceName: 'Climbing club' });
    for (const ply of [1, 3, 4]) {
      await m.render(<ContinueSource address={ADDRESS} ply={ply} />);
      expect(m.host.querySelector('[data-move-mark]'), `ply ${ply}`).toBeNull();
    }
    await m.render(<ContinueSource address={ADDRESS} ply={2} />);
    expect(m.host.querySelector('[data-move-mark]')).not.toBeNull();
  });
  it('shows no mark at ply 0 and none for a move that is "not recorded" (3)', async () => {
    rememberOpenedGame({ address: ADDRESS, levels: [3, 2], sourceName: 'Office' });
    await m.render(<ContinueSource address={ADDRESS} ply={0} />);
    expect(m.host.querySelector('[data-move-mark]')).toBeNull();
    await m.render(<ContinueSource address={ADDRESS} ply={1} />);
    expect(m.host.querySelector('[data-move-mark]')).toBeNull();
  });
  it('shows nothing for another address, and nothing after a reload (the memory is gone)', async () => {
    rememberOpenedGame({ address: ADDRESS, levels: [2], sourceName: 'Office' });
    await m.render(<ContinueSource address="#g=v1.AgvAAB" ply={1} />);
    expect(m.host.textContent).toBe('');
    forgetOpenedGame(); // what a reload does to module memory
    await m.render(<ContinueSource address={ADDRESS} ply={1} />);
    expect(m.host.textContent).toBe('');
  });
  it('reads German', async () => {
    i18n.setLanguage('de');
    rememberOpenedGame({ address: ADDRESS, levels: [2], sourceName: 'Kletterclub' });
    await m.render(<ContinueSource address={ADDRESS} ply={1} />);
    expect(text(m.host)).toContain('Aus deinem Spiel mit Kletterclub');
    expect(text(m.host.querySelector('[data-move-mark]'))).toBe('KI');
  });
});

describe('the line after a reload (11.10)', () => {
  it('says "Was this an online game? Go online to resume it." with the button "Go online" while the mode is on, this tab is offline and the page was reloaded', async () => {
    await optIn('en');
    await m.render(<ContinueNotice reloaded />);
    await settle();
    expect(text(m.host.querySelector('[role="note"]'))).toContain('Was this an online game? Go online to resume it.');
    expect(byText(m.host, 'button', 'Go online')).not.toBeNull();
  });
  it('the button is the activation click of D8: it calls goOnline() in its click handler and opens the lobby', async () => {
    await optIn('en');
    await m.render(<ContinueNotice reloaded />);
    await settle();
    await click(byText(m.host, 'button', 'Go online'));
    expect(goOnline).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('#/online');
  });
  it('does not show for a link that was not reloaded (11.5: the link of a friend or of a live game in a new tab)', async () => {
    await optIn('en');
    await m.render(<ContinueNotice reloaded={false} />);
    await settle();
    expect(m.host.textContent).toBe('');
  });
  it('does not show for a dialog that a later navigation opened ("Open" of the list, Back, a pasted link) in a page that was once reloaded: the reload is of the page load, not of that address', async () => {
    await optIn('en');
    await m.render(<ContinueNotice reloaded fromPageLoad={false} />);
    await settle();
    expect(m.host.textContent).toBe('');
    await m.render(<ContinueNotice reloaded fromPageLoad />);
    await settle();
    expect(byText(m.host, 'button', 'Go online')).not.toBeNull();
  });
  it('does not show in a tab that is online already: there is nothing to go online for', async () => {
    await optIn('en');
    gate.kind = 'online';
    await m.render(<ContinueNotice key="online" reloaded />);
    await settle();
    expect(m.host.textContent).toBe('');
    gate.kind = 'offline-default';
    await m.render(<ContinueNotice key="offline" reloaded />);
    await settle();
    expect(byText(m.host, 'button', 'Go online')).not.toBeNull(); // the control: the same tab, offline, shows the line
  });
  it('does not show while the mode is off, paused or without a database (11.6)', async () => {
    await m.render(<ContinueNotice key="none" reloaded />);
    await settle();
    expect(m.host.textContent).toBe('');
    await optIn('en');
    await optOut();
    await m.render(<ContinueNotice key="off" reloaded />);
    await settle();
    expect(m.host.textContent).toBe('');
    await optIn('en');
    await m.render(<ContinueNotice key="on" reloaded />);
    await settle();
    expect(m.host.textContent).not.toBe(''); // the control: with the consent current the line shows
    const record = (await rawGet<{ consentVersion: number }>('meta', 'consent'))!;
    await rawPut('meta', { ...record, consentVersion: CONSENT_VERSION - 1 }, 'consent');
    await m.render(<ContinueNotice key="paused" reloaded />);
    await settle();
    expect(m.host.textContent).toBe('');
  });
  it('detects a reload by the navigation type of the page by default', async () => {
    await optIn('en');
    const nav = vi.spyOn(performance, 'getEntriesByType');
    nav.mockReturnValue([{ type: 'reload' } as PerformanceNavigationTiming]);
    await m.render(<ContinueNotice key="reload" />);
    await settle();
    expect(byText(m.host, 'button', 'Go online')).not.toBeNull();
    nav.mockReturnValue([{ type: 'navigate' } as PerformanceNavigationTiming]);
    await m.render(<ContinueNotice key="navigate" />);
    await settle();
    expect(byText(m.host, 'button', 'Go online')).toBeNull();
    // a tab that the browser restored (a phone that discarded it) is a reload too: the address brings the game back and the connection is gone
    nav.mockReturnValue([{ type: 'back_forward' } as PerformanceNavigationTiming]);
    await m.render(<ContinueNotice key="back" />);
    await settle();
    expect(byText(m.host, 'button', 'Go online')).not.toBeNull();
    nav.mockRestore();
  });
  void act;
});
