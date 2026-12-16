// @vitest-environment jsdom
// What the bridge of the game screen needs of the browser (UI spec, state 8.17: the link to the contact page; the end actions of the result card; "Continue from here": a new tab).
// Oracle: UI spec, "Routes and state" (the Online tab is `#/online`; no address names a contact: the request travels in memory), flow 8 (the end actions: "New challenge", "Back to the lobby"), the game spec
// ("From a live game the continuation opens in a new browser tab, with the address of the live game"). Contribution: kills a lobby link that carries a contact in the address, a request that is lost or
// made for "Back to the lobby", and a new tab that opens without `noopener`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GUIDES_KEY } from '../../guides/preference';
import { takeContactRequest } from '../../online-shell/contact-request';
import { browserBridgeDeps } from './game-bridge-browser';

afterEach(() => {
  void takeContactRequest();
  window.location.hash = '';
  vi.restoreAllMocks();
});

describe('browserBridgeDeps', () => {
  it('the stored help level is the one of the guide card: "Targets" is the stored default, "With evaluation" is ai', () => {
    localStorage.removeItem(GUIDES_KEY);
    expect(browserBridgeDeps().storedHelpLevel!()).toBe('targets');
    localStorage.setItem(GUIDES_KEY, 'eval');
    expect(browserBridgeDeps().storedHelpLevel!()).toBe('ai');
    localStorage.setItem(GUIDES_KEY, 'none');
    expect(browserBridgeDeps().storedHelpLevel!()).toBe('none');
    localStorage.removeItem(GUIDES_KEY);
  });
  it('"Back to the lobby" goes to #/online and asks for nothing; the address names no contact', () => {
    const d = browserBridgeDeps();
    d.goLobby('contact-1');
    expect(window.location.hash).toBe('#/online');
    expect(takeContactRequest()).toBeNull();
    expect(window.location.href).not.toContain('contact-1');
  });
  it('"New challenge" goes to #/online and asks that screen to open the challenge dialog of the contact', () => {
    browserBridgeDeps().goLobby('contact-1', 'challenge');
    expect(window.location.hash).toBe('#/online');
    expect(takeContactRequest()).toEqual({ contactId: 'contact-1', then: 'challenge' });
  });
  it('"Contact page" goes to #/online and asks for the page of the contact', () => {
    browserBridgeDeps().openContactPage('contact-1');
    expect(window.location.hash).toBe('#/online');
    expect(takeContactRequest()).toEqual({ contactId: 'contact-1', then: 'page' });
  });
  it('a new tab opens the address with noopener, and the address of the page is the one that the app keeps current', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    window.location.hash = '#g=v1.abc';
    const d = browserBridgeDeps();
    expect(d.href()).toBe(window.location.href);
    d.openNewTab('https://game.example/#g=v1.abc');
    expect(open).toHaveBeenCalledWith('https://game.example/#g=v1.abc', '_blank', 'noopener');
  });
});
