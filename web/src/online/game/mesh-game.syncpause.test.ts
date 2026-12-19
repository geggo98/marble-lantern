/**
 * The sync window of a link (15,000 ms, "Session protocol" step 5 of the P5 spec, "The sync window" of the three-player spec) is paused while a SYNC waits for the start of the
 * side that holds it (rule 9 of "Invitation with two guests"), on both ends of that link; the view says `syncPaused` instead of showing a timer.
 * Oracle: the owner decision of 2026-12-15 (the sync-window timers are paused on both ends of a link while a side holds a SYNC before its start, instead of closing the session; the
 * view shows "sync paused" and the phase stays `syncing`); P5 "Session protocol" step 5 (without a hold, the session closes 15,000 ms after it opened); rule 9 (a side that holds
 * a SYNC is `starting`, and its start window is 300,000 ms); the reviewer's measurement of the same day: with C `starting`, a new session of the pair A and C every 20,000 ms.
 * The peer's rule (it cannot know that the other side holds): it pauses while the SYNC that it sent carries moves that the peer's SYNC lacks, the only case that the other side
 * can hold, and never longer than the start window of 300,000 ms. Both are decisions of this change, to be written into the spec (report of the change).
 * Contribution: the branches of `mesh-game.ts` that pause, resume and expire the sync window of a link (`#holdSync`, `#waitSyncPeer`, `#resumeSync`, `#syncExpire`), the reset of the
 * pause on a new session, and the field `syncPaused` of the link view; all red against the code of commit f314cba (the session closed at 15,000 ms).
 */
import { describe, expect, it } from 'vitest';
import { parseMessage } from './codec';
import { endOf, historyOf, makeMeshRig, startMeshGame } from './testing/mesh-fakes';
import type { MeshLink, MeshRig, MeshSide, Name } from './testing/mesh-fakes';
import type { FakeSession } from './testing/fakes';
import { settle } from './testing/fakes';
import type { GameMessage } from './types';

const SYNC_WINDOW = 15_000;
const START_WINDOW = 300_000;

const view = (s: MeshSide) => s.games.view().game!;
const linkTo = (s: MeshSide, seat: number) => view(s).links!.find((l) => l.seat === seat)!;
const play = async (s: MeshSide, which = 0): Promise<number> => {
  const m = s.controller.state.legal[which]!;
  await s.games.playLocal(m);
  await settle();
  return m;
};
const typeOf = (b: Uint8Array): GameMessage['type'] | undefined => parseMessage(b, 375, 0)?.type;

/** `from` keeps back every LINKED that it sends to `to` on sessions that it opens from now on; the returned function hands them over, in order. */
function holdLinked(r: MeshRig, from: Name, to: Name): () => Promise<void> {
  const kept: (() => Promise<void>)[] = [];
  const previous = r.net.onLink;
  r.net.onLink = (l: MeshLink) => {
    previous?.(l);
    if (l.from !== from || l.to !== to) return;
    const s = l.initiator;
    const send = s.send.bind(s);
    s.send = async (body: Uint8Array): Promise<void> => {
      if (typeOf(body) === 'linked') kept.push(() => send(body));
      else await send(body);
    };
  };
  return async () => {
    for (const k of kept.splice(0)) await k();
    await settle();
  };
}

/** What `from` sends to `to` on the sessions that open from now on, and that `lose` says: those messages vanish on the wire. */
function loseOnNext(r: MeshRig, from: Name, to: Name, lose: (type: GameMessage['type']) => boolean): void {
  const previous = r.net.onLink;
  r.net.onLink = (l: MeshLink) => {
    previous?.(l);
    if ((l.from !== from || l.to !== to) && (l.from !== to || l.to !== from)) return;
    const end: FakeSession = l.from === from ? l.initiator : l.responder;
    const send = end.send.bind(end);
    end.send = async (body: Uint8Array): Promise<void> => {
      const t = typeOf(body);
      if (t !== undefined && lose(t)) {
        end.sent.push(Uint8Array.from(body));
        return;
      }
      await send(body);
    };
  };
}

/** The times at which the sessions of the pair A and C opened, from now on. */
function opensOfAC(r: MeshRig): number[] {
  const at: number[] = [];
  const previous = r.net.onLink;
  r.net.onLink = (l: MeshLink) => {
    previous?.(l);
    if ((l.from === 'A' && l.to === 'C') || (l.from === 'C' && l.to === 'A')) at.push(r.clock.now());
  };
  return at;
}

const sessionsAC = (r: MeshRig): number => r.net.links.filter((l) => (l.from === 'A' && l.to === 'C') || (l.from === 'C' && l.to === 'A')).length;

/**
 * A and B play, C is `starting` (B's LINKED to C is held). A has played ply 0, and the session of A and C ended. A's next session opens, and its SYNC carries ply 0 to C, which holds it.
 * `opened` is the time at which that session opened. Returns after `elapsed` ms of that session.
 */
