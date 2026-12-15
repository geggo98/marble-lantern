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
import { SIGNAL_TYPE, encodeMessage, parseMessage } from './codec';
import { moveLimit } from '../../game/variant';
import { ID, endOf, historyOf, injectSignal, makeMeshRig, messagesOf, signalsToOf, startMeshGame } from './testing/mesh-fakes';
import type { MeshLink, MeshRig, MeshSide, Name } from './testing/mesh-fakes';
import { FakeSession, settle } from './testing/fakes';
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

  it('a MOVE that waits belongs to its session: when that session ends and a new one plays, the start does not apply the old MOVE', async () => {
    const r = await makeMeshRig();
    const release = holdLinked(r, 'B', 'C');
    await startMeshGame(r);
    const m0 = r.a.controller.state.legal[0]!;
    await send(r, 'A', 'C', { type: 'move', ply: 0, move: m0, help: 0 }); // a legal MOVE that A never played: it waits at C
    endOf(r, 'A', 'C').close('normal');
    await r.clock.advance(25_000); // A's next attempt: a new session, whose SYNC is empty
    expect(view(r.c)!.links!.map((l) => l.phase)).toEqual(['playing', 'playing']);
    await release();
    expect(view(r.c)!.phase).toBe('playing');
    expect(historyOf(r.c)).toEqual([]);
    expect(acksTo(r.c, 'A')).toEqual([]);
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

describe('finding 1b: a SYNC that carries moves and arrives before this side has started waits for the start, like a MOVE (rule 9 of "Invitation with two guests")', () => {
  /**
   * A and B play, C is `starting` (B's LINKED to C is held). A has played ply 0. The session between A and C ends and A's next session opens: its SYNC carries ply 0 to C, which has
   * not started: the SYNC of the first session of a pair was empty, so this is the first SYNC that has anything to apply.
   * Oracle: "Invitation with two guests" rule 9 ("a MOVE that arrives waits in the queue of P5 (at most 8) until the start"; nothing is applied before this side has stored the game and
   * called `newGame` or `loadGame`), P5 "Session protocol" ("A side processes received game messages one at a time, in arrival order"; the phase table: ACK, RESIGN only after the peer's
   * SYNC), "Retries without double processing" (a SYNC after the first one). Contribution: the branch of `#onSync` that holds a SYNC with moves, the queue behind it in `#handle`,
   * and the release through `#dispatch`; all red against the code that merged the SYNC at once (the controller held no game: `local-error`).
   */
  async function cStartingWithSyncOfA(): Promise<{ r: MeshRig; release: () => Promise<void>; m0: number }> {
    const r = await makeMeshRig();
    const release = holdLinked(r, 'B', 'C');
    await startMeshGame(r);
    const m0 = await play(r.a);
    endOf(r, 'A', 'C').close('normal');
    await settle();
    await r.clock.advance(25_000); // A's next automatic attempt: a new session whose HELLO and SYNC (ply 0) reach C
    expect(view(r.c)!.phase).toBe('starting');
    return { r, release, m0 };
  }
  /** The ACKs that `s` sent to `to` on its latest session with `to`, in order. */
  const acksOnLatest = (s: MeshSide, to: Name): number[] => {
    const x = s.online.sessions.filter((q) => s.online.nameOf(q.contactId) === to).at(-1)!;
    return x.sent.map((b) => parseMessage(b, 375, 0)!).flatMap((m) => (m.type === 'ack' ? [m.n] : []));
  };

  it('the moves of the SYNC are neither applied nor acknowledged while C is `starting`: the game does not end and the controller holds no move', async () => {
    const { r } = await cStartingWithSyncOfA();
    expect(view(r.c)).toMatchObject({ phase: 'starting' }); // not `over` with `local-error`: the controller held no game when the SYNC came
    expect(historyOf(r.c)).toEqual([]);
    expect(acksOnLatest(r.c, 'A')).toEqual([]);
  });

  it('when the start comes, C merges the SYNC (ply 0 with its level) and sends its one ACK with the length 1; the ACK of A after the SYNC was not a violation', async () => {
    const { r, release, m0 } = await cStartingWithSyncOfA();
    await release();
    expect(view(r.c)).toMatchObject({ phase: 'playing', levels: [0] });
    expect(historyOf(r.c)).toEqual([m0]);
    expect(acksOnLatest(r.c, 'A')).toEqual([1]); // the ACK of A's SYNC; A's own ACK of C's SYNC arrived behind the SYNC and was handled after it, in order
  });

  it('a session that ends while the SYNC waits drops it: the start applies nothing from it', async () => {
    const { r, release } = await cStartingWithSyncOfA();
    endOf(r, 'A', 'C').close('normal');
    await settle();
    await release();
    expect(view(r.c)!.phase).not.toBe('over');
    expect(historyOf(r.c)).toEqual([]); // the SYNC of the next session brings the move again
  });

  it.each([['leave', 'opponent-left'], ['resign', 'opponent-resigned']] as const)(
    'a %s of A that follows the waiting SYNC waits behind it: after the start C merges ply 0 and then ends as %s with `by` 0 (its game does not end as `not-started`)',
    async (type, reason) => {
      const { r, release, m0 } = await cStartingWithSyncOfA();
      await send(r, 'A', 'C', { type, ply: 1 }); // ply 1: the length of A's history, which C reaches by the SYNC that waits
      expect(view(r.c)!.phase).toBe('starting');
      await release();
      expect(view(r.c)).toMatchObject({ phase: 'over', reason, by: 0 });
      expect(historyOf(r.c)).toEqual([m0]);
    },
  );

  it('a SYNC without moves that follows the waiting SYNC waits behind it: no ACK goes before the start, and afterwards it changes nothing (a prefix of the history, "Retries without double processing")', async () => {
    const { r, release, m0 } = await cStartingWithSyncOfA();
    await send(r, 'A', 'C', { type: 'sync', moves: [], levels: [] });
    expect(acksOnLatest(r.c, 'A')).toEqual([]);
    await release();
    expect(view(r.c)!.phase).toBe('playing');
    expect(historyOf(r.c)).toEqual([m0]);
    expect(acksOnLatest(r.c, 'A')).toEqual([1]);
  });

  it('a REJECT of A that follows the waiting SYNC is handled at once: REJECT ends the game for all three (nothing about it needs the start)', async () => {
    const { r } = await cStartingWithSyncOfA();
    await send(r, 'A', 'C', { type: 'reject', ply: 0, code: 'conflict' });
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'peer-reported', by: 0 });
  });

  it('a HELP of A that follows the waiting SYNC is handled at once: its level shows next to A\'s name while C is still `starting` ("When HELP and the levels travel")', async () => {
    const { r } = await cStartingWithSyncOfA();
    await send(r, 'A', 'C', { type: 'help', help: 1 });
    expect(view(r.c)).toMatchObject({ phase: 'starting' });
    expect(view(r.c)!.seats[0]).toMatchObject({ seat: 0, help: 'targets' });
  });

  it('a MOVE that follows the waiting SYNC is not an honest message: A moves only after C\'s ACK of its SYNC, so it meets the phase table: REJECT `protocol` at once', async () => {
    const { r, m0 } = await cStartingWithSyncOfA();
    await send(r, 'A', 'C', { type: 'move', ply: 1, move: m0, help: 0 });
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });

  it.each([[8, false], [9, true]] as const)('%i messages wait in the queue of one session: a SYNC and its copies count like MOVEs, so the 9th ends the game with REJECT `protocol`: %s', async (n, ends) => {
    const { r, release, m0 } = await cStartingWithSyncOfA();
    // the SYNC and the ACK of A already wait (2); A's copies of its SYNC fill the queue
    const sync: GameMessage = { type: 'sync', moves: [m0], levels: [0] };
    for (let i = 2; i < n; i++) await send(r, 'A', 'C', sync);
    if (ends) {
      expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
      return;
    }
    expect(view(r.c)!.phase).toBe('starting');
    await release();
    expect(view(r.c)!.phase).toBe('playing');
    expect(historyOf(r.c)).toEqual([m0]);
  });
});

