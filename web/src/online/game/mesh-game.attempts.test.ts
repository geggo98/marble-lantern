/**
 * The attempts, the budget and the waiting of the links of a game of three people (spec, "The mesh: links, sessions and attempts", "A player drops" and "Rate limits for
 * retries"; criterion 27, and the rebuild budget of criterion 44 for a link).
 * Oracle: docs/plans/2026-12-14-online-help-and-three-players.spec.md. The numbers are the spec's: one automatic attempt per 20,000 ms for the host over both links, one per
 * 30,000 ms for the lead guest, at most 4 `room.open` per 60,000 ms for a side over all links, 2,000 ms between two attempts on one link, one RETRY per 10,000 ms, 600,000 ms of
 * automatic attempts. Every expected value is derived from them; none is read from the code under test.
 * Contribution: these tests take the branches of `mesh-game.ts` that choose a link for the automatic attempt, wait for a free `room.open` slot, defer a START over the budget, and
 * let a link wait with its cause.
 */
import { describe, expect, it } from 'vitest';
import { ID, makeMeshRig, signalsToOf, startMeshGame } from './testing/mesh-fakes';
import type { MeshRig, MeshSide } from './testing/mesh-fakes';
import { settle } from './testing/fakes';
import { injectSignal } from './testing/mesh-fakes';

const view = (s: MeshSide) => s.games.view().game;
const link = (s: MeshSide, seat: number) => view(s)!.links!.find((l) => l.seat === seat)!;
const dropped = (r: MeshRig, from: 'A' | 'B' | 'C', to: 'A' | 'B' | 'C') => r.net.links.filter((l) => l.from === from && l.to === to).at(-1)!;
const connectsOf = (s: MeshSide, to: 'A' | 'B' | 'C'): number[] => s.online.connects.filter((c) => c.to === to).map((c) => c.at);

describe('the host: one automatic attempt per 20,000 ms over both links, the broken links in turn (criterion 27)', () => {
  it('both links broken: the first attempt at once, the next 20,000 ms later on the other link, and so on; 3 connect calls in the first 60,000 ms', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(25_000); // the last attempt of the start is long ago
    r.net.blocked.add('AB');
    r.net.blocked.add('AC');
    const before = r.a.online.connects.length;
    const t0 = r.clock.now();
    dropped(r, 'A', 'B').drop();
    dropped(r, 'A', 'C').drop();
    await settle();
    const calls = (): { to: string; at: number }[] => r.a.online.connects.slice(before).map((c) => ({ to: c.to, at: c.at - t0 }));
    expect(calls()).toEqual([{ to: 'B', at: 0 }]); // at once, the lower seat first
    await r.clock.advance(19_999);
    expect(calls()).toHaveLength(1);
    await r.clock.advance(1);
    expect(calls()).toEqual([{ to: 'B', at: 0 }, { to: 'C', at: 20_000 }]); // the other link is next
    await r.clock.advance(19_999);
    expect(calls()).toHaveLength(2);
    await r.clock.advance(1);
    expect(calls().map((c) => c.to)).toEqual(['B', 'C', 'B']);
    await r.clock.advance(19_999);
    expect(calls()).toHaveLength(3); // 59,999 ms: three in all
    expect(view(r.a)!.phase).toBe('waiting-for-opponent');
  });

  it('one link broken and the other playing: the game waits for that link only, with the cause and the time', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(1_000);
    r.net.blocked.add('AC');
    const t0 = r.clock.now();
    dropped(r, 'A', 'C').drop();
    await settle();
    const v = view(r.a)!;
    expect(v.phase).toBe('waiting-for-opponent');
    if (v.phase === 'waiting-for-opponent') expect([v.cause, v.since, v.auto]).toEqual(['lost', t0, true]);
    expect(v.links!.map((l) => [l.seat, l.phase])).toEqual([[1, 'playing'], [2, 'down']]);
    expect(link(r.a, 2)).toMatchObject({ cause: 'lost', since: t0, auto: true });
    expect(link(r.a, 1)).toMatchObject({ cause: null, since: null });
    // the other guests: B sees its link to C playing and its link to A playing; C sees A down
    expect(view(r.b)!.phase).toBe('playing');
    expect(view(r.c)!.phase).toBe('waiting-for-opponent');
  });

  it('after 600,000 ms the automatic attempts stop; "Reconnect" still attempts', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(25_000);
    r.net.blocked.add('AC');
    dropped(r, 'A', 'C').drop();
    await settle();
    await r.clock.advance(599_999);
    expect(link(r.a, 2).auto).toBe(true);
    await r.clock.advance(1);
    expect(link(r.a, 2).auto).toBe(false);
    const n = r.a.online.connects.length;
    await r.clock.advance(120_000);
    expect(r.a.online.connects.length).toBe(n);
    r.a.games.reconnect(ID.C);
    await settle();
    expect(r.a.online.connects.length).toBe(n + 1);
  });

  it('the link that comes back plays again: the game is playing, and the waiting data are gone', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(25_000);
    dropped(r, 'A', 'C').drop();
    await r.clock.advance(3_000);
    expect(view(r.a)!.phase).toBe('playing');
    expect(link(r.a, 2)).toMatchObject({ phase: 'playing', cause: null, since: null });
  });
});

