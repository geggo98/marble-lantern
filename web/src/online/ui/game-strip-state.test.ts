// What the strip of the game screen shows (UI spec, "Shared components" `GameStrip`, flow 8, "The sync indicator", "A rebuild that waits"; criteria 38, 39, 61, 62, 63).
// Oracle: the gallery's GAME_STRIP table (state ids, icons, which action stands in the slot), the spec's rule "Rebuild connection stands in starting after the first START, syncing and playing, also while a move
// is unconfirmed or the path is interrupted; Reconnect stands in waiting-for-opponent", "In syncing the strip shows Sync with the sync icon", "a link with syncPaused: true shows Sync paused with the pause icon ... while
// its phase stays syncing", "while rebuildAt is set the control keeps its slot disabled". Contribution: kills a wrong id, icon, action or rebuild state for each phase, cause and flag.
import { describe, expect, it } from 'vitest';
import type { ConnectionState } from '../game/types.ts';
import { gameStripViewOf } from './game-strip-state';
import { gameView, link, online } from './testing/game-views';

const one = (g: Parameters<typeof gameStripViewOf>[0], c: ConnectionState | null = online) => {
  const v = gameStripViewOf(g, c);
  expect(v, 'the strip has a view').not.toBeNull();
  expect(v!.lines).toHaveLength(1);
  return v!.lines[0]!;
};

describe('the phases without a strip', () => {
  it('a challenge and a finished game have none', () => {
    expect(gameStripViewOf(gameView('challenging'), online)).toBeNull();
    expect(gameStripViewOf(gameView('over'), online)).toBeNull();
  });
});

describe('the states of the strip', () => {
  const table: [string, Parameters<typeof gameView>, string, string, boolean, boolean][] = [
    // description, view, id, icon, reconnect, contactPage
    ['playing, direct', ['playing', { path: 'direct' }], 'direct', 'direct', false, false],
    ['playing, relay', ['playing', { path: 'relay' }], 'relay', 'relay', false, false],
    ['playing, ws', ['playing', { path: 'ws' }], 'relay', 'relay', false, false],
    ['playing, interrupted', ['playing', { interrupted: true }], 'interrupted', 'interrupted', false, false],
    ['playing, a move unconfirmed', ['playing', { unconfirmed: true }], 'direct', 'direct', false, false],
    ['waiting, lost', ['waiting-for-opponent', { cause: 'lost' }], 'lost', 'broken', true, false],
    ['waiting, relay limit', ['waiting-for-opponent', { cause: 'relay-limit' }], 'relay-limit', 'broken', true, false],
    ['waiting, traffic', ['waiting-for-opponent', { cause: 'traffic' }], 'session-traffic', 'broken', true, false],
    ['waiting, hidden', ['waiting-for-opponent', { cause: 'hidden' }], 'hidden', 'hidden', false, true],
    ['syncing', ['syncing', {}], 'sync', 'sync', false, false],
    ['starting', ['starting', {}], 'starting', 'wait', false, false],
  ];
  it.each(table)('%s', (_n, [phase, extra], id, icon, reconnect, contact) => {
    const l = one(gameView(phase, extra as never));
    expect([l.id, l.icon, l.reconnect, l.contactPage]).toEqual([id, icon, reconnect, contact]);
  });
  it('the titles are the gallery\'s', () => {
    expect(one(gameView('playing', { path: 'direct' })).titleKey).toBe('online.game.strip.direct.title');
    expect(one(gameView('playing', { path: 'ws' })).titleKey).toBe('online.game.strip.relay.title');
    expect(one(gameView('playing', { interrupted: true })).titleKey).toBe('online.game.strip.interrupted.title');
    expect(one(gameView('waiting-for-opponent', { cause: 'lost' })).titleKey).toBe('online.game.strip.lost.title');
    expect(one(gameView('waiting-for-opponent', { cause: 'traffic' })).titleKey).toBe('online.game.strip.session_traffic.title');
    expect(one(gameView('waiting-for-opponent', { cause: 'relay-limit' })).titleKey).toBe('online.game.strip.relay_limit.title');
    expect(one(gameView('waiting-for-opponent', { cause: 'hidden' })).titleKey).toBe('online.game.strip.hidden.title');
    expect(one(gameView('syncing')).titleKey).toBe('online.game.strip.sync.title');
  });
});