describe('finding 2: a link waits until its session is open (spec, "Phases and the view for three")', () => {
  const link = (s: MeshSide, seat: number) => view(s)!.links!.find((l) => l.seat === seat)!;

  /** A is on turn, its link to B plays, and its link to C has a session that is still in its handshake (the path is not open yet). */
  async function cConnecting(): Promise<MeshRig> {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(25_000); // the last attempt of the start is long ago
    r.a.online.autoOpen = false;
    r.net.links.filter((l) => l.from === 'A' && l.to === 'C').at(-1)!.drop();
    await settle();
    expect(r.a.online.connects.filter((c) => c.to === 'C')).toHaveLength(2); // the attempt at once: a session that does not open
    return r;
  }

  it('one link plays and the other has a session that is not open: the phase is `waiting-for-opponent`, the link is `down`, and the seat on turn may move', async () => {
    const r = await cConnecting();
    expect(view(r.a)!.phase).toBe('waiting-for-opponent');
    expect([link(r.a, 1).phase, link(r.a, 2).phase]).toEqual(['playing', 'down']);
    const m0 = await play(r.a);
    expect(historyOf(r.a)).toEqual([m0]);
    expect(historyOf(r.b)).toEqual([m0]); // the MOVE goes to the link that plays
  });

  it('the move is not sent on the link without an open session: it never waits for an ACK there, and the SYNC of the session that opens carries it', async () => {
    const r = await cConnecting();
    const m0 = await play(r.a);
    await r.clock.advance(10_001); // an entry in the ACK queue of the link to C would show as `unconfirmed` now
    expect(link(r.a, 2).unconfirmed).toBe(false);
    expect(link(r.a, 1).unconfirmed).toBe(false);
    r.net.links.filter((l) => l.from === 'A' && l.to === 'C').at(-1)!.open();
    await settle();
    expect(historyOf(r.c)).toEqual([m0]);
    expect(view(r.a)).toMatchObject({ phase: 'playing', unconfirmed: false });
    expect(view(r.c)!.phase).toBe('playing');
  });

  it('a link whose session is interrupted (an ICE restart) still has an open session: it plays, and the game does not wait', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    r.net.links.filter((l) => l.from === 'A' && l.to === 'C').at(-1)!.initiator.set({ kind: 'interrupted', path: 'direct' } as never);
    await settle();
    expect([link(r.a, 1).phase, link(r.a, 2).phase]).toEqual(['playing', 'playing']);
    expect(view(r.a)).toMatchObject({ phase: 'playing', interrupted: true });
  });

  it('the view of a waiting game says `auto: false` when the link that waits has stopped its automatic attempts, although the other link plays and would say true', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(25_000);
    r.net.blocked.add('AC');
    r.net.links.filter((l) => l.from === 'A' && l.to === 'C').at(-1)!.fail('relay-limit'); // no automatic attempts for this cause (P5 spec, the table of session ends)
    await settle();
    const v = view(r.a)!;
    expect(v.phase).toBe('waiting-for-opponent');
    if (v.phase === 'waiting-for-opponent') expect([v.cause, v.auto]).toEqual(['relay-limit', false]);
    expect(link(r.a, 1).auto).toBe(true);
  });

  it('a link whose session is open and whose peer has not acknowledged the SYNC is `syncing`; then no local move is allowed, also when the other link waits', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(25_000);
    const previous = r.net.onLink;
    r.net.onLink = (l) => {
      previous?.(l);
      if (l.from === 'A' && l.to === 'C') l.responder.withheld = []; // C's ACK of A's SYNC does not arrive
    };
    r.net.links.filter((l) => l.from === 'A' && l.to === 'C').at(-1)!.drop(); // A's attempt at once opens a new session
    await r.clock.advance(1_000);
    r.net.blocked.add('AB'); // no path to B: that link waits, with no session at all
    r.net.links.filter((l) => l.from === 'A' && l.to === 'B').at(-1)!.drop();
    await r.clock.advance(1_000);
    expect(link(r.a, 2).phase).toBe('syncing');
    expect(link(r.a, 1).phase).toBe('down');
    expect(view(r.a)!.phase).toBe('syncing');
    await expect(r.a.games.playLocal(r.a.controller.state.legal[0]!)).rejects.toThrow();
    expect(historyOf(r.a)).toEqual([]);
  });
});