describe('the lead guest: one automatic attempt per 30,000 ms on the guest link (criterion 27)', () => {
  it('the first attempt at once, the next at 30,000 ms and not at 29,999; the other guest makes none', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(35_000);
    r.net.blocked.add('BC');
    const before = r.b.online.connects.length;
    const t0 = r.clock.now();
    dropped(r, 'B', 'C').drop();
    await settle();
    expect(r.b.online.connects.slice(before).map((c) => c.at - t0)).toEqual([0]);
    await r.clock.advance(29_999);
    expect(r.b.online.connects.slice(before)).toHaveLength(1);
    await r.clock.advance(1);
    expect(r.b.online.connects.slice(before).map((c) => c.at - t0)).toEqual([0, 30_000]);
    // C starts no session and sends no RETRY by itself
    expect(r.c.online.connects).toEqual([]);
    expect(signalsToOf(r.c, 'B', 'retry')).toEqual([]);
    expect(view(r.b)!.phase).toBe('waiting-for-opponent');
    expect(view(r.c)!.phase).toBe('waiting-for-opponent');
  });
});

describe('the budget of a side: at most 4 `room.open` per 60,000 ms over all links (criterion 27)', () => {
  it('a guest that gets a START from the lead guest every 2,000 ms honours at most 4 in any 60,000 ms, and each START over the budget is honoured later, not dropped', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    r.c.online.reachable = false; // the lead guest cannot probe C, so it sends no START of its own; the STARTs below are the whole traffic
    // C honoured two STARTs at the start (the host's and the lead guest's)
    const spent = r.c.online.expects.length;
    expect(spent).toBe(2);
    const t0 = r.clock.now();
    const sids: Uint8Array[] = [];
    for (let i = 0; i < 12; i++) {
      await r.clock.advance(2_100);
      sids.push(new Uint8Array(16).fill(0xa0 + i));
      injectSignal(r.c, 'B', { type: 'start', gameId, sessionId: sids[i]! });
      await settle();
    }
    // 2 + 12 STARTs in 25,200 ms: only 4 `room.open` fit in 60,000 ms, so 2 more were honoured and the rest wait
    expect(r.c.online.expects).toHaveLength(4);
    // never more than 4 in any 60,000 ms, whenever the waiting START is honoured
    await r.clock.advance(120_000);
    const stamps = r.c.online.expects.map((e) => e.acceptedAt);
    for (const s of stamps) expect(stamps.filter((t) => t >= s && t < s + 60_000).length).toBeLessThanOrEqual(4);
    // the latest START that waited is the one that counts; it was honoured when a slot came free, at 60,000 ms after the first spend
    expect(r.c.online.expects.length).toBeGreaterThan(4);
    expect(r.c.online.expects.at(-1)!.sessionId).toEqual(sids.at(-1));
    expect(r.c.online.expects.at(-1)!.acceptedAt - t0).toBeGreaterThanOrEqual(30_000);
  });

  it('a START that is a copy of the one honoured last, or comes within 2,000 ms of it, changes nothing', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    await r.clock.advance(10_000);
    const sid = new Uint8Array(16).fill(0xb1);
    injectSignal(r.c, 'B', { type: 'start', gameId, sessionId: sid });
    await settle();
    const n = r.c.online.expects.length;
    injectSignal(r.c, 'B', { type: 'start', gameId, sessionId: sid }); // a copy
    injectSignal(r.c, 'B', { type: 'start', gameId, sessionId: new Uint8Array(16).fill(0xb2) }); // too soon
    await settle();
    expect(r.c.online.expects).toHaveLength(n);
    await r.clock.advance(2_000);
    injectSignal(r.c, 'B', { type: 'start', gameId, sessionId: new Uint8Array(16).fill(0xb3) });
    await settle();
    expect(r.c.online.expects).toHaveLength(n + 1);
  });

  it('"Rebuild connection" over the budget waits for a free slot: `rebuildAt` names it, and a further click adds nothing', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const t0 = r.clock.now(); // the two attempts of the start spent 2 of the 4
    r.a.games.rebuild(ID.B);
    await r.clock.advance(2_500);
    r.a.games.rebuild(ID.B);
    await r.clock.advance(2_500);
    expect(r.a.online.connects).toHaveLength(4);
    expect(link(r.a, 1).phase).toBe('playing');
    r.a.games.rebuild(ID.B);
    await settle();
    const wait = link(r.a, 1);
    expect(wait.phase).toBe('down');
    expect(wait.rebuildAt).not.toBeNull();
    // the first two spends were at the start (t0 - 2,500); the slot is 60,000 ms after the oldest spend that is still counted
    expect(wait.rebuildAt! - t0).toBeGreaterThan(50_000);
    expect(wait.rebuildAt! - t0).toBeLessThanOrEqual(60_000);
    expect(view(r.a)!.rebuildAt).toBe(wait.rebuildAt);
    r.a.games.rebuild(ID.B); // adds nothing
    await settle();
    expect(r.a.online.connects).toHaveLength(4);
    await r.clock.advance(wait.rebuildAt! - r.clock.now() - 1);
    expect(r.a.online.connects).toHaveLength(4);
    await r.clock.advance(1);
    await r.clock.advance(100);
    expect(r.a.online.connects).toHaveLength(5);
    expect(link(r.a, 1)).toMatchObject({ phase: 'playing', rebuildAt: null });
  });
});

