// @vitest-environment jsdom
// The connection strip (UI spec, "Shared components", flows 1, 3 and 10; criteria 15, 16 and 17; owner decisions D10 and D11).
// Oracle: the gallery states 1.2, 1.5, 1.6, 3.1, 3.2, 3.3, 3.4, 10.1, 10.5 (titles, buttons) and ADR 0007 W-WAIT, W-ENDED, W-TAB (details); design rule 3 of the gallery README: "No countdown sits
// in a live region. The strip is a region named by its title. The page has one polite announcer, which gets one sentence per change of state. A remaining time is plain text"; criterion 17.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { i18n } from '../../i18n/i18n';
import type { Activation } from '../gate.ts';
import type { ConnectionState } from '../gate.ts';
import { click, mount, tick, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { ConnectionStrip } from './ConnectionStrip';
import type { ConnectionStripProps } from './ConnectionStrip';
import { translateIn } from '../i18n/index';
import { formatLocalTime, nextUtcMidnight } from './time';

const OFF: Activation = { kind: 'offline-default', leaderGone: false };
const ON: Activation = { kind: 'online' };
let m: Mounted;
let handlers: Pick<ConnectionStripProps, 'onGoOnline' | 'onGoOffline' | 'onReconnect' | 'onPlayHere' | 'onConnectThisTab'>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date('2026-12-16T10:00:00Z'));
  m = mount();
  i18n.setLanguage('en');
  handlers = { onGoOnline: vi.fn(), onGoOffline: vi.fn(), onReconnect: vi.fn(), onPlayHere: vi.fn(), onConnectThisTab: vi.fn() };
});
afterEach(async () => {
  await m.unmount();
  i18n.setLanguage('en');
  vi.useRealTimers();
});
const strip = async (activation: Activation, connection: ConnectionState | null, extra: Partial<ConnectionStripProps> = {}): Promise<void> =>
  m.render(<ConnectionStrip activation={activation} connection={connection} {...handlers} {...extra} />);
const titleOf = (): string => text(m.host.querySelector('.ml-ol-conn__title'));
const buttons = (): string[] => [...m.host.querySelectorAll('.ml-ol-conn__act button')].map((b) => text(b));

describe('the states of the strip: title, detail and buttons (criterion 15)', () => {
  const rows: [string, Activation, ConnectionState | null, string, string, string[]][] = [
    ['1.2 offline', OFF, null, 'You are offline', 'The app starts offline each time you open it.', ['Go online']],
    ['1.6 leader gone', { kind: 'offline-default', leaderGone: true }, null, 'This tab is offline now', 'The other tab that kept this app online is closed or offline.', ['Go online']],
    ['connecting', ON, { kind: 'connecting', attempt: 1 }, 'Connecting', '', ['Go offline']],
    ['3.3 online', ON, { kind: 'online' }, 'You are online', 'Your contacts can see that you are online.', ['Go offline']],
    ['1.5 follower', ON, { kind: 'follower' }, 'Online through another tab', 'You are online through another tab of this app. Games run in that tab. If you play here, a game in the other tab stops, and you can resume it here.', ['Play online in this tab', 'Go offline']],
    ['10.1 unreachable', ON, { kind: 'unreachable' }, 'Not connected', 'The app could not reach the server.', ['Reconnect', 'Go offline']],
    ['ended: idle', ON, { kind: 'ended', cause: 'idle' }, 'Not connected', 'You were disconnected after 30 minutes without activity.', ['Reconnect', 'Go offline']],
    ['ended: traffic', ON, { kind: 'ended', cause: 'traffic' }, 'Not connected', 'The server ended the connection because the app sent more data than a game needs.', ['Reconnect', 'Go offline']],
    ['ended: delay', ON, { kind: 'ended', cause: 'delay' }, 'Not connected', 'The server ended the connection because the app did not wait. This is a fault of the app.', ['Reconnect', 'Go offline']],
    ['10.5 replaced', ON, { kind: 'replaced' }, 'Online somewhere else', 'Another device or browser uses the same online identity and took over the connection. This tab is not connected.', ['Connect this tab', 'Go offline']],
  ];
  it.each(rows)('%s', async (_n, a, c, title, detail, btns) => {
    await strip(a, c);
    expect(titleOf()).toBe(title);
    expect(text(m.host.querySelector('.ml-ol-conn__detail'))).toBe(detail);
    expect(buttons()).toEqual(btns);
  });
  it('the German strip: titles and buttons', async () => {
    await act(async () => i18n.setLanguage('de'));
    await strip(OFF, null);
    expect(titleOf()).toBe('Du bist offline');
    expect(buttons()).toEqual(['Online gehen']);
    await strip(ON, { kind: 'unreachable' });
    expect(buttons()).toEqual(['Neu verbinden', 'Offline gehen']);
  });
  it('the relay-limit line names the time when the limits restart: the next midnight UTC, in the local time of the player (W-ENDED)', async () => {
    await strip(ON, { kind: 'ended', cause: 'relay-limit' }, { timeZone: 'Europe/Berlin' });
    expect(text(m.host.querySelector('.ml-ol-conn__detail'))).toContain('These limits start again at 01:00 at the latest;');
    expect(text(m.host.querySelector('.ml-ol-conn__detail'))).not.toContain('{time}');
  });
  it('is a region named by its title, never a live region; "Reconnect" has the primary look', async () => {
    await strip(ON, { kind: 'unreachable' });
    const section = m.host.querySelector('section')!;
    const labelled = section.getAttribute('aria-labelledby')!;
    expect(m.host.querySelector(`#${labelled}`)?.textContent).toBe('Not connected');
    expect(section.querySelector('[role="status"], [role="alert"], [aria-live]')).toBeNull();
    expect(section.hasAttribute('role')).toBe(false);
    expect(m.host.querySelector('.ml-ol-conn__act .ml-btn--primary')?.textContent).toContain('Reconnect');
    expect(section.hasAttribute('data-needs-user')).toBe(true);
  });
  it('the compact form has its own class', async () => {
    await strip(ON, { kind: 'online' }, { compact: true });
    expect(m.host.querySelector('.ml-ol-conn--compact')).not.toBeNull();
    await strip(ON, { kind: 'online' });
    expect(m.host.querySelector('.ml-ol-conn--compact')).toBeNull();
  });
});