describe('finding 3: a side that receives END `finished` for a live game relays it once, unchanged ("END to all")', () => {
  it('C finishes the board; its MOVE and its END reach A only; A ends as `board` and relays END `finished` with `by` 0xFF to B, which ends as `board` with the same outcome', async () => {
    const r = await makeMeshRig();
    const variant = { jump: 'adjacent', players: 3, rows: 4, camps: 'closed' } as never;
    const limit = moveLimit({ jump: 'adjacent', players: 3, rows: 4, camps: 'closed', ranking: 'first' } as never);
    // a continued game one ply before the move limit: the seat of ply limit - 1 is on turn (C, seat 2), and its move ends the game
    const start: number[] = [];
    while (start.length < limit - 1) start.push((await r.a.engine.legalMoves(start, variant))[0]!);
    await startMeshGame(r, { start });
    expect(view(r.c)).toMatchObject({ phase: 'playing', turn: 'local' });
    endOf(r, 'C', 'A').lose = true; // C's MOVE and ACKs never reach A or B, so each learns the end from an END
    endOf(r, 'C', 'B').lose = true;
    const deliver = r.b.online.deliver.bind(r.b.online);
    r.b.online.deliver = (from, m) => {
      if (from === 'C' && m.type === SIGNAL_TYPE.end) return; // C's END does not reach B
      deliver(from, m);
    };
    await r.c.games.playLocal(r.c.controller.state.legal[0]!);
    await settle();
    for (const s of [r.a, r.b, r.c]) expect(view(s), s.name).toMatchObject({ phase: 'over', reason: 'board' });
    expect(historyOf(r.b)).toHaveLength(limit);
    expect(r.b.controller.state.outcome).not.toBeNull();
    expect(r.b.controller.state.outcome).toEqual(r.c.controller.state.outcome);
    // A relays the END to the other co-player, with the kind and the `by` that it received, and sends none back to C
    expect(signalsToOf(r.a, 'B', 'end').map((e) => (e.type === 'end' ? [e.kind, e.by, e.moves.length] : null))).toEqual([['finished', 0xff, limit]]);
    expect(signalsToOf(r.a, 'C', 'end')).toEqual([]);
    expect(signalsToOf(r.b, 'A', 'end')).toEqual([]);
  }, 60_000);
});

