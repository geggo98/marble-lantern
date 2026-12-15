/**
 * What ends or stops a game of three people from outside the protocol (step 3a): another game on the controller, a contact that is gone, a reset of the identity, a tab that
 * stops being the leader, "Go offline", and the bounds of a link's queue. Plus the level of the player, which goes to both links.
 * Oracle: docs/plans/2026-12-10-online-game.spec.md, "Interplay with the offline default" and "Reload, other tabs and suspended games" (a game ends as `left` when the player leaves or
 * the identity changes; a follower tab runs no game), and docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Bounds and timeouts" (8 messages wait per session, 10 copies or
 * HELP in 5,000 ms) and "When HELP and the levels travel" (one HELP per link in 1,000 ms; "Continue from here" puts `ai` in force). Every expected value is derived from those texts.
 * Contribution: these tests take the branches of `mesh-game.ts` and of the runner that two-player tests do not take for a game of three: `onController`, `contactGone`, `silence`,
 * the queue bound of a link, the flood bounds of HELP and of copies, and the forced level.
 */
import { describe, expect, it } from 'vitest';
import { encodeMessage } from './codec';
import { ID, makeMeshRig, messagesOf, signalsToOf, startMeshGame } from './testing/mesh-fakes';
import type { MeshRig, MeshSide } from './testing/mesh-fakes';
import { CLOSED4 } from './testing/rig';
import { settle } from './testing/fakes';
import type { GameMessage } from './types';

const view = (s: MeshSide) => s.games.view().game;
const sendFrom = async (r: MeshRig, from: 'A' | 'B' | 'C', to: 'A' | 'B' | 'C', ms: GameMessage[]): Promise<void> => {
  const l = r.net.links.find((x) => (x.from === from && x.to === to) || (x.from === to && x.to === from))!;
  const end = l.from === from ? l.initiator : l.responder;
  for (const m of ms) void end.send(encodeMessage(m)); // all in one tick, as a burst arrives
  await settle();
};

describe('what ends a started game from outside', () => {
  it('another game on the controller ends it as `left`: LEAVE on both sessions and END to both co-players', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.a.controller.newGame({ seats: ['human', 'engine', 'engine'] });
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'left', by: 0 });
    expect(view(r.b)).toMatchObject({ phase: 'over', reason: 'opponent-left', by: 0 });
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'opponent-left', by: 0 });
    // a controller that still holds the game does not end it
    const q = await makeMeshRig();
    await startMeshGame(q);
    await q.clock.advance(1_000);
    expect(view(q.a)!.phase).toBe('playing');
  });

  it('a contact of the game that is deleted ends it as `left`; the removal of another contact does not', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    r.a.store.contactIds = r.a.store.contactIds.filter((c) => c.id !== ID.D);
    r.a.store.fire('contacts');
    await settle();
    expect(view(r.a)!.phase).toBe('playing');
    r.a.store.contactIds = r.a.store.contactIds.filter((c) => c.id !== ID.C);
    r.a.store.fire('contacts');
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'left' });
    expect(view(r.b)).toMatchObject({ phase: 'over', reason: 'opponent-left', by: 0 });
  });

  it('a reset of the identity or the deletion of all online data ends it as `left`', async () => {
    for (const what of ['identity', 'deleted']) {
      const r = await makeMeshRig();
      await startMeshGame(r);
      r.b.store.fire(what);
      await settle();
      expect(view(r.b), what).toMatchObject({ phase: 'over', reason: 'left', by: 1 });
    }
  });

  it('a tab that stops being the leader stops the game without a signal; the others wait', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const sent = r.b.online.sent.length;
    r.b.online.setConnection({ kind: 'follower' });
    await settle();
    expect(r.b.online.sent).toHaveLength(sent);
    expect(r.b.games.view().active).toBe(false);
    await r.clock.advance(1_000);
    expect(view(r.a)!.phase).not.toBe('over');
  });

  it('shutdown stops the game without a signal and releases the need', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const sent = r.c.online.sent.length;
    expect(r.c.online.needHeld).toBe(1);
    r.c.games.shutdown();
    expect(r.c.online.needHeld).toBe(0);
    expect(r.c.online.sent).toHaveLength(sent);
    expect(r.c.online.liveSessions).toBe(0);
  });

  it('after the game is over the need is released and a new game can be challenged', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.a.games.leave();
    await settle();
    expect(r.a.online.needHeld).toBe(0);
    await r.clock.advance(15_000);
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: [{ kind: 'me' }, { kind: 'contact', contactId: ID.B }, { kind: 'contact', contactId: ID.C }], start: [] })).toBe('sent');
  });

  it('a started game is busy: a second challenge to three people, and an answer to one that arrived, are refused', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: [{ kind: 'me' }, { kind: 'contact', contactId: ID.B }, { kind: 'contact', contactId: ID.C }], start: [] })).toBe('busy');
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: [{ kind: 'me' }, { kind: 'contact', contactId: ID.B }], start: [] })).toBe('busy');
    await expect(r.a.games.resume('x')).rejects.toThrow();
  });
});