async function cHoldsSyncOfA(elapsed = 0): Promise<{ r: MeshRig; release: () => Promise<void>; m0: number; opened: number }> {
  const r = await makeMeshRig();
  const release = holdLinked(r, 'B', 'C');
  await startMeshGame(r);
  const m0 = await play(r.a);
  const opens = opensOfAC(r);
  endOf(r, 'A', 'C').close('normal');
  await settle();
  await r.clock.advance(25_000); // A's next automatic attempt (every 20,000 ms) opens a session whose HELLO and SYNC (ply 0) reach C
  expect(view(r.c).phase).toBe('starting');
  const opened = opens[0]!;
  await r.clock.advance(opened + elapsed - r.clock.now());
  return { r, release, m0, opened };
}

describe('C holds the SYNC of A before its start: the sync window of the link is paused on both ends', () => {
  it('the session is the same 20,000 ms after it opened (the reviewer\'s measurement was a new session of the pair every 20,000 ms): neither end closed it, and the link says `syncPaused`', async () => {
    const { r, opened } = await cHoldsSyncOfA();
    const before = sessionsAC(r);
    const [a, c] = [endOf(r, 'A', 'C'), endOf(r, 'C', 'A')];
    await r.clock.advance(opened + 20_000 - r.clock.now());
    expect(sessionsAC(r)).toBe(before); // no new session: the first one is still open
    expect([a.isLive, c.isLive]).toEqual([true, true]);
    expect(view(r.c).phase).toBe('starting');
    expect(linkTo(r.c, 0)).toMatchObject({ phase: 'syncing', syncPaused: true }); // the holding end
    expect(view(r.a).phase).toBe('syncing');
    expect(linkTo(r.a, 2)).toMatchObject({ phase: 'syncing', syncPaused: true }); // the peer's end
  });

  it('the pause lasts: the session is the same 120,000 ms after it opened, the link of the other co-player is not paused', async () => {
    const { r, opened } = await cHoldsSyncOfA();
    const a = endOf(r, 'A', 'C');
    await r.clock.advance(opened + 120_000 - r.clock.now());
    expect(a.isLive).toBe(true);
    expect(linkTo(r.c, 0).syncPaused).toBe(true);
    expect(linkTo(r.c, 1).syncPaused).toBe(false); // the link to B has no SYNC held
    expect(linkTo(r.a, 1)).toMatchObject({ phase: 'playing', syncPaused: false });
  });

  it('the start ends the pause: both ends play, `syncPaused` is false, and no timer of the window is left to close the session later', async () => {
    const { r, release, m0, opened } = await cHoldsSyncOfA();
    await r.clock.advance(opened + 100_000 - r.clock.now());
    await release();
    expect(view(r.c)).toMatchObject({ phase: 'playing', levels: [0] });
    expect(historyOf(r.c)).toEqual([m0]);
    expect(linkTo(r.c, 0)).toMatchObject({ phase: 'playing', syncPaused: false });
    expect(linkTo(r.a, 2)).toMatchObject({ phase: 'playing', syncPaused: false });
    const before = sessionsAC(r);
    const a = endOf(r, 'A', 'C');
    await r.clock.advance(60_000); // far over 15,000 ms after the pause ended
    expect(sessionsAC(r)).toBe(before);
    expect(a.isLive).toBe(true);
    expect(view(r.a).phase).toBe('playing');
  });

  it('the window resumes with the time that was left: the SYNC came 5,000 ms after the session opened, so 10,000 ms are left when the start ends the hold and A\'s ACK of the SYNC of C is lost', async () => {
    const r = await makeMeshRig();
    const release = holdLinked(r, 'B', 'C');
    await startMeshGame(r);
    await play(r.a);
    const opens = opensOfAC(r);
    loseOnNext(r, 'A', 'C', (t) => t === 'ack'); // the ACK that A sends for the SYNC of C does not reach C
    // A's SYNC reaches C 5,000 ms after the session opened: A's end keeps its messages until then
    const previous = r.net.onLink;
    let a: FakeSession | null = null;
    r.net.onLink = (l) => {
      previous?.(l);
      if (l.from === 'A' && l.to === 'C') {
        a = l.initiator;
        l.initiator.withheld = [];
      }
    };
    endOf(r, 'A', 'C').close('normal');
    await settle();
    await r.clock.advance(25_000);
    const opened = opens[0]!;
    await r.clock.advance(opened + 5_000 - r.clock.now());
    a!.deliverWithheld();
    await settle();
    expect(linkTo(r.c, 0)).toMatchObject({ phase: 'syncing', syncPaused: true }); // C holds the SYNC now
    const c = endOf(r, 'C', 'A');
    await r.clock.advance(100_000);
    expect(c.isLive).toBe(true);
    await release(); // C starts: it merges the SYNC, sends its ACK, and waits for the ACK of A, which is lost
    expect(view(r.c)!.phase).toBe('syncing');
    expect(linkTo(r.c, 0)).toMatchObject({ phase: 'syncing', syncPaused: false });
    const resumed = r.clock.now();
    await r.clock.advance(10_000 - 1);
    expect(c.isLive).toBe(true);
    await r.clock.advance(1);
    expect(r.clock.now() - resumed).toBe(10_000);
    expect(c.isLive).toBe(false); // 5,000 + 10,000 = 15,000 ms of the window have run: the session closes
  });

  it('a session that ends while the SYNC is held takes the pause with it: the next session holds again and is paused again, and it survives the first 15,000 ms', async () => {
    const { r, release, m0, opened } = await cHoldsSyncOfA();
    await r.clock.advance(opened + 5_000 - r.clock.now());
    endOf(r, 'A', 'C').close('normal');
    await settle();
    expect(linkTo(r.c, 0)).toMatchObject({ phase: 'down', syncPaused: false });
    const opens = opensOfAC(r);
    await r.clock.advance(25_000); // A's next attempt: a new session, whose SYNC C holds again
    const second = opens[0]!;
    const a = endOf(r, 'A', 'C');
    const count = sessionsAC(r);
    await r.clock.advance(second + SYNC_WINDOW + 1_000 - r.clock.now());
    expect(sessionsAC(r)).toBe(count);
    expect(a.isLive).toBe(true);
    expect(linkTo(r.c, 0)).toMatchObject({ phase: 'syncing', syncPaused: true });
    await release();
    expect(historyOf(r.c)).toEqual([m0]);
    expect(linkTo(r.c, 0).phase).toBe('playing');
  });
});