describe('the buttons call the callbacks and nothing else (criterion 16; owner decision D8: only a click connects)', () => {
  it.each([
    ['Go online', OFF, null, 'onGoOnline'],
    ['Go offline', ON, { kind: 'online' } as ConnectionState, 'onGoOffline'],
    ['Reconnect', ON, { kind: 'waiting', cause: 'network', retryAt: Date.now() + 9000 } as ConnectionState, 'onReconnect'],
    ['Play online in this tab', ON, { kind: 'follower' } as ConnectionState, 'onPlayHere'],
    ['Connect this tab', ON, { kind: 'replaced' } as ConnectionState, 'onConnectThisTab'],
  ] as const)('"%s" calls %s once', async (label, a, c, handler) => {
    await strip(a, c);
    expect(handlers[handler]).not.toHaveBeenCalled(); // showing the strip never presses anything
    await click([...m.host.querySelectorAll('.ml-ol-conn__act button')].find((b) => text(b) === label)!);
    expect(handlers[handler]).toHaveBeenCalledTimes(1);
    for (const other of Object.keys(handlers) as (keyof typeof handlers)[]) if (other !== handler) expect(handlers[other]).not.toHaveBeenCalled();
  });
});

describe('the waiting step (3.1, 3.2, 10.2; criterion 17)', () => {
  const delayed = (secs: number): ConnectionState => ({ kind: 'delayed', attempt: 1, readyAt: Date.now() + secs * 1000 });
  it('shows the remaining seconds as plain text in the ring and in the detail, and counts down once a second', async () => {
    const onAnnounce = vi.fn();
    await strip(ON, delayed(3), { onAnnounce });
    expect(text(m.host.querySelector('.ml-ol-ring__num'))).toBe('3');
    expect(text(m.host.querySelector('.ml-ol-conn__detail'))).toContain('Please wait 3 seconds. The server spaces out new connections');
    await tick(1000, vi);
    expect(text(m.host.querySelector('.ml-ol-ring__num'))).toBe('2');
    expect(text(m.host.querySelector('.ml-ol-conn__detail'))).toContain('Please wait 2 seconds.');
    await tick(2000, vi);
    expect(text(m.host.querySelector('.ml-ol-conn__detail'))).toContain('Please wait 0 seconds.');
  });
  it('never puts the seconds into a live region: neither the strip nor an ancestor is one', async () => {
    await strip(ON, delayed(3));
    for (const el of m.host.querySelectorAll('.ml-ol-ring__num, .ml-ol-conn__detail')) {
      expect(el.closest('[role="status"], [role="alert"], [role="log"], [role="timer"], [aria-live]'), el.className).toBeNull();
    }
  });
  it('gives the announcer one sentence at the start of the state, with the starting value, and none for the next seconds', async () => {
    const onAnnounce = vi.fn();
    await strip(ON, delayed(3), { onAnnounce });
    expect(onAnnounce).toHaveBeenCalledTimes(1);
    expect(onAnnounce).toHaveBeenLastCalledWith('Connecting. Please wait 3 seconds.');
    await tick(2000, vi);
    expect(onAnnounce).toHaveBeenCalledTimes(1);
  });
  it('announces again when the state changes (online), and for a new waiting step with its own starting value', async () => {
    const onAnnounce = vi.fn();
    await strip(ON, delayed(3), { onAnnounce });
    await strip(ON, { kind: 'online' }, { onAnnounce });
    expect(onAnnounce).toHaveBeenLastCalledWith('You are online. Your contacts can see that you are online.');
    await strip(ON, delayed(42), { onAnnounce });
    expect(onAnnounce).toHaveBeenLastCalledWith('Connecting. Please wait 42 seconds.');
    expect(onAnnounce).toHaveBeenCalledTimes(3);
  });
  it('a wait longer than 3 seconds draws the ring in dashes (3.2, 10.2); a short one does not', async () => {
    await strip(ON, delayed(3));
    expect(m.host.querySelector('.ml-ol-conn')!.hasAttribute('data-busy')).toBe(false);
    await strip(ON, delayed(48));
    expect(m.host.querySelector('.ml-ol-conn')!.hasAttribute('data-busy')).toBe(true);
  });
  it('the dashed ring starts one second above the usual wait: 3 s is the ON point, 4 s the OFF point (spec, state 3.2: "a total wait above 3 s")', async () => {
    await strip(ON, delayed(4));
    expect(m.host.querySelector('.ml-ol-conn')!.hasAttribute('data-busy')).toBe(true);
    await strip(ON, delayed(3));
    expect(m.host.querySelector('.ml-ol-conn')!.hasAttribute('data-busy')).toBe(false);
  });
  it('rounds the remaining time up: a wait of 2.5 s still says 3 seconds, so a wait is never announced as shorter than it is', async () => {
    await strip(ON, { kind: 'delayed', attempt: 1, readyAt: Date.now() + 2500 });
    expect(text(m.host.querySelector('.ml-ol-ring__num'))).toBe('3');
    await tick(1000, vi); // 1.5 s left: rounded up 2, rounded down 1
    expect(text(m.host.querySelector('.ml-ol-ring__num'))).toBe('2');
  });
  it('the bar keeps the total of the wait while the seconds run down: the fill grows, the ring and the bar never restart', async () => {
    await strip(ON, delayed(60));
    expect(m.host.querySelector('progress')!.getAttribute('max')).toBe('60');
    expect(m.host.querySelector('progress')!.getAttribute('value')).toBe('0');
    await tick(10_000, vi);
    expect(m.host.querySelector('progress')!.getAttribute('max')).toBe('60');
    expect(m.host.querySelector('progress')!.getAttribute('value')).toBe('10');
    expect(text(m.host.querySelector('.ml-ol-ring__num'))).toBe('50');
  });
  it('a new wait of the same state (the next attempt: a new readyAt) announces again with its own starting value', async () => {
    const onAnnounce = vi.fn();
    await strip(ON, delayed(3), { onAnnounce });
    await strip(ON, { kind: 'delayed', attempt: 2, readyAt: Date.now() + 9000 }, { onAnnounce });
    expect(onAnnounce).toHaveBeenCalledTimes(2);
    expect(onAnnounce).toHaveBeenLastCalledWith('Connecting. Please wait 9 seconds.');
  });
  it('only the one action that the state asks for has the primary look', async () => {
    await strip(ON, { kind: 'unreachable' });
    expect(m.host.querySelectorAll('.ml-ol-conn__act .ml-btn--primary')).toHaveLength(1);
    await strip(ON, { kind: 'online' });
    expect(m.host.querySelectorAll('.ml-ol-conn__act .ml-btn--primary')).toHaveLength(0);
  });
  it('the bar repeats the ring and is hidden from screen readers', async () => {
    await strip(ON, delayed(60));
    const bar = m.host.querySelector('progress')!;
    expect(bar.getAttribute('aria-hidden')).toBe('true');
    expect(bar.getAttribute('max')).toBe('60');
  });
});

