// The state of the connection strip (UI spec, flows 1, 3 and 10; criteria 15 and 16; owner decisions D10 and D11).
// Oracle: the gallery (core.py `_strip_spec` and the lobby states 1.2, 1.5, 1.6, 3.1, 3.3, 3.4, 10.1, 10.5): which state shows which title, which buttons; criterion 16: "Reconnect shows in
// every state in which the tab is online but not connected; Go offline in every activated state". Exception named in the gallery (10.5): the state "replaced" offers "Connect this tab"
// (takeOver) instead of "Reconnect".
import { describe, expect, it } from 'vitest';
import type { Activation } from '../gate.ts';
import type { ConnectionState } from '../gate.ts';
import { stripViewOf } from './strip-state';
import type { StripId } from './strip-state';

const OFF: Activation = { kind: 'offline-default', leaderGone: false };
const GONE: Activation = { kind: 'offline-default', leaderGone: true };
const ON: Activation = { kind: 'online' };
const view = (activation: Activation, connection: ConnectionState | null, lobbyOnly = false) => stripViewOf({ activation, connection, lobbyOnly });

const CASES: [string, Activation, ConnectionState | null, boolean, StripId, string[]][] = [
  ['offline (1.2)', OFF, null, false, 'offline', ['go-online']],
  ['leader gone (1.6)', GONE, null, false, 'leader-gone', ['go-online']],
  ['activating', { kind: 'activating' }, null, false, 'connecting', ['go-offline']],
  ['instance without a connection yet', ON, null, false, 'connecting', ['go-offline']],
  ['connecting', ON, { kind: 'connecting', attempt: 1 }, false, 'connecting', ['go-offline']],
  ['the waiting step (3.1)', ON, { kind: 'delayed', attempt: 1, readyAt: 5000 }, false, 'wait', ['go-offline']],
  ['online (3.3)', ON, { kind: 'online' }, false, 'online', ['go-offline']],
  ['online, only in the lobby (4.2)', ON, { kind: 'online' }, true, 'online-lobby', ['go-offline']],
  // Oracle: UI spec, flow 3, below table 3.1-3.5: "`connection.kind === 'idle'` and `'connecting'` have no drawn state. The strip shows the title "Connecting" without seconds in both".
  ['idle without "only in the lobby" (no socket is open: spec flow 3, "Connecting")', ON, { kind: 'idle' }, false, 'connecting', ['go-offline']],
  ['idle with "only in the lobby" (no socket is open: spec flow 3, "Connecting")', ON, { kind: 'idle' }, true, 'connecting', ['go-offline']],
  ['follower (1.5)', ON, { kind: 'follower' }, false, 'follower', ['play-here', 'go-offline']],
  ['lost, waiting for the next try (3.4)', ON, { kind: 'waiting', cause: 'network', retryAt: 9000 }, false, 'lost', ['reconnect', 'go-offline']],
  ['unreachable (10.1)', ON, { kind: 'unreachable' }, false, 'unreachable', ['reconnect', 'go-offline']],
  ['ended: idle', ON, { kind: 'ended', cause: 'idle' }, false, 'idle', ['reconnect', 'go-offline']],
  ['ended: traffic', ON, { kind: 'ended', cause: 'traffic' }, false, 'traffic', ['reconnect', 'go-offline']],
  ['ended: delay', ON, { kind: 'ended', cause: 'delay' }, false, 'delay', ['reconnect', 'go-offline']],
  ['ended: relay limit', ON, { kind: 'ended', cause: 'relay-limit' }, false, 'relay-limit', ['reconnect', 'go-offline']],
  ['replaced (10.5)', ON, { kind: 'replaced' }, false, 'replaced', ['connect-this-tab', 'go-offline']],
  ['an instance that is off (the gate returns the tab to offline at once)', ON, { kind: 'off' }, false, 'offline', ['go-online']],
  ['a build without a signal URL', ON, { kind: 'not-configured' }, false, 'offline', ['go-online']],
  ['leaving', { kind: 'leaving' }, { kind: 'online' }, false, 'offline', ['go-online']],
  ['activating, with a connection value that is left over', { kind: 'activating' }, { kind: 'online' }, false, 'connecting', ['go-offline']],
];