describe('a pause does not outlive its session', () => {
  it('C held the SYNC, its session ended, C started, and the next session of the pair stays `syncing` for lack of A\'s ACK: that link is not paused, and its window closes it at 15,000 ms', async () => {
    const { r, release, opened } = await cHoldsSyncOfA();
    await r.clock.advance(opened + 5_000 - r.clock.now());
    endOf(r, 'A', 'C').close('normal');
    await settle();
    await release(); // C starts without any session with A
    expect(view(r.c).phase).not.toBe('starting');
    const opens = opensOfAC(r);
    loseOnNext(r, 'A', 'C', (t) => t === 'ack'); // the ACK of A for the SYNC of C does not reach C
    await r.clock.advance(25_000); // A's next attempt: a session whose SYNC (ply 0) C merges at once
    const second = opens[0]!;
    const c = endOf(r, 'C', 'A');
    await r.clock.advance(second + 1_000 - r.clock.now());
    expect(linkTo(r.c, 0)).toMatchObject({ phase: 'syncing', syncPaused: false });
    await r.clock.advance(second + SYNC_WINDOW - 1 - r.clock.now());
    expect(c.isLive).toBe(true);
    await r.clock.advance(1);
    expect(c.isLive).toBe(false);
  });
});

describe('the peer end alone: A\'s SYNC carries a move that C\'s SYNC lacks, and C\'s ACK does not come', () => {
  /** C has started (no held LINKED), A has played ply 0, and the next session of A and C opens; what C sends as an ACK is lost. Returns after `elapsed` ms of that session. */
  async function stalledC(playedBefore: boolean, elapsed: number): Promise<{ r: MeshRig; a: FakeSession }> {
    const r = await makeMeshRig();
    await startMeshGame(r);
    if (playedBefore) {
      endOf(r, 'A', 'C').lose = true; // A's MOVE reaches B and not C: C's SYNC of the next session lacks it
      await play(r.a);
    }
    const opens = opensOfAC(r);
    loseOnNext(r, 'C', 'A', (t) => t === 'ack');
    endOf(r, 'A', 'C').close('normal');
    await settle();
    await r.clock.advance(25_000);
    const opened = opens[0]!;
    const a = endOf(r, 'A', 'C');
    await r.clock.advance(opened + elapsed - r.clock.now());
    return { r, a };
  }

  it('the window is paused: the session is open 15,000 ms after it opened, and the link says `syncPaused` while the phase stays `syncing`', async () => {
    const { r, a } = await stalledC(true, SYNC_WINDOW);
    expect(a.isLive).toBe(true);
    expect(view(r.a).phase).toBe('syncing');
    expect(linkTo(r.a, 2)).toMatchObject({ phase: 'syncing', syncPaused: true });
  });

  it('the pause ends with the start window: open 299,999 ms after the session opened, closed at 300,000 ms; the link is `down` and not paused', async () => {
    const { r, a } = await stalledC(true, START_WINDOW - 1);
    expect(a.isLive).toBe(true);
    expect(linkTo(r.a, 2).syncPaused).toBe(true);
    await r.clock.advance(1);
    expect(a.isLive).toBe(false);
    expect(linkTo(r.a, 2).syncPaused).toBe(false);
  });

  it('without a move in the SYNC of A there is no pause: the session is open and not paused 14,999 ms after it opened and closes at 15,000 ms (P5 step 5)', async () => {
    const { r, a } = await stalledC(false, SYNC_WINDOW - 1);
    expect(a.isLive).toBe(true);
    expect(linkTo(r.a, 2)).toMatchObject({ phase: 'syncing', syncPaused: false });
    await r.clock.advance(1);
    expect(a.isLive).toBe(false);
  });
});

describe('the view of a link that plays', () => {
  it('a game that started normally has no paused link, and the phase `syncing` of a link without a hold shows no pause', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    for (const s of [r.a, r.b, r.c]) for (const l of view(s).links!) expect(l).toMatchObject({ phase: 'playing', syncPaused: false });
  });
});