describe('the bounds of one link', () => {
  it('8 messages that arrive in one tick are handled; the 9th ends the game with `desync`, `protocol`', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await sendFrom(r, 'B', 'A', Array.from({ length: 8 }, () => ({ type: 'help', help: 0 }) as GameMessage));
    expect(view(r.a)!.phase).toBe('playing');
    const q = await makeMeshRig();
    await startMeshGame(q);
    await sendFrom(q, 'B', 'A', Array.from({ length: 9 }, () => ({ type: 'help', help: 0 }) as GameMessage));
    expect(view(q.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });

  it('10 HELP within 5,000 ms are accepted; the 11th ends the game; after 5,000 ms the count starts again', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    for (let i = 0; i < 10; i++) await sendFrom(r, 'B', 'A', [{ type: 'help', help: (i % 2) as 0 | 1 }]);
    expect(view(r.a)!.phase).toBe('playing');
    await r.clock.advance(5_000);
    for (let i = 0; i < 10; i++) await sendFrom(r, 'B', 'A', [{ type: 'help', help: (i % 2) as 0 | 1 }]);
    expect(view(r.a)!.phase).toBe('playing');
    await sendFrom(r, 'B', 'A', [{ type: 'help', help: 2 }]);
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync' });
  });

  it('a copy of HELLO counts as a copy and as a HELP; its level shows', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    await sendFrom(r, 'B', 'A', [{ type: 'hello', gameId, players: 3, seat: 1, hostSeat: 0, aiSeat: 0xff, variant: CLOSED4, help: 1 }]);
    expect(view(r.a)!.seats[1]!.help).toBe('targets');
    expect(view(r.a)!.phase).toBe('playing');
  });

  it('during an interruption the bounds are wider: 64 messages may wait, and arrivals are not counted', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const l = r.net.links.find((x) => x.from === 'A' && x.to === 'B')!;
    l.initiator.set({ kind: 'interrupted' });
    await sendFrom(r, 'B', 'A', Array.from({ length: 30 }, () => ({ type: 'help', help: 0 }) as GameMessage));
    expect(view(r.a)!.phase).toBe('playing');
    l.initiator.set({ kind: 'open', path: 'direct' });
    await sendFrom(r, 'B', 'A', Array.from({ length: 8 }, () => ({ type: 'help', help: 1 }) as GameMessage)); // the grace of 5,000 ms after it ends
    expect(view(r.a)!.phase).toBe('playing');
    await r.clock.advance(5_000);
    await sendFrom(r, 'B', 'A', Array.from({ length: 8 }, () => ({ type: 'help', help: 0 }) as GameMessage));
    expect(view(r.a)!.phase).toBe('playing');
  });

  it('a copy of the SYNC of the session gets its ACK again; a SYNC that adds a move is a violation', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const acks = () => messagesOf(r.a, 'B').filter((m) => m.type === 'ack').length;
    const before = acks();
    await sendFrom(r, 'B', 'A', [{ type: 'sync', moves: [], levels: [] }]);
    expect(acks()).toBe(before + 1);
    expect(view(r.a)!.phase).toBe('playing');
    await sendFrom(r, 'B', 'A', [{ type: 'sync', moves: [5], levels: [0] }]);
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });

  it('an ACK that is a copy changes nothing; one with a higher n is a violation', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await sendFrom(r, 'B', 'A', [{ type: 'ack', n: 0 }]);
    expect(view(r.a)!.phase).toBe('playing');
    await sendFrom(r, 'B', 'A', [{ type: 'ack', n: 1 }]);
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });

  it('a REJECT of a co-player ends the game as `desync` with its code, by its seat', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await sendFrom(r, 'C', 'A', [{ type: 'reject', ply: 0, code: 'conflict' }]);
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'peer-reported', by: 2, cause: 'conflict' });
  });

  it('an END with a seat above 2 is not applied; a `finished` END without a board outcome ends the game with `desync`, `rules`; one of the game\'s own applies and is relayed once', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    const { injectSignal } = await import('./testing/mesh-fakes');
    injectSignal(r.a, 'B', { type: 'end', gameId, kind: 'left', by: 3, moves: [], levels: [] });
    await settle();
    expect(view(r.a)!.phase).toBe('playing');
    const f = await makeMeshRig();
    const g = await startMeshGame(f);
    injectSignal(f.a, 'B', { type: 'end', gameId: g.gameId, kind: 'finished', by: 0xff, moves: [], levels: [] }); // P5 spec, "Receiving END": a board outcome is needed
    await settle();
    expect(view(f.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'rules' });
    injectSignal(r.a, 'B', { type: 'end', gameId, kind: 'desync', by: 1, moves: [], levels: [] });
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'peer-reported', by: 1 });
    expect(signalsToOf(r.a, 'C', 'end')).toMatchObject([{ kind: 'desync', by: 1 }]);
    injectSignal(r.a, 'C', { type: 'end', gameId, kind: 'left', by: 2, moves: [], levels: [] }); // a later END of the same game: ignored
    await settle();
    expect(view(r.a)).toMatchObject({ reason: 'desync' });
  });
});

describe('the level of the player', () => {
  it('"Continue from here" puts `ai` in force and it goes to both links as one HELP each', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(1_000);
    await r.b.games.continueFromHere();
    await settle();
    expect(view(r.a)!.seats[1]!.help).toBe('ai');
    expect(view(r.c)!.seats[1]!.help).toBe('ai');
    expect(view(r.b)!.seats[1]!.help).toBe('ai');
  });

  it('two changes within 1,000 ms send one HELP with the latest level, when the time is over', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(1_000);
    await r.a.games.setHelpLevel('targets');
    await settle();
    await r.clock.advance(300);
    await r.a.games.setHelpLevel('ai');
    await r.clock.advance(300);
    await r.a.games.setHelpLevel('none');
    await r.a.games.setHelpLevel('targets');
    expect(messagesOf(r.a, 'B').filter((m) => m.type === 'help')).toEqual([{ type: 'help', help: 1 }]);
    await r.clock.advance(1_000);
    expect(messagesOf(r.a, 'B').filter((m) => m.type === 'help')).toEqual([{ type: 'help', help: 1 }]);
    await r.a.games.setHelpLevel('ai');
    await r.clock.advance(1_000);
    expect(messagesOf(r.a, 'B').filter((m) => m.type === 'help')).toEqual([{ type: 'help', help: 1 }, { type: 'help', help: 2 }]);
  });
});