describe('stripViewOf: one strip state per activation and connection state (criterion 15)', () => {
  it.each(CASES)('%s', (_name, activation, connection, lobbyOnly, id, actions) => {
    const v = view(activation, connection, lobbyOnly);
    expect(v.id).toBe(id);
    expect(v.actions).toEqual(actions);
  });
  it('covers every kind of ConnectionState and every activation state of the types', () => {
    const kinds = new Set(CASES.map((c) => c[2]?.kind).filter(Boolean));
    for (const k of ['not-configured', 'off', 'idle', 'follower', 'connecting', 'delayed', 'online', 'waiting', 'replaced', 'unreachable', 'ended']) expect(kinds.has(k as never), k).toBe(true);
    const acts = new Set(CASES.map((c) => c[1].kind));
    for (const k of ['offline-default', 'activating', 'online', 'leaving']) expect(acts.has(k as never), k).toBe(true);
  });
});

describe('the buttons (criterion 16, owner decision D11)', () => {
  const notConnected = CASES.filter((c) => ['lost', 'unreachable', 'idle', 'traffic', 'delay', 'relay-limit'].includes(c[4]));
  it.each(notConnected)('%s: "Reconnect" stands there', (_n, a, c, l) => {
    expect(view(a, c, l).actions).toContain('reconnect');
  });
  const activated = CASES.filter((c) => !['offline', 'leader-gone'].includes(c[4]));
  it.each(activated)('%s: "Go offline" stands there', (_n, a, c, l) => {
    expect(view(a, c, l).actions).toContain('go-offline');
  });
  it('a tab that is not activated offers "Go online" and never "Go offline"', () => {
    for (const [, a, c, l, id] of CASES.filter((c) => ['offline', 'leader-gone'].includes(c[4]))) {
      expect(view(a, c, l).actions, id).toEqual(['go-online']);
    }
  });
});

describe('titles, details and the sentence of the announcer', () => {
  it('the waiting step counts to readyAt and names the title "Connecting" with the detail of W-WAIT; its sentence has no running number', () => {
    const v = view(ON, { kind: 'delayed', attempt: 1, readyAt: 5000 });
    expect(v.countdownTo).toBe(5000);
    expect(v.titleKey).toBe('online.strip.wait.title');
    expect(v.detailKey).toBe('online.strip.wait.detail');
    expect(v.announce).toEqual({ key: 'online.strip.wait.announce' });
  });
  it('the lost state counts to retryAt', () => {
    expect(view(ON, { kind: 'waiting', cause: 'network', retryAt: 9000 }).countdownTo).toBe(9000);
  });
  it('a state without a countdown has none', () => {
    expect(view(ON, { kind: 'online' }).countdownTo).toBeNull();
    expect(view(OFF, null).countdownTo).toBeNull();
  });
  it('the states that need the user say so: lost, unreachable, ended, replaced, leader gone', () => {
    const need = CASES.filter((c) => view(c[1], c[2], c[3]).needsUser).map((c) => c[4]);
    expect(need.sort()).toEqual(['delay', 'idle', 'leader-gone', 'lost', 'relay-limit', 'replaced', 'traffic', 'unreachable']);
  });
  it('an ended connection gets the W-ENDED line of its cause', () => {
    expect(view(ON, { kind: 'ended', cause: 'idle' }).detailKey).toBe('online.strip.ended.idle.detail');
    expect(view(ON, { kind: 'ended', cause: 'traffic' }).detailKey).toBe('online.strip.ended.traffic.detail');
    expect(view(ON, { kind: 'ended', cause: 'delay' }).detailKey).toBe('online.strip.ended.delay.detail');
    expect(view(ON, { kind: 'ended', cause: 'relay-limit' }).detailKey).toBe('online.strip.ended.relay_limit.detail');
  });
});