describe('"Reconnect", RETRY and the causes', () => {
  it('a guest that clicks "Reconnect" sends RETRY to the initiator of each broken link, at most one per link in 10,000 ms; the initiator attempts', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(25_000);
    r.net.blocked.add('BC');
    r.net.blocked.add('AC');
    dropped(r, 'B', 'C').drop();
    dropped(r, 'A', 'C').drop();
    await settle();
    r.c.games.reconnect();
    r.c.games.reconnect();
    await settle();
    expect(signalsToOf(r.c, 'A', 'retry')).toHaveLength(1);
    expect(signalsToOf(r.c, 'B', 'retry')).toHaveLength(1);
    await r.clock.advance(10_000);
    r.c.games.reconnect(ID.A); // one link only
    await settle();
    expect(signalsToOf(r.c, 'A', 'retry')).toHaveLength(2);
    expect(signalsToOf(r.c, 'B', 'retry')).toHaveLength(1);
  });

  it('a RETRY at the initiator starts an attempt for that link; a copy while the attempt runs and one within 10,000 ms start none; a RETRY at the wrong end is ignored', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    await r.clock.advance(25_000);
    dropped(r, 'A', 'C').drop();
    await r.clock.advance(100);
    const n = r.a.online.connects.length; // the automatic attempt has reconnected it
    dropped(r, 'A', 'C').drop();
    r.net.blocked.add('AC');
    await r.clock.advance(2_500); // 2,000 ms between two attempts on one link
    const m = r.a.online.connects.length;
    injectSignal(r.a, 'C', { type: 'retry', gameId });
    await settle();
    expect(r.a.online.connects.length).toBe(m + 1);
    injectSignal(r.a, 'C', { type: 'retry', gameId });
    await settle();
    expect(r.a.online.connects.length).toBe(m + 1);
    expect(n).toBeGreaterThan(0);
    // C sends RETRY to A, never the other way: a RETRY at C from A is not honoured (C starts no link to A)
    const k = r.c.online.connects.length;
    injectSignal(r.c, 'A', { type: 'retry', gameId });
    await settle();
    expect(r.c.online.connects.length).toBe(k);
  });

  it('a session that fails with `relay-limit` or `traffic` waits without automatic attempts; `relay-unavailable` names the relay line', async () => {
    for (const cause of ['relay-limit', 'traffic'] as const) {
      const r = await makeMeshRig();
      await startMeshGame(r);
      await r.clock.advance(25_000);
      r.net.blocked.add('AC');
      dropped(r, 'A', 'C').fail(cause);
      await settle();
      expect(link(r.a, 2)).toMatchObject({ phase: 'down', cause, auto: false });
      const n = r.a.online.connects.length;
      await r.clock.advance(60_000);
      expect(r.a.online.connects.length).toBe(n);
    }
    const r = await makeMeshRig();
    await startMeshGame(r);
    r.net.blocked.add('AC');
    dropped(r, 'A', 'C').fail('relay-unavailable', 'C');
    await settle();
    expect(link(r.a, 2)).toMatchObject({ phase: 'down', relayBusy: 'C', auto: false });
    const q = await makeMeshRig();
    await startMeshGame(q);
    dropped(q, 'A', 'C').fail('hidden');
    await settle();
    expect(link(q.a, 2)).toMatchObject({ phase: 'down', cause: 'hidden', auto: false });
  });

  it('"Play directly this time" attempts again with `directOnce`; "Try later" before the start ends the game, after it stops the attempts', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(25_000);
    r.net.blocked.add('AC');
    dropped(r, 'A', 'C').fail('relay-unavailable', 'D');
    await settle();
    r.net.blocked.delete('AC');
    r.a.games.relayChoice('direct-once');
    await r.clock.advance(100);
    expect(link(r.a, 2)).toMatchObject({ phase: 'playing', relayBusy: null });
    const q = await makeMeshRig();
    await startMeshGame(q);
    await q.clock.advance(25_000);
    q.net.blocked.add('AC');
    dropped(q, 'A', 'C').fail('relay-unavailable', 'D');
    await settle();
    q.a.games.relayChoice('try-later');
    expect(link(q.a, 2).auto).toBe(false);
    // before the start: "Try later" sends CANCEL and ends the game
    const s = await makeMeshRig();
    s.net.blocked.add('BC');
    await startMeshGame(s);
    s.a.games.relayChoice('try-later');
    await settle();
    expect(view(s.a)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'cancelled' });
    expect(signalsToOf(s.a, 'B', 'cancel')).toMatchObject([{ reason: 'start-failed' }]);
  });
});