describe('the lost state counts to the next try (3.4)', () => {
  it('says in how many seconds the app tries again, as plain text, and announces the starting value once', async () => {
    const onAnnounce = vi.fn();
    await strip(ON, { kind: 'waiting', cause: 'network', retryAt: Date.now() + 8000 }, { onAnnounce });
    expect(text(m.host.querySelector('.ml-ol-conn__detail'))).toBe('The connection was lost. The app tries again in 8 seconds.');
    expect(onAnnounce).toHaveBeenLastCalledWith('Connection lost. The app tries again in 8 seconds.');
    await tick(3000, vi);
    expect(text(m.host.querySelector('.ml-ol-conn__detail'))).toBe('The connection was lost. The app tries again in 5 seconds.');
    expect(onAnnounce).toHaveBeenCalledTimes(1);
  });
});

describe('time helpers', () => {
  it('nextUtcMidnight is the 00:00 UTC that follows now, also exactly at midnight', () => {
    expect(new Date(nextUtcMidnight(Date.parse('2026-12-16T10:00:00Z'))).toISOString()).toBe('2026-12-17T00:00:00.000Z');
    expect(new Date(nextUtcMidnight(Date.parse('2026-12-16T23:59:59.999Z'))).toISOString()).toBe('2026-12-17T00:00:00.000Z');
    expect(new Date(nextUtcMidnight(Date.parse('2026-12-17T00:00:00.000Z'))).toISOString()).toBe('2026-12-18T00:00:00.000Z');
  });
  it('formatLocalTime writes the time in the zone and the format of the language', () => {
    const t = Date.parse('2026-12-17T00:00:00Z');
    expect(formatLocalTime(t, 'en', 'Europe/Berlin')).toBe('01:00');
    expect(formatLocalTime(t, 'de', 'Europe/Berlin')).toBe('01:00');
    expect(formatLocalTime(t, 'en', 'America/New_York')).toBe('19:00');
  });
});

