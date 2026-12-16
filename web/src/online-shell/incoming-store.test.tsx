// @vitest-environment jsdom
// The shell's place for the notice of an incoming challenge (UI spec docs/plans/2026-12-15-online-ui.spec.md, state 7.10 and criterion 30: "An incoming challenge during another screen shows as a
// non-modal notice that moves no element of the page"; design: the notice stands over every screen, the dialog stands in the lobby).
// Oracle: the spec's words for state 7.10 ("`incoming` gains an entry while another screen is open") and ADR 0007, rows S19 ("A challenge arrives") and "Show me online only in the lobby".
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IncomingNoticeHost } from './IncomingNoticeHost';
import { onLobbyRequest, requestLobby, setIncomingNotice, setLobbyShowing } from './incoming-store';
import { mount } from './testing/dom';
import type { Mounted } from './testing/dom';

let m: Mounted;
beforeEach(() => {
  m = mount();
});
afterEach(async () => {
  setIncomingNotice(null);
  setLobbyShowing(false);
  await m.unmount();
});

describe('the host of the notice', () => {
  it('shows nothing until a notice is set, shows it on every screen except the lobby, and takes it away again', async () => {
    await m.render(<IncomingNoticeHost />);
    expect(m.host.textContent).toBe('');
    await import('react').then(({ act }) => act(async () => setIncomingNotice(<p className="the-notice">Hello</p>)));
    expect(m.host.querySelector('.the-notice')).not.toBeNull();
    await import('react').then(({ act }) => act(async () => setLobbyShowing(true)));
    expect(m.host.querySelector('.the-notice')).toBeNull(); // the lobby shows the dialog itself
    await import('react').then(({ act }) => act(async () => setLobbyShowing(false)));
    expect(m.host.querySelector('.the-notice')).not.toBeNull();
    await import('react').then(({ act }) => act(async () => setIncomingNotice(null)));
    expect(m.host.querySelector('.the-notice')).toBeNull();
  });
  it('a request for the lobby reaches the listener once per request, and a stopped listener hears nothing', () => {
    const seen: number[] = [];
    const off = onLobbyRequest(() => seen.push(1));
    requestLobby();
    requestLobby();
    off();
    requestLobby();
    expect(seen).toEqual([1, 1]);
  });
});