describe('finding 4: the session that wins a glare on the guest link is adopted or closed, never left as an orphan', () => {
  const linkTo = (s: MeshSide, seat: number) => view(s)!.links!.find((l) => l.seat === seat)!;
  const liveWith = (s: MeshSide, to: Name): number => s.online.sessions.filter((x) => x.isLive && s.online.nameOf(x.contactId) === to).length;

  /** The lead guest B lost its link to C. C, a modified guest, calls `connect` itself (its own session ID) and wins the glare rule of P4: B's service hands B the session. */
  async function glareWon(): Promise<MeshRig> {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(35_000);
    r.net.blocked.add('BC');
    r.net.links.filter((l) => l.from === 'B' && l.to === 'C').at(-1)!.drop();
    await settle(); // B's attempt at once finds no path
    r.net.blocked.delete('BC');
    const sid = new Uint8Array(16).fill(0xc7);
    r.b.online.expectOffer(ID.C, sid, r.clock.now()); // P4 accepts the offer of the glare winner
    await r.c.online.connect(ID.B, sid);
    await settle();
    return r;
  }

  it('B has a live session with C only if its link uses it (P4 allows one session per contact, so an orphan blocks every later attempt)', async () => {
    const r = await glareWon();
    expect(liveWith(r.b, 'C') > 0, `live sessions with C: ${liveWith(r.b, 'C')}, link to C: ${linkTo(r.b, 2).phase}`).toBe(linkTo(r.b, 2).phase !== 'down');
    expect(liveWith(r.b, 'C')).toBeLessThanOrEqual(1);
  });

  it('the guest link plays again and the game goes on over it: no attempt of B is refused with `too many sessions`', async () => {
    const r = await glareWon();
    await r.clock.advance(70_000);
    expect(r.b.online.refused).toEqual([]);
    expect(linkTo(r.b, 2).phase).toBe('playing');
    expect(linkTo(r.c, 1).phase).toBe('playing');
    expect(view(r.b)!.phase).toBe('playing');
    await play(r.a);
    await play(r.b);
    expect([historyOf(r.a).length, historyOf(r.b).length, historyOf(r.c).length]).toEqual([2, 2, 2]);
  });

  it('a session of a co-player that no START announced, on a link that plays, is closed: the link keeps its own session', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(5_000);
    expect(linkTo(r.a, 2).phase).toBe('playing');
    const before = liveWith(r.a, 'C');
    const sid = new Uint8Array(16).fill(0xc8);
    // C's session reaches A as if P4 had accepted an offer of C's: the real P4 would drop it (a live session with C), so the fake connects around that rule
    const responder = new FakeSession(ID.C, 'responder', sid);
    responder.peer = new FakeSession(ID.A, 'initiator', sid);
    responder.peer.peer = responder;
    r.a.online.sessions.push(responder);
    r.a.online.offerIncoming(responder);
    await settle();
    expect(responder.closeCalls).toEqual(['normal']);
    expect(liveWith(r.a, 'C')).toBe(before);
    expect(linkTo(r.a, 2).phase).toBe('playing');
  });
  it('P4 ends the glare loser\'s own session first and hands over the winner in the same turn: the link adopts the winner, and the end of its own session does not take the link down again', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(5_000);
    const own = r.net.links.filter((l) => l.from === 'B' && l.to === 'C').at(-1)!.initiator;
    const sid = new Uint8Array(16).fill(0xc9);
    const responder = new FakeSession(ID.C, 'responder', sid);
    responder.peer = new FakeSession(ID.B, 'initiator', sid);
    responder.peer.peer = responder;
    r.b.online.sessions.push(responder);
    own.set({ kind: 'closed', reason: 'glare' }); // `endGlare` of P4 ...
    r.b.online.offerIncoming(responder); // ... and the session of the offer that won
    responder.set({ kind: 'open', path: 'direct' });
    await settle();
    expect(linkTo(r.b, 2).phase).toBe('syncing');
    expect(liveWith(r.b, 'C')).toBe(1);
    expect(responder.closeCalls).toEqual([]);
    expect(responder.sent.length).toBeGreaterThan(0); // B said HELLO on the session that it adopted
  });

  it('an own session that has failed but not yet been taken from the link (`failed`, not `closed`) gives way to the winner as well', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(5_000);
    const own = r.net.links.filter((l) => l.from === 'B' && l.to === 'C').at(-1)!.initiator;
    const sid = new Uint8Array(16).fill(0xcb);
    const responder = new FakeSession(ID.C, 'responder', sid);
    responder.peer = new FakeSession(ID.B, 'initiator', sid);
    responder.peer.peer = responder;
    r.b.online.sessions.push(responder);
    own.set({ kind: 'failed', cause: 'no-path' });
    r.b.online.offerIncoming(responder);
    responder.set({ kind: 'open', path: 'direct' });
    await settle();
    expect(linkTo(r.b, 2).phase).toBe('syncing');
    expect(responder.closeCalls).toEqual([]);
  });

  it('a session whose ID is not the one that a START announced is closed, and the announced session still comes (P4 spec: the offer carries the announced session ID)', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    await r.clock.advance(5_000);
    r.net.links.filter((l) => l.from === 'B' && l.to === 'C').at(-1)!.drop();
    await settle();
    const announced = new Uint8Array(16).fill(0xcc);
    injectSignal(r.c, 'B', { type: 'start', gameId, sessionId: announced }); // C honours it: B's session with this ID is expected
    await settle();
    const other = new FakeSession(ID.B, 'responder', new Uint8Array(16).fill(0xcd));
    other.peer = new FakeSession(ID.C, 'initiator', other.sessionId);
    other.peer.peer = other;
    r.c.online.sessions.push(other);
    r.c.online.offerIncoming(other);
    await settle();
    expect(other.closeCalls).toEqual(['normal']);
    expect(linkTo(r.c, 1).phase).toBe('down');
    const expected = new FakeSession(ID.B, 'responder', announced);
    expected.peer = new FakeSession(ID.C, 'initiator', announced);
    expected.peer.peer = expected;
    r.c.online.sessions.push(expected);
    r.c.online.offerIncoming(expected);
    expected.set({ kind: 'open', path: 'direct' });
    await settle();
    expect(expected.closeCalls).toEqual([]);
    expect(linkTo(r.c, 1).phase).toBe('syncing');
  });

  it('while the challenge is out no session is adopted: the host has no START outstanding, and the link stays down', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r, { accept: false });
    expect(view(r.a)!.phase).toBe('challenging');
    const sid = new Uint8Array(16).fill(0xce);
    const responder = new FakeSession(ID.B, 'responder', sid);
    responder.peer = new FakeSession(ID.A, 'initiator', sid);
    responder.peer.peer = responder;
    r.a.online.sessions.push(responder);
    r.a.online.offerIncoming(responder);
    responder.set({ kind: 'open', path: 'direct' });
    await settle();
    expect(linkTo(r.a, 1).phase).toBe('down');
    expect(responder.sent).toEqual([]);
  });

  it('a link that this side does not start does not adopt a session that no START announced: it is closed', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(5_000);
    r.net.links.filter((l) => l.from === 'B' && l.to === 'C').at(-1)!.drop(); // C starts nothing: its link to B waits for B's START
    await settle();
    expect(linkTo(r.c, 1).phase).toBe('down');
    const sid = new Uint8Array(16).fill(0xca);
    const responder = new FakeSession(ID.B, 'responder', sid);
    responder.peer = new FakeSession(ID.C, 'initiator', sid);
    responder.peer.peer = responder;
    r.c.online.sessions.push(responder);
    r.c.online.offerIncoming(responder);
    await settle();
    expect(responder.closeCalls).toEqual(['normal']);
    expect(linkTo(r.c, 1).phase).toBe('down');
  });
});

