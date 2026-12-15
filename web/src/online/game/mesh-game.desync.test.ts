/**
 * The common position after a desync in a game of three people, and the restart from it (step 3b; criteria 46 and 48, the run of finding F1).
 * Oracle: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Confirmed ply and common position" (after a desync in a game of three people the confirmed ply of a
 * co-player comes from compared histories only), "Restarting a desynced game" ("In a game of three people it offers the AI on the faulty seat: the seat of the link on which this
 * side found the desync. A side that learned the desync from a REJECT or an END preselects no seat"; "A new game"), and the run of docs/verification/online-mesh/FindingF1.dfy:
 * the faulty side z owns seat 2, sends one legal MOVE of ply 2 to side 0 and another to side 1, side 0 plays ply 3, a move that is legal in both positions, and side 1
 * acknowledges it with n = 4; the two honest histories then differ at ply 2, so the common position that holds for both is the first 2 moves, while the rule of all three
 * sources would name 3 or more. The model's `P6_ContentCommonWithFaultySide` says that the content-based common position is a prefix of every honest history.
 * Contribution: the file takes the common-ply computation of `mesh-game.ts` (`#commonPly`, `meshConfirmedPly`), the raising of it by an END after the end, the faulty seat of
 * `restartOffer`, and the challenge from a restart offer of a game of three.
 */
import { describe, expect, it } from 'vitest';
import { encodeMessage } from './codec';
import { ID, endOf, historyOf, injectSignal, makeMeshRig, scriptedResponder, signalsToOf, startMeshGame } from './testing/mesh-fakes';
import type { MeshRig, MeshSide } from './testing/mesh-fakes';
import { CLOSED4 } from './testing/rig';
import { settle } from './testing/fakes';

const view = (s: MeshSide) => s.games.view().game;
const VARIANT = { jump: 'adjacent', players: 3, rows: 4, camps: 'closed' } as never;

/** The state of the run of finding F1, reached on two real honest sides (A on seat 0, B on seat 1) and the faulty C (seat 2) played by hand. */
async function splitRun(): Promise<{ r: MeshRig; gameId: Uint8Array; m: number[]; x: number; y: number; z: number }> {
  const r = await makeMeshRig();
  const { gameId } = await startMeshGame(r);
  scriptedResponder(r, 'C');
  await settle();
  await r.a.games.reconnect(ID.C);
  await r.b.games.reconnect(ID.C);
  await r.clock.advance(3_000);
  // the faulty side answers on both links as an honest one would: HELLO, SYNC of the empty game, and the ACK of the SYNC
  for (const to of ['A', 'B'] as const) {
    const end = endOf(r, 'C', to);
    void end.send(encodeMessage({ type: 'hello', gameId, players: 3, seat: 2, hostSeat: 0, aiSeat: 0xff, variant: CLOSED4, help: 0 }));
    void end.send(encodeMessage({ type: 'sync', moves: [], levels: [] }));
    void end.send(encodeMessage({ type: 'ack', n: 0 }));
  }
  await settle();
  expect([view(r.a)!.phase, view(r.b)!.phase]).toEqual(['playing', 'playing']);
  const m0 = r.a.controller.state.legal[0]!;
  await r.a.games.playLocal(m0);
  await settle();
  const m1 = r.b.controller.state.legal[0]!;
  await r.b.games.playLocal(m1);
  await settle();
  // two different legal moves of ply 2 such that one move of ply 3 is legal after each
  const legal2 = await r.a.engine.legalMoves([m0, m1], VARIANT);
  for (const x of legal2) {
    for (const y of legal2) {
      if (x === y) continue;
      const afterX = await r.a.engine.legalMoves([m0, m1, x], VARIANT);
      const afterY = await r.a.engine.legalMoves([m0, m1, y], VARIANT);
      const z = afterX.find((v) => afterY.includes(v));
      if (z === undefined) continue;
      // C sends the move x to A and the move y to B (equivocation); both come from the owner of seat 2, on the link bound to it, so both pass the table
      void endOf(r, 'C', 'A').send(encodeMessage({ type: 'move', ply: 2, move: x, help: 0 }));
      void endOf(r, 'C', 'B').send(encodeMessage({ type: 'move', ply: 2, move: y, help: 0 }));
      await settle();
      await r.a.games.playLocal(z); // A plays ply 3; B applies it and acknowledges it with n = 4
      await settle();
      return { r, gameId, m: [m0, m1], x, y, z };
    }
  }
  throw new Error('no pair of moves for the run of finding F1');
}