// The failed activation (owner's answers of 2026-12-18 to open questions 22 and 23; criteria 89 and 90).
// Oracle: UI spec, "States the gallery does not draw", rows "a failed Go online" ("Try again" is an activation click and calls `goOnline()`) and "a shared origin" ("without Go online and without Try again");
// the texts are still to be written (keys with `[[TEXT NEEDED]]`), so the tests compare with the catalog entry of the key, not with a literal.
// Contribution: the rendering of `failure`, the button "Try again" and its callback.
describe('a failed activation', () => {
  const t = (key: Parameters<typeof translateIn>[1]): string => translateIn('en', key);
  it.each([
    ['network-tier', 'online.strip.activation_failed.network_tier'],
    ['consent-probe', 'online.strip.activation_failed.consent_probe'],
    ['store', 'online.strip.activation_failed.store'],
  ] as const)('%s: the title, the line of that reason and one button "Try again", which calls onGoOnline once', async (reason, detailKey) => {
    await strip(OFF, null, { failure: reason });
    expect(titleOf()).toBe(t('online.strip.activation_failed.title'));
    expect(text(m.host.querySelector('.ml-ol-conn__detail'))).toBe(t(detailKey));
    expect(buttons()).toEqual([t('online.strip.activation_failed.retry')]);
    await click(m.host.querySelector('.ml-ol-conn__act button')!);
    expect(handlers.onGoOnline).toHaveBeenCalledTimes(1);
    expect(handlers.onGoOffline).not.toHaveBeenCalled();
  });
  it('the three reasons show three different lines', async () => {
    const lines = new Set<string>();
    for (const reason of ['network-tier', 'consent-probe', 'store'] as const) {
      await strip(OFF, null, { failure: reason });
      lines.add(text(m.host.querySelector('.ml-ol-conn__detail')));
    }
    expect(lines.size).toBe(3);
  });
  it('the shared origin: its title and detail and no button', async () => {
    await strip(OFF, null, { failure: 'shared-origin' });
    expect(titleOf()).toBe(t('online.strip.shared_origin.title'));
    expect(text(m.host.querySelector('.ml-ol-conn__detail'))).toBe(t('online.strip.shared_origin.detail'));
    expect(buttons()).toEqual([]);
  });
  it('the announcer gets the title and the line once', async () => {
    const onAnnounce = vi.fn();
    await strip(OFF, null, { failure: 'store', onAnnounce });
    expect(onAnnounce).toHaveBeenCalledTimes(1);
    expect(onAnnounce).toHaveBeenLastCalledWith(`${t('online.strip.activation_failed.title')}. ${t('online.strip.activation_failed.store')}`);
  });
  it('without a failure the strip is the offline strip (the control of the tests above)', async () => {
    await strip(OFF, null, { failure: null });
    expect(titleOf()).toBe('You are offline');
    expect(buttons()).toEqual(['Go online']);
  });
});