describe('finding 5: at most 4 `room.open` per 60,000 ms for a side over all its links ("One attempt budget per side")', () => {
  /** Whether any 60,000 ms window that starts at one of the times holds more than 4 of them. */
  const overBudget = (times: number[]): number[] => times.filter((s) => times.filter((t) => t >= s && t < s + 60_000).length > 4);

  it('the host rebuilds both links at once with 3 of its 4 slots spent: one attempt goes, the other waits for a slot and goes when one is free; never more than 4 in 60,000 ms', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r); // two attempts of the start: 2 of 4
    r.a.games.rebuild(ID.B);
    await r.clock.advance(2_500); // the third; the session to B plays again
    expect(r.a.online.connects).toHaveLength(3);
    r.a.games.rebuild(); // both links at the same moment: the check of the second must see the slot that the first takes
    await settle();
    expect(r.a.online.connects).toHaveLength(4);
    expect(view(r.a)!.links!.map((l) => l.phase)).toEqual(['playing', 'down']);
    expect(view(r.a)!.links![1]!.rebuildAt).not.toBeNull();
    await r.clock.advance(100_000);
    expect(r.a.online.connects.length).toBeGreaterThan(4); // the one that waited went when a slot came free
    expect(overBudget(r.a.online.connects.map((c) => c.at))).toEqual([]);
    expect(view(r.a)!.links!.map((l) => l.phase)).toEqual(['playing', 'playing']);
  });

  it('two STARTs that wait for the same slot are honoured one after the other, not together', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    r.c.online.reachable = false; // nobody can probe C, so A and B send no START of their own: the STARTs below are the whole traffic
    expect(r.c.online.expects).toHaveLength(2); // the host's START and the lead guest's START at the start
    await r.clock.advance(61_000); // these two are out of the window of 60,000 ms now
    const start = async (from: Name, i: number): Promise<void> => {
      injectSignal(r.c, from, { type: 'start', gameId, sessionId: new Uint8Array(16).fill(0xd0 + i) });
      await settle();
    };
    await start('A', 0);
    await r.clock.advance(1_000);
    await start('B', 1);
    await r.clock.advance(1_100);
    await start('A', 2);
    await r.clock.advance(1_000);
    await start('B', 3); // 4 of 4, at four different times
    await r.clock.advance(2_100); // more than the 2,000 ms between two honoured STARTs on one link
    expect(r.c.online.expects).toHaveLength(6);
    await start('A', 4); // both wait for the slot of the oldest spend; only that one is free when it comes
    await start('B', 5);
    expect(r.c.online.expects).toHaveLength(6);
    await r.clock.advance(120_000);
    expect(r.c.online.expects).toHaveLength(8); // none is dropped
    expect(overBudget(r.c.online.expects.map((e) => e.acceptedAt))).toEqual([]);
  });

  // The boundary of the window: a spend counts for 60,000 ms (spec, "Rate limits for retries"), so the slot of the oldest spend at time t is free at t + 60,000, and not at t + 59,999.
  describe.each([[59_999, false], [60_000, true]] as const)('a START %i ms after the oldest of 4 spends in the window', (after, honoured) => {
    it(`is honoured at once: ${honoured}; otherwise it waits and is honoured 1 ms later`, async () => {
      const r = await makeMeshRig();
      const { gameId } = await startMeshGame(r);
      r.c.online.reachable = false;
      await r.clock.advance(61_000); // the two spends of the start are out of the window
      const t1 = r.clock.now();
      const start = async (from: Name, i: number): Promise<void> => {
        injectSignal(r.c, from, { type: 'start', gameId, sessionId: new Uint8Array(16).fill(0xe0 + i) });
        await settle();
      };
      await start('A', 0);
      await r.clock.advance(1_000);
      await start('B', 1);
      await r.clock.advance(1_100);
      await start('A', 2);
      await r.clock.advance(1_000);
      await start('B', 3);
      const before = r.c.online.expects.length;
      await r.clock.advance(t1 + after - r.clock.now());
      await start('A', 4);
      expect(r.c.online.expects.length - before).toBe(honoured ? 1 : 0);
      await r.clock.advance(1);
      expect(r.c.online.expects.length - before).toBe(1);
    });
  });

  describe.each([[59_999, false], [60_000, true]] as const)('an attempt on demand %i ms after the oldest of 4 spends in the window', (after, goes) => {
    it(`goes at once: ${goes}; otherwise it waits and goes 1 ms later`, async () => {
      const r = await makeMeshRig();
      await startMeshGame(r); // two spends at t0
      const t0 = r.clock.now() - 2_500;
      r.a.games.rebuild(ID.B);
      await r.clock.advance(2_500);
      r.a.games.rebuild(ID.B);
      await r.clock.advance(2_500);
      expect(r.a.online.connects).toHaveLength(4);
      await r.clock.advance(t0 + after - r.clock.now());
      r.a.games.rebuild(ID.B);
      await settle();
      expect(r.a.online.connects.length - 4).toBe(goes ? 1 : 0);
      await r.clock.advance(1);
      expect(r.a.online.connects.length - 4).toBe(1);
    });
  });

  it('an attempt whose probe finds the contact offline spends no slot: a rebuild every 2,100 ms is tried 6 times in 60,000 ms', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(70_000); // the spends of the start are out of the window
    r.c.online.reachable = false;
    const probes = r.a.online.probes.length;
    for (let i = 0; i < 6; i++) {
      r.a.games.reconnect(ID.C);
      await r.clock.advance(2_100);
    }
    expect(r.a.online.probes.length - probes).toBe(6);
  });
});