describe('"Rebuild connection" (criterion 38)', () => {
  it('stands in syncing and in playing, also while a move is unconfirmed and while the path is interrupted', () => {
    for (const g of [gameView('syncing'), gameView('playing'), gameView('playing', { unconfirmed: true }), gameView('playing', { interrupted: true }), gameView('playing', { path: 'ws' })]) {
      expect(one(g).rebuild, JSON.stringify(g)).toBe('ready');
    }
  });
  it('stands in starting only after the first START (a session exists)', () => {
    expect(one(gameView('starting', { session: null })).rebuild).toBeNull();
    expect(one(gameView('starting', { session: { kind: 'connecting', path: 'direct' } })).rebuild).toBe('ready');
  });
  it('is replaced by "Reconnect" in waiting-for-opponent', () => {
    for (const cause of ['lost', 'relay-limit', 'traffic', 'hidden'] as const) {
      const l = one(gameView('waiting-for-opponent', { cause }));
      expect(l.rebuild, cause).toBeNull();
    }
    expect(one(gameView('waiting-for-opponent', { cause: 'lost' })).reconnect).toBe(true);
  });
  it('keeps its slot but waits while rebuildAt is set (criterion 63)', () => {
    expect(one(gameView('playing', { rebuildAt: 5_000 })).rebuild).toBe('waiting');
    expect(one(gameView('syncing', { rebuildAt: 5_000 })).rebuild).toBe('waiting');
  });
});

describe('the connection of the signal service in a loaded game', () => {
  it('a connect delay shows the short wait with its time to count to (state 3.5, criterion 61)', () => {
    const l = one(gameView('playing'), { kind: 'delayed', attempt: 1, readyAt: 9_000 });
    expect([l.id, l.countdownTo]).toEqual(['wait', 9_000]);
    expect(l.titleKey).toBe('online.game.strip.wait.title');
  });
  it('a delay does not cover a finished game', () => {
    expect(gameStripViewOf(gameView('over'), { kind: 'delayed', attempt: 1, readyAt: 9_000 })).toBeNull();
  });
  it.each(['idle', 'traffic', 'delay'] as const)('a direct game while the service ended the connection (%s) keeps its title and offers "Reconnect" next to "Rebuild"', (cause) => {
    const l = one(gameView('playing', { path: 'direct' }), { kind: 'ended', cause });
    expect([l.id, l.reconnect, l.rebuild]).toEqual(['direct', true, 'ready']);
  });
  it('a relay-limit end of the service does not change a direct game\'s strip beyond the button', () => {
    const l = one(gameView('playing'), { kind: 'ended', cause: 'relay-limit' });
    expect(l.reconnect).toBe(true);
  });
});

describe('the lines of a game of three (UI spec, "The sync indicator"; criteria 39 and 62)', () => {
  const three = (links: ReturnType<typeof link>[], phase: 'syncing' | 'playing' = 'syncing') => gameView(phase, { players: 3, links } as never);
  it('a link that syncs with its window running shows "Sync" with the sync icon', () => {
    const v = gameStripViewOf(three([link({ phase: 'syncing', syncPaused: false })]), online)!;
    expect(v.lines).toHaveLength(1);
    expect([v.lines[0]!.id, v.lines[0]!.icon, v.lines[0]!.titleKey]).toEqual(['sync', 'sync', 'online.game.strip.sync.title']);
  });
  it('a link whose window stands still shows "Sync paused" with the pause icon and no number; its phase stays syncing', () => {
    const l = gameStripViewOf(three([link({ phase: 'syncing', syncPaused: true })]), online)!.lines[0]!;
    expect([l.id, l.icon, l.titleKey, l.countdownTo]).toEqual(['sync-paused', 'pause', 'online.game.strip.sync_paused.title', null]);
  });
  it('the paused flag of one link does not touch the other line', () => {
    const v = gameStripViewOf(three([link({ phase: 'syncing', syncPaused: true }), link({ seat: 2, contactId: 'contact-b', phase: 'syncing', syncPaused: false })]), online)!;
    expect(v.lines.map((l) => [l.contactId, l.id])).toEqual([['contact-a', 'sync-paused'], ['contact-b', 'sync']]);
  });
  it('a link that plays shows its path; every line has its own Rebuild, and one that waits for the budget is marked', () => {
    const v = gameStripViewOf(three([link({ phase: 'playing', path: 'relay' }), link({ seat: 2, contactId: 'contact-b', phase: 'playing', rebuildAt: 9 })], 'playing'), online)!;
    expect(v.lines.map((l) => [l.id, l.rebuild])).toEqual([['relay', 'ready'], ['direct', 'waiting']]);
  });
});