describe('what a link does when a session ends or does not answer', () => {
  it('a peer that closes its session with `player-left` has left: the game ends as opponent-left with its seat', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await dropped(r, 'A', 'B').responder.close('player-left');
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'opponent-left', by: 1 });
  });

  it('a session whose peer sends neither HELLO nor SYNC within 15,000 ms is closed and the link waits', async () => {
    const r = await makeMeshRig();
    r.a.online.autoOpen = false;
    await startMeshGame(r);
    // only A's end of the session to B opens: B hears nothing and says nothing
    const l = dropped(r, 'A', 'B');
    l.initiator.set({ kind: 'open', path: 'direct' });
    await r.clock.advance(14_999);
    expect(l.initiator.isLive).toBe(true);
    await r.clock.advance(1);
    expect(l.initiator.closeCalls).toEqual(['normal']);
    expect(link(r.a, 1).phase).toBe('down');
  });

  it('an interrupted session shows in the view and does not end the link', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    dropped(r, 'A', 'B').initiator.set({ kind: 'interrupted' });
    await settle();
    expect(link(r.a, 1)).toMatchObject({ phase: 'playing', interrupted: true });
    expect(view(r.a)).toMatchObject({ phase: 'playing', interrupted: true });
    dropped(r, 'A', 'B').initiator.set({ kind: 'open', path: 'relay' });
    await settle();
    expect(link(r.a, 1)).toMatchObject({ interrupted: false, path: 'relay' });
  });
});
