/**
 * Regression tests for the findings of the review of step 3 (a game of three people): the MOVE that arrives before the start, the phase and the view while a link has a session that
 * is not open, the END `finished` that a side relays, the session that wins a glare on the guest link, and the budget of `room.open` over all links.
 * Oracle: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Invitation with two guests" rule 9 (a MOVE that arrives waits in the queue of P5, at most 8, until the
 * start), "Phases and the view for three" and "A local move" (a MOVE goes to every link whose session is `playing`), "Ending a three-player game" item "END to all", "The mesh:
 * links, sessions and attempts" (items "Glare on the guest link" and "One attempt budget per side"; P4 allows one session per contact), "Rate limits for retries"; and the model
 * docs/verification/online-mesh (`Node.dfy`: a side is `Closed` until it has opened the session, the sync window runs from its SYNC to the peer's ACK). Every expected value comes
 * from those texts; none is read from the code under test.
 * Contribution: each test below was red against the code of commit f36c291 (the assertion that fails is named in the commit message of the fix); together they take the branches of
 * `mesh-game.ts` that defer a MOVE until the start, count a link without an open session as waiting, relay an END `finished`, adopt or close the session of a glare, and reserve
 * a `room.open` slot at the moment of the check.
 */
import { describe, expect, it } from 'vitest';
import { encodeMessage, parseMessage } from './codec';
import { ID, endOf, historyOf, makeMeshRig, messagesOf, signalsToOf, startMeshGame } from './testing/mesh-fakes';
import type { MeshLink, MeshRig, MeshSide, Name } from './testing/mesh-fakes';
import { settle } from './testing/fakes';
import type { GameMessage } from './types';

const view = (s: MeshSide) => s.games.view().game;
const play = async (s: MeshSide, which = 0): Promise<number> => {
  const m = s.controller.state.legal[which]!;
  await s.games.playLocal(m);
  await settle();
  return m;
};
/** The ACKs that a side sent to a co-player after the ACK of the peer's SYNC (the first ACK of a session). */
const acksTo = (s: MeshSide, to: Name): number[] =>
  s.online.sessions
    .filter((x) => s.online.nameOf(x.contactId) === to)
    .flatMap((x) => x.sent.map((b) => parseMessage(b, 375, 0)!).flatMap((m) => (m.type === 'ack' ? [m.n] : [])).slice(1));
const send = async (r: MeshRig, from: Name, to: Name, m: GameMessage): Promise<void> => {
  void endOf(r, from, to).send(encodeMessage(m));
  await settle();
};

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
      if (parseMessage(body, 375, 0)?.type === 'linked') kept.push(() => send(body));
      else await send(body);
    };
  };
  return async () => {
    for (const k of kept.splice(0)) await k();
    await settle();
  };
}

describe('finding 1: a MOVE that arrives before this side has started waits for the start (rule 9 of "Invitation with two guests")', () => {
  /** A and B have started; B's LINKED to C is held, so C has passed both HELLOs and has the LINKED of A only: C is `starting` while its link to A plays. */
  async function cStarting(): Promise<{ r: MeshRig; release: () => Promise<void>; m0: number }> {
    const r = await makeMeshRig();
    const release = holdLinked(r, 'B', 'C');
    await startMeshGame(r);
    expect([r.a, r.b, r.c].map((s) => view(s)!.phase)).toEqual(['playing', 'playing', 'starting']);
    expect(view(r.c)!.links!.map((l) => l.phase)).toEqual(['playing', 'playing']);
    const m0 = await play(r.a);
    return { r, release, m0 };
  }

  it('the MOVE of ply 0 is not applied and not acknowledged while C is `starting`; when the start comes, C applies it and sends its one ACK', async () => {
    const { r, release, m0 } = await cStarting();
    expect(historyOf(r.c)).toEqual([]);
    expect(acksTo(r.c, 'A')).toEqual([]);
    expect(view(r.c)!.phase).toBe('starting');
    await release();
    expect(view(r.c)!.phase).toBe('playing');
    expect(historyOf(r.c)).toEqual([m0]);
    expect(acksTo(r.c, 'A')).toEqual([1]); // one ACK, with the length after the move
    expect(view(r.c)).toMatchObject({ levels: [0] });
  });

  it('a session that ends while the MOVE waits drops it; the SYNC of the next session brings the move again', async () => {
    const { r, release, m0 } = await cStarting();
    endOf(r, 'A', 'C').close('normal'); // the session ends: the waiting MOVE goes with it
    await settle();
    await release();
    expect(view(r.c)!.phase).not.toBe('over');
    expect(acksTo(r.c, 'A')).toEqual([]);
    await r.clock.advance(25_000); // A's next automatic attempt follows 20,000 ms after the first; the SYNC of its new session carries the move
    expect(historyOf(r.c)).toEqual([m0]);
    expect(view(r.c)!.phase).toBe('playing');
  });

  it.each([[8, false], [9, true]] as const)('%i messages wait in the queue of one session: the bound is 8, so the 9th ends the game with REJECT `protocol`: %s', async (n, ends) => {
    const { r, release, m0 } = await cStarting();
    for (let i = 1; i < n; i++) await send(r, 'A', 'C', { type: 'move', ply: 0, move: m0, help: 0 }); // the first of the n is A's own MOVE
    if (ends) {
      expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
      return;
    }
    expect(view(r.c)!.phase).toBe('starting');
    await release();
    expect(view(r.c)!.phase).toBe('playing'); // the 7 copies after the move are copies: seven ACKs, no violation (R13: at most 10 in 5,000 ms)
    expect(historyOf(r.c)).toEqual([m0]);
    expect(acksTo(r.c, 'A')).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
  });

});