describe('the run of finding F1: a faulty side sends different moves of one ply to the two others', () => {
  it('the two honest games differ and nothing ends; an ACK of length 4 confirms no content', async () => {
    const { r, m, x, y, z } = await splitRun();
    expect(historyOf(r.a)).toEqual([...m, x, z]);
    expect(historyOf(r.b)).toEqual([...m, y, z]);
    expect([view(r.a)!.phase, view(r.b)!.phase]).toEqual(['playing', 'playing']);
  });

  it('after the desync, the common ply comes from compared histories only and is a prefix of both honest histories; an END of a co-player raises it (criterion 46)', async () => {
    const { r, gameId, m, x, y } = await splitRun();
    // C breaks a rule towards A (a MOVE of a ply that does not exist): A finds the desync on its link to C
    void endOf(r, 'C', 'A').send(encodeMessage({ type: 'move', ply: 9, move: 0, help: 0 }));
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'wrong-ply', by: 0 });
    expect(view(r.b)).toMatchObject({ phase: 'over', reason: 'desync' });
    // A has compared the history of B's END with its own (the first 2 moves are common); it has compared no history of C: c is 0 until an END of C arrives, whatever the
    // ACKs and the moves of the co-players say (the rule of all sources would say 4: B's ACK n = 4, or 3 with C's own move)
    const c = (): number | null => {
      const v = view(r.a)!;
      return v.phase === 'over' ? v.commonPly : null;
    };
    expect(c()).toBe(0);
    injectSignal(r.a, 'C', { type: 'end', gameId, kind: 'desync', by: 2, moves: [...m, x], levels: [0, 0, 0] });
    await settle();
    expect(c()).toBe(2); // min(2 from B's END, 3 from C's): the first 2 moves are a prefix of both honest histories
    expect(historyOf(r.b).slice(0, 2)).toEqual(m);
    expect(historyOf(r.a).slice(0, 2)).toEqual(m);
    expect(y).not.toBe(x);
    // a later END of C that differs early does not lower it
    injectSignal(r.a, 'C', { type: 'end', gameId, kind: 'desync', by: 2, moves: [], levels: [] });
    await settle();
    expect(c()).toBe(2);
  });

  it('the side that found the desync on the link to C preselects the AI for C\'s seat; its challenge to B has the third seat AI and the start position H[0..c); a side that learned it from an END preselects none (criterion 48)', async () => {
    const { r, gameId, m, x } = await splitRun();
    void endOf(r, 'C', 'A').send(encodeMessage({ type: 'move', ply: 9, move: 0, help: 0 }));
    await settle();
    injectSignal(r.a, 'C', { type: 'end', gameId, kind: 'desync', by: 2, moves: [...m, x], levels: [0, 0, 0] });
    await settle();
    const offer = r.a.games.restartOffer('common')!;
    expect(offer).toMatchObject({ contactId: ID.B, hostSeat: 0, ply: 2, start: m });
    expect(offer.seats).toEqual([{ kind: 'me' }, { kind: 'contact', contactId: ID.B }, { kind: 'ai', strength: 2 }]);
    expect(r.a.games.restartOffer('mine')).toMatchObject({ ply: 4 });
    expect(await r.a.games.challenge({ variant: offer.variant, seats: offer.seats, start: offer.start })).toBe('sent');
    await settle();
    const ch = signalsToOf(r.a, 'B', 'challenge').at(-1) as { type: 'challenge'; third: unknown; start: number[]; gameId: Uint8Array; players: number; yourSeat: number };
    expect(ch).toMatchObject({ players: 3, yourSeat: 1, third: { kind: 'ai', strength: 2 }, start: m });
    expect(ch.gameId).not.toEqual(gameId);
    // B learned the desync from A's END, so it preselects no seat: both contacts keep their seats
    const offerB = r.b.games.restartOffer('common')!;
    expect(offerB.seats).toEqual([{ kind: 'contact', contactId: ID.A }, { kind: 'me' }, { kind: 'contact', contactId: ID.C }]);
    expect(offerB.hostSeat).toBe(1); // the side that restarts hosts the new game and keeps its seat
  });
});
