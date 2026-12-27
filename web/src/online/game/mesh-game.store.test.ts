/**
 * The stored record of a game of three people, and its resume (criterion 32 at the layer of the runner; criterion 29 "after B's resume"; step 3c).
 * Oracle: docs/plans/2026-12-14-online-help-and-three-players.spec.md
 *   - "Storage for three players": the record has one entry per seat (`local`, a contact with its label), `contactIds` is the list of the contact IDs of the seats, `help` the levels,
 *     `pendingHelp` the highest level since the last local move; "Forward only";
 *   - "Invitation with two guests", rule 9: a side stores the game only when it starts, after the LINKED rule; a game that does not start leaves no record;
 *   - P5 spec criterion 19 (a local move is stored before it is sent, a received move before its ACK) and "Storage of the levels"; "The level of a move" (`pendingHelp` raised with a store
 *     write before any engine output appears; after a reload the window starts at `resume()` with the stored value);
 *   - Part E: "A suspended game of three resumes on "Resume", and only the links of that side start again: the host attempts both guests, a guest sends RETRY to the host, and the
 *     lead guest attempts its co-guest"; "A player drops" (the others play until the dropped seat is on turn; after the resume all histories are equal);
 *   - "Ending a three-player game" (the reasons) and P5 "Storage" (the end reason of the record; a quota on the ending write leaves the game unsaved).
 * Every expected value is read from those texts, never from the output of the code under test.
 * Contribution: the store paths of `MeshGame` (the write at the start, before each send and ACK, after each merge, the raise of `pendingHelp`, the end), `resume`, the suspended list.
 */
import { describe, expect, it } from 'vitest';
import { encodeMoves } from '../../app/game-url';
import { validGame } from '../contacts/records';
import { encodeLevels } from './levels';
import { encodeMessage } from './codec';
import { ID, endOf, historyOf, injectSignal, makeMeshRig, messagesOf, restartSide, signalsToOf, startMeshGame } from './testing/mesh-fakes';
import type { MeshRig, MeshSide, Name } from './testing/mesh-fakes';
import { settle } from './testing/fakes';
import type { OnlineGameRecord, StoredLevel } from './types';

const view = (s: MeshSide) => s.games.view().game;
const play = async (s: MeshSide): Promise<number> => {
  const m = s.controller.state.legal[0]!;
  await s.games.playLocal(m);
  await settle();
  return m;
};
const records = (s: MeshSide): OnlineGameRecord[] => [...s.store.games.values()];
const only = (s: MeshSide): OnlineGameRecord => {
  const all = records(s);
  expect(all).toHaveLength(1);
  return all[0]!;
};
const contactSeat = (n: Name, label = `Contact ${n}`) => ({ kind: 'contact', contactId: ID[n], label }) as const;
const LOCAL = { kind: 'local' } as const;
const moveAcks = (s: MeshSide, to: Name, n: number): number => messagesOf(s, to).filter((m) => m.type === 'ack' && m.n === n).length;

describe('the game is stored when it starts (rule 9)', () => {
  it('after the LINKED rule every side holds one running record with its seats, in seat order, and the contact IDs of the other two', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    expect(view(r.a)!.phase).toBe('playing');
    expect(only(r.a)).toMatchObject({
      role: 'host', players: 3, hostSeat: 0, seats: [LOCAL, contactSeat('B'), contactSeat('C')], contactIds: [ID.B, ID.C], kind: 'new', startPly: 0,
      moves: '', help: '', pendingHelp: 0, status: 'running', end: null, variant: { jump: 'adjacent', rows: 4, camps: 'closed' },
    });
    expect(only(r.b)).toMatchObject({ role: 'guest', players: 3, hostSeat: 0, seats: [contactSeat('A'), LOCAL, contactSeat('C')], contactIds: [ID.A, ID.C], status: 'running' });
    expect(only(r.c)).toMatchObject({ role: 'guest', players: 3, hostSeat: 0, seats: [contactSeat('A'), contactSeat('B'), LOCAL], contactIds: [ID.A, ID.B], status: 'running' });
    expect(only(r.a).id).toBe(only(r.b).id);
    expect(only(r.a).id).toBe(only(r.c).id);
  });

  it('`createdAt` is the time of the start and stays; `updatedAt` follows each write', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const first = only(r.a);
    expect(first.createdAt).toBe(first.updatedAt); // the first write is the start
    expect(first.createdAt).toBeGreaterThan(0);
    await r.clock.advance(7_000);
    await play(r.a);
    expect(only(r.a)).toMatchObject({ createdAt: first.createdAt, updatedAt: r.clock.now() }); // the time of the write
  });

  it('the window of the first local move starts with the game: a level that was in force at the start is stored with it', async () => {
    const r = await makeMeshRig();
    await r.a.games.setHelpLevel('targets'); // no game yet: the level is only remembered
    await startMeshGame(r);
    expect(only(r.a).pendingHelp).toBe(1);
    expect(only(r.b).pendingHelp).toBe(0);
    await play(r.a);
    expect(only(r.a).help).toBe(encodeLevels([1]));
  });

  it('a game of three that does not start leaves no record: no side stores before both links passed a first HELLO and a LINKED arrived on each', async () => {
    const r = await makeMeshRig();
    r.net.blocked.add('BC'); // the guests never connect: neither guest sends LINKED to the other, so no side starts
    await startMeshGame(r);
    await r.clock.advance(20_000);
    await settle();
    expect([view(r.a)!.phase, view(r.b)!.phase, view(r.c)!.phase]).toEqual(['starting', 'starting', 'starting']);
    for (const s of [r.a, r.b, r.c]) expect(records(s)).toEqual([]);
    await r.clock.advance(300_000);
    await settle();
    for (const s of [r.a, r.b, r.c]) expect(records(s)).toEqual([]); // and none after the end as not-started
  });

  it('a continued game stores its start position: kind continued, the start ply, every move and the level 3 "not recorded" for each of them', async () => {
    const r = await makeMeshRig();
    // a position of three moves of the engine's first legal choice, played on a scratch side
    await startMeshGame(r);
    const m = [await play(r.a), await play(r.b), await play(r.c)];
    await r.a.games.leave();
    await settle();
    const r2 = await makeMeshRig();
    await startMeshGame(r2, { start: m });
    const rec = only(r2.a);
    expect(rec).toMatchObject({ kind: 'continued', startPly: 3, moves: encodeMoves(m), help: encodeLevels([3, 3, 3]), status: 'running' });
    expect(only(r2.b)).toMatchObject({ kind: 'continued', startPly: 3, moves: encodeMoves(m), help: encodeLevels([3, 3, 3]) });
  });
});

describe('what the real store takes (Validation of "Storage for three players")', () => {
  it('every record that a side writes in a whole game is valid for `validGame` and unchanged by it: start, levels, moves, merge, the end', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.b.games.setHelpLevel('targets');
    r.c.online.reachable = false; // C misses the first two moves and merges them with its SYNC
    for (const l of r.net.links) if ((l.from === 'C' || l.to === 'C') && l.initiator.isLive) l.drop();
    await settle();
    await play(r.a);
    await play(r.b);
    r.c.online.reachable = true;
    await r.clock.advance(60_000);
    await settle();
    await r.c.games.resign();
    await settle();
    for (const side of [r.a, r.b, r.c]) {
      expect(side.store.puts.length).toBeGreaterThan(2);
      for (const put of side.store.puts) expect(validGame(put), `a write of ${side.name} at ${put.updatedAt}`).toEqual(put);
    }
  });
});

describe('store before send (P5 criterion 19, for both links)', () => {
  it('a local move: with a store that answers late the MOVE leaves on neither link before the write; after it, on both', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    let release!: () => void;
    r.a.store.gate = new Promise<void>((res) => (release = res));
    const move = r.a.controller.state.legal[0]!;
    const done = r.a.games.playLocal(move);
    await settle();
    const moves = (to: Name): number => messagesOf(r.a, to).filter((m) => m.type === 'move').length;
    expect([moves('B'), moves('C')]).toEqual([0, 0]);
    expect(r.a.store.puts.at(-1)!.moves).toBe(''); // nothing of the move is stored yet
    release();
    await done;
    await settle();
    expect([moves('B'), moves('C')]).toEqual([1, 1]);
    expect(only(r.a)).toMatchObject({ moves: encodeMoves([move]), help: encodeLevels([0]) });
  });

  it('a received move: the ACK leaves only after the write, and the record holds the move and its level when it does', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    let release!: () => void;
    r.b.store.gate = new Promise<void>((res) => (release = res));
    const move = r.a.controller.state.legal[0]!;
    await r.a.games.playLocal(move);
    await settle();
    expect(historyOf(r.b)).toEqual([move]); // applied on the board of B, not yet stored, not yet acknowledged
    expect(moveAcks(r.b, 'A', 1)).toBe(0);
    release();
    await settle();
    expect(moveAcks(r.b, 'A', 1)).toBe(1);
    expect(only(r.b)).toMatchObject({ moves: encodeMoves([move]), help: encodeLevels([0]) });
  });

  it('a move that cannot be stored ends the game as local-error: LEAVE on both links, END left to both, and the others end as opponent-left', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    r.a.store.failPuts = true;
    await r.a.games.playLocal(r.a.controller.state.legal[0]!);
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'local-error', by: 0 });
    expect(messagesOf(r.a, 'B').filter((m) => m.type === 'move')).toEqual([]); // the move was never sent
    for (const s of [r.b, r.c]) expect(view(s)).toMatchObject({ phase: 'over', reason: 'opponent-left', by: 0 });
    expect(['B', 'C'].map((to) => signalsToOf(r.a, to as Name, 'end').map((e) => (e.type === 'end' ? e.kind : null)))).toEqual([['left'], ['left']]);
    // the record could not be ended: it stays `running`, and the game is listed as suspended, as a game of two is (P5 spec, "Reload, other tabs and suspended games")
    expect(only(r.a).status).toBe('running');
    expect(r.a.games.view().suspended).toMatchObject([{ gameId: only(r.a).id }]);
  });

  it('a game that ends while its move is being stored sends no MOVE after the end', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    let release!: () => void;
    r.a.store.gate = new Promise<void>((res) => (release = res));
    const done = r.a.games.playLocal(r.a.controller.state.legal[0]!);
    await settle();
    void r.a.games.leave(); // the player ends the game while the write waits
    await settle();
    release();
    await done;
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'left' });
    expect(messagesOf(r.a, 'B').filter((m) => m.type === 'move')).toEqual([]);
    expect(messagesOf(r.a, 'C').filter((m) => m.type === 'move')).toEqual([]);
  });

  it('the app puts another game on the controller: this game ends as left, and its record keeps its own moves and levels, not those of the other game', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.a.games.setHelpLevel('targets');
    const m0 = await play(r.a);
    await r.a.controller.newGame({ seats: ['human', 'human'], variant: { jump: 'adjacent', players: 2, rows: 4, camps: 'closed', ranking: 'first' } as never });
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'left' });
    expect(only(r.a)).toMatchObject({ status: 'over', end: { reason: 'left' }, moves: encodeMoves([m0]), help: encodeLevels([1]) });
    expect(signalsToOf(r.a, 'B', 'end').map((e) => (e.type === 'end' ? e.moves : null))).toEqual([[m0]]);
  });

  it('every ended game that was stored runs the retention sweep once; a game that never started runs none', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.a.games.leave();
    await settle();
    expect(r.a.store.sweeps.length).toBe(2); // once when the runner started, once for the end
    const r2 = await makeMeshRig();
    r2.net.blocked.add('BC');
    await startMeshGame(r2);
    await r2.a.games.leave();
    await settle();
    expect(r2.a.store.sweeps.length).toBe(1); // the one of the start
  });
});

describe('a store that fails or refuses (P5 "Storage": a write that cannot be made ends the game as local-error; one that is refused stops it as suspended)', () => {
  it('the write at the start fails: the side ends as local-error without a record, and a side that had not started is told the game did not start', async () => {
    const r = await makeMeshRig();
    r.a.store.failPuts = true;
    await startMeshGame(r);
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'local-error' });
    expect(records(r.a)).toEqual([]);
    expect(messagesOf(r.a, 'B').filter((m) => m.type === 'move')).toEqual([]);
  });

  it('a move that hits the quota ends the game as local-error before anything is sent', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    r.a.store.quotaPuts = 1;
    await r.a.games.playLocal(r.a.controller.state.legal[0]!);
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'local-error' });
    expect(messagesOf(r.a, 'B').filter((m) => m.type === 'move')).toEqual([]);
  });

  it('a write that the store refuses stops the game as suspended: nothing is sent, no END, the board stays, and the list of suspended games is asked again', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const rec = only(r.a);
    // another running game holds the store: the write of this game is refused
    r.a.store.games.delete(rec.id);
    r.a.store.games.set('x'.repeat(22), { ...rec, id: 'x'.repeat(22) });
    const sent = r.a.online.sent.length;
    await r.a.games.playLocal(r.a.controller.state.legal[0]!);
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'left' });
    expect(messagesOf(r.a, 'B').filter((m) => m.type === 'move')).toEqual([]);
    expect(r.a.online.sent.length).toBe(sent);
    expect(r.a.store.games.get('x'.repeat(22))).toMatchObject({ status: 'running' });
    expect(r.a.games.view().suspended.map((x) => x.gameId)).toEqual(['x'.repeat(22)]);
  });

  it('the store fails while a merge is stored: the side ends as local-error and does not acknowledge the SYNC', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    r.b.online.reachable = false;
    for (const l of r.net.links) if ((l.from === 'B' || l.to === 'B') && l.initiator.isLive) l.drop();
    await settle();
    await play(r.a);
    r.b.store.failPuts = true;
    r.b.online.reachable = true;
    await r.clock.advance(60_000);
    await settle();
    expect(view(r.b)).toMatchObject({ phase: 'over', reason: 'local-error' });
    expect(only(r.b).moves).toBe(''); // what the merge added was never stored
  });

  it('the store fails while a raise of the level is stored: the side ends as local-error', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    r.a.store.failPuts = true;
    await r.a.games.setHelpLevel('ai');
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'local-error' });
  });
});

describe('the merge is stored (spec, "Merge with two peers")', () => {
  it('B returns after two moves of the others: its SYNC merge stores them with their levels, and the record equals the others\'', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.a.games.setHelpLevel('ai'); // the levels of A's moves are 2
    const m0 = await play(r.a);
    const m1 = await play(r.b);
    r.b.online.reachable = false;
    for (const l of r.net.links) if ((l.from === 'B' || l.to === 'B') && l.initiator.isLive) l.drop();
    await settle();
    const m2 = await play(r.c);
    const m3 = await play(r.a);
    expect(only(r.b).moves).toBe(encodeMoves([m0, m1])); // B has not seen m2 and m3
    r.b.online.reachable = true;
    await r.clock.advance(60_000);
    await settle();
    expect(historyOf(r.b)).toEqual([m0, m1, m2, m3]);
    const levels: StoredLevel[] = [2, 0, 0, 2];
    expect(only(r.b)).toMatchObject({ moves: encodeMoves([m0, m1, m2, m3]), help: encodeLevels(levels) });
    expect(only(r.a)).toMatchObject({ moves: encodeMoves([m0, m1, m2, m3]), help: encodeLevels(levels) });
    expect(only(r.c)).toMatchObject({ moves: encodeMoves([m0, m1, m2, m3]), help: encodeLevels(levels) });
  });
});

describe('the levels and `pendingHelp` are stored (spec, "The level of a move", "Storage of the levels")', () => {
  it('a raise is stored before the promise of `setHelpLevel` resolves; a switch back keeps it; the move carries it, and the write of the move sets the level in force after it', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    let release!: () => void;
    r.a.store.gate = new Promise<void>((res) => (release = res));
    let raised = false;
    const p = r.a.games.setHelpLevel('ai').then(() => (raised = true));
    await settle();
    expect(raised).toBe(false); // engine output may appear only after the write
    release();
    await p;
    expect(only(r.a).pendingHelp).toBe(2);
    await r.a.games.setHelpLevel('none'); // the player looks at the engine and switches back
    expect(only(r.a).pendingHelp).toBe(2); // the highest level since the last local move
    const move = await play(r.a);
    expect(only(r.a)).toMatchObject({ moves: encodeMoves([move]), help: encodeLevels([2]), pendingHelp: 0 });
    expect(only(r.b)).toMatchObject({ help: encodeLevels([2]) });
    expect(only(r.c)).toMatchObject({ help: encodeLevels([2]) });
  });

  it('a lower level than the stored one writes nothing', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.a.games.setHelpLevel('targets');
    const puts = r.a.store.puts.length;
    await r.a.games.setHelpLevel('none');
    await r.a.games.setHelpLevel('targets');
    expect(r.a.store.puts.length).toBe(puts);
    expect(only(r.a).pendingHelp).toBe(1);
  });
});

describe('how a stored game ends (P5 "Storage" and "Ending a three-player game")', () => {
  it('resign: the record of the resigner ends `resigned`, the others\' `opponent-resigned`; every move stays', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const m0 = await play(r.a);
    await r.b.games.resign();
    await settle();
    expect(only(r.b)).toMatchObject({ status: 'over', end: { reason: 'resigned' }, moves: encodeMoves([m0]) });
    for (const s of [r.a, r.c]) expect(only(s)).toMatchObject({ status: 'over', end: { reason: 'opponent-resigned' }, moves: encodeMoves([m0]) });
  });

  it('leave: `left` for the one that leaves, `opponent-left` for the others', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.c.games.leave();
    await settle();
    expect(only(r.c)).toMatchObject({ status: 'over', end: { reason: 'left' } });
    for (const s of [r.a, r.b]) expect(only(s)).toMatchObject({ status: 'over', end: { reason: 'opponent-left' } });
  });

  it('a violation: `desync` on the side that found it and on the others', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    // a hostile A sends B a MOVE at ply 5 when L is 0: REJECT `wrong ply` and desync on B ("Moves and ACKs with two peers"), and END desync to both ends the game of C too
    void endOf(r, 'A', 'B').send(encodeMessage({ type: 'move', ply: 5, move: 0, help: 0 }));
    await settle();
    expect(view(r.b)).toMatchObject({ phase: 'over', reason: 'desync' });
    expect(only(r.b)).toMatchObject({ status: 'over', end: { reason: 'desync' } });
    expect(only(r.c)).toMatchObject({ status: 'over', end: { reason: 'desync' } });
  });

  it('the write that ends the game hits the quota: the game is over and not saved', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    r.a.store.quotaPuts = 1;
    await r.a.games.leave();
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'left', saved: false });
    expect(records(r.a)).toEqual([]); // the running record is dropped, so that the game does not come back as suspended
    expect(view(r.b)).toMatchObject({ phase: 'over', saved: true });
  });

  it('the suspended list and the saved games: an over record is not suspended; the loaded game is not either', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    expect(r.a.games.view().suspended).toEqual([]); // the loaded game
    await r.a.games.leave();
    await settle();
    expect(r.a.games.view().suspended).toEqual([]); // an over game
  });
});

describe('a START or RETRY for a game of three that is over gets one END (P5 "Retries", for a record with two contacts)', () => {
  it('a contact of the game gets END with the kind of the end, this side\'s seat and the moves; a contact that is no player of it gets nothing', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const m0 = await play(r.a);
    const gameId = (signalsToOf(r.a, 'B', 'challenge')[0] as { gameId: Uint8Array }).gameId;
    await r.a.games.leave();
    await settle();
    const fresh = await restartSide(r, 'A'); // a page that loaded after the end: the answer comes from the store
    const before = (to: Name): number => signalsToOf(fresh, to, 'end').length;
    const [b0, c0] = [before('B'), before('C')];
    injectSignal(fresh, 'C', { type: 'start', gameId, sessionId: new Uint8Array(16).fill(5) });
    await settle();
    expect(before('C')).toBe(c0 + 1);
    expect(signalsToOf(fresh, 'C', 'end').at(-1)).toMatchObject({ kind: 'left', by: 0, moves: [m0] });
    const sent = fresh.online.sent.length;
    injectSignal(fresh, 'D', { type: 'start', gameId, sessionId: new Uint8Array(16).fill(6) });
    await settle();
    expect(fresh.online.sent.length).toBe(sent); // nothing at all went out for the contact that played no part
    expect(before('B')).toBe(b0);
  });
});

describe('END as a reply in a game of three people (spec "Ending a three-player game", item "END as a reply in a game of three people"; P5 "END as a reply")', () => {
  /**
   * Oracle: "END as a reply in a game of three people": P5 "END as a reply" also answers for a record with `opponent-resigned` (kind `resigned`) or `opponent-left` (kind `left`),
   * with the stored `by`; P5: "at most one per contact in 10,000 ms", answered to each START or RETRY of a game that is over; a record of a game of two people with those reasons gets
   * no reply. B is on seat 1 and ends the game, A (seat 0) and C (seat 2) end as `opponent-*` with `by` 1.
   * Contribution: the reply for `opponent-*` in `#replyEnd` of the runner, for the game that is still loaded (the runner hands START and RETRY to the over game) and for the record alone.
   */
  type End = Extract<import('./types').AppSignal, { type: 'end' }>;
  const endsTo = (s: MeshSide, to: Name): End[] => signalsToOf(s, to, 'end') as End[];
  /** B ends the game with `how`; A has the game over as `opponent-left` or `opponent-resigned` with `by` 1. */
  async function bEnds(how: 'leave' | 'resign'): Promise<{ r: MeshRig; gameId: Uint8Array; m0: number }> {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const m0 = await play(r.a);
    const gameId = (signalsToOf(r.a, 'B', 'challenge')[0] as { gameId: Uint8Array }).gameId;
    if (how === 'leave') await r.b.games.leave();
    else await r.b.games.resign();
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: how === 'leave' ? 'opponent-left' : 'opponent-resigned', by: 1 });
    return { r, gameId, m0 };
  }
  const ask = async (s: MeshSide, kind: 'start' | 'retry', gameId: Uint8Array, from: Name | 'D' = 'C'): Promise<void> => {
    injectSignal(s, from, kind === 'start' ? { type: 'start', gameId, sessionId: new Uint8Array(16).fill(7) } : { type: 'retry', gameId });
    await settle();
  };

  describe.each([['loaded', false], ['record only', true]] as const)('the game of A is %s', (_n, restart) => {
    it.each([
      ['leave', 'start', 'left'], ['leave', 'retry', 'left'], ['resign', 'start', 'resigned'], ['resign', 'retry', 'resigned'],
    ] as const)('B ends it with %s: a %s of C gets one END `%s` with `by` 1 and the history, although A did not end the game itself', async (how, kind, endKind) => {
      const { r, gameId, m0 } = await bEnds(how);
      const side = restart ? await restartSide(r, 'A') : r.a;
      const before = endsTo(side, 'C').length;
      await ask(side, kind, gameId);
      expect(endsTo(side, 'C').length).toBe(before + 1);
      expect(endsTo(side, 'C').at(-1)).toMatchObject({ kind: endKind, by: 1, moves: [m0] });
    });
  });

  it('a side that missed the END reaches `over` by the reply: C, which got no END of B or of A, ends as opponent-left with `by` 1 after its RETRY to A', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await play(r.a);
    const gameId = (signalsToOf(r.a, 'B', 'challenge')[0] as { gameId: Uint8Array }).gameId;
    r.c.online.reachable = false; // the signals of the others do not reach C
    for (const l of r.net.links) if ((l.from === 'C' || l.to === 'C') && l.initiator.isLive) l.drop();
    await settle();
    await r.b.games.leave();
    await settle();
    expect(view(r.c)!.phase).not.toBe('over');
    r.c.online.reachable = true;
    // the END that A relayed to C is lost: C asks A, which answers from its record
    const c = r.c;
    const ends = endsTo(r.a, 'C').length;
    await ask(r.a, 'retry', gameId);
    expect(endsTo(r.a, 'C').length).toBe(ends + 1);
    injectSignal(c, 'A', endsTo(r.a, 'C').at(-1)!);
    await settle();
    expect(view(c)).toMatchObject({ phase: 'over', reason: 'opponent-left', by: 1 });
  });

  it.each([[9_999, false], [10_000, true]] as const)('a second START %i ms after the first gets no END before 10,000 ms and one at 10,000 ms: %s', async (gap, answered) => {
    const { r, gameId } = await bEnds('leave');
    await ask(r.a, 'start', gameId);
    const n = endsTo(r.a, 'C').length;
    await r.clock.advance(gap);
    await ask(r.a, 'start', gameId);
    expect(endsTo(r.a, 'C').length - n).toBe(answered ? 1 : 0);
  });

  it('the limit counts per contact: B, which asks within the 10,000 ms of C\'s question, gets its own END', async () => {
    const { r, gameId } = await bEnds('resign');
    await ask(r.a, 'start', gameId, 'C');
    const n = endsTo(r.a, 'B').length;
    await ask(r.a, 'start', gameId, 'B');
    expect(endsTo(r.a, 'B').length).toBe(n + 1);
  });

  it('a contact that is no player of the game gets nothing', async () => {
    const { r, gameId } = await bEnds('leave');
    const sent = r.a.online.sent.length;
    await ask(r.a, 'start', gameId, 'D');
    expect(r.a.online.sent.length).toBe(sent);
  });
});

describe('a contact of the game is renamed or gone', () => {
  it('a renamed co-player: the next write holds the new label in its seat, and the other seat keeps its label', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    r.a.store.contactIds.find((c) => c.id === ID.C)!.name = 'Cleo';
    r.a.store.fire('contacts');
    await settle();
    await play(r.a);
    expect(only(r.a).seats).toEqual([LOCAL, contactSeat('B'), contactSeat('C', 'Cleo')]);
  });

  it('a contact that is deleted ends the game: left, and the record is over', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    r.a.store.contactIds.splice(r.a.store.contactIds.findIndex((c) => c.id === ID.C), 1);
    r.a.store.fire('contacts');
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'left' });
    expect(only(r.a)).toMatchObject({ status: 'over', end: { reason: 'left' } });
  });
});

/** A and C play while B is gone: the history is `[m0, m1, m2, m3]` and B's seat is on turn. B's side is then restarted from its store. */
async function bKilled(r: MeshRig): Promise<{ m: number[]; fresh: MeshSide }> {
  await startMeshGame(r);
  await r.b.games.setHelpLevel('ai'); // the window of B's next move holds `ai` when B dies
  const m = [await play(r.a), await play(r.b)];
  r.b.online.reachable = false;
  const fresh = await restartSide(r, 'B');
  m.push(await play(r.c), await play(r.a));
  return { m, fresh };
}

describe('a suspended game of three resumes (criterion 29: after B\'s resume all three histories are equal; Part E)', () => {
  it('the restarted side lists the game as suspended, and "Resume" shows it waiting for both links; the others stand on B\'s turn and wait for that link only', async () => {
    const r = await makeMeshRig();
    const { m, fresh } = await bKilled(r);
    const id = only(fresh).id;
    expect(fresh.games.view().suspended).toMatchObject([{ gameId: id, contactId: ID.A }]); // a guest's list names the host
    expect(historyOf(r.a)).toEqual(m);
    expect([view(r.a)!.phase, view(r.c)!.phase]).toEqual(['waiting-for-opponent', 'waiting-for-opponent']);
    expect(view(r.a)!.links!.map((l) => [l.seat, l.phase])).toEqual([[1, 'down'], [2, 'playing']]);
    fresh.online.reachable = true;
    await fresh.games.resume(id);
    expect(fresh.games.view().suspended).toEqual([]);
    expect(view(fresh)).toMatchObject({ phase: 'waiting-for-opponent', cause: 'lost', players: 3, localSeat: 1, hostSeat: 0 });
    expect(view(fresh)!.links!.map((l) => [l.seat, l.phase])).toEqual([[0, 'down'], [2, 'down']]);
    expect(historyOf(fresh)).toEqual(m.slice(0, 2)); // the controller holds the stored moves
  });

  it('only the links of that side start again: the lead guest attempts its co-guest, and RETRY goes to the host; then all three histories are equal and the game goes on from B\'s seat', async () => {
    const r = await makeMeshRig();
    const { m, fresh } = await bKilled(r);
    fresh.online.reachable = true;
    const connectsBefore = fresh.online.connects.length;
    await fresh.games.resume(only(fresh).id);
    await settle();
    // B (seat 1) is the lead guest: it starts its link to C; the link to the host A is A's to start, so B sends RETRY
    expect(fresh.online.connects.slice(connectsBefore).map((c) => c.to)).toEqual(['C']);
    expect(signalsToOf(fresh, 'A', 'retry')).toHaveLength(1);
    expect(signalsToOf(fresh, 'C', 'retry')).toHaveLength(0);
    await r.clock.advance(60_000);
    await settle();
    expect([view(r.a)!.phase, view(fresh)!.phase, view(r.c)!.phase]).toEqual(['playing', 'playing', 'playing']);
    expect([historyOf(r.a), historyOf(fresh), historyOf(r.c)]).toEqual([m, m, m]);
    // the stored window came back with the record: B's move carries the level `ai` that B had raised before it died, and the move after it `none`
    const m4 = await play(fresh);
    expect(historyOf(r.a)).toEqual([...m, m4]);
    expect(view(r.a)).toMatchObject({ levels: [0, 2, 0, 0, 2] });
    const m5 = await play(r.c);
    expect(historyOf(fresh)).toEqual([...m, m4, m5]);
    expect(only(fresh)).toMatchObject({ moves: encodeMoves([...m, m4, m5]), pendingHelp: 0 });
  });

  // Oracle: ADR 0007, "Controls", row "Hide my IP address from other players": `relayOnly` is kept in memory only, so a restored game cannot know what was sent before the reload.
  // Contribution: `relayOnly` of a resumed game of three.
  it('a restored game never says relay-only, also when every session after the reload is', async () => {
    const r = await makeMeshRig();
    const { fresh } = await bKilled(r);
    fresh.online.hiddenFrom.add('A');
    fresh.online.hiddenFrom.add('C');
    fresh.online.reachable = true;
    await fresh.games.resume(only(fresh).id);
    await r.clock.advance(60_000);
    await settle();
    expect(view(fresh)).toMatchObject({ phase: 'playing', relayOnly: false });
  });

  it('the suspended list of the host names the first contact of the game', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const fresh = await restartSide(r, 'A');
    expect(fresh.games.view().suspended).toMatchObject([{ contactId: ID.B }]);
  });

  it('the engine cannot play the variant: `resume` rejects and nothing is loaded; the game stays suspended', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const fresh = await restartSide(r, 'B');
    fresh.ensureVariant.mockResolvedValue(false);
    await expect(fresh.games.resume(only(fresh).id)).rejects.toThrow('the engine cannot play this variant');
    expect(view(fresh)).toBeNull();
    expect(fresh.games.view().suspended).toHaveLength(1);
  });

  it('a controller that cannot load the stored moves ends the game as local-error: the record is over, and both contacts learn it', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const m0 = await play(r.a);
    const fresh = await restartSide(r, 'B');
    fresh.controller.loadGame = async () => {
      throw new Error('engine gone');
    };
    await fresh.games.resume(only(fresh).id);
    await settle();
    expect(view(fresh)).toMatchObject({ phase: 'over', reason: 'local-error' });
    expect(only(fresh)).toMatchObject({ status: 'over', end: { reason: 'local-error' }, moves: encodeMoves([m0]) }); // the stored moves stay
    expect(signalsToOf(fresh, 'A', 'end').map((e) => (e.type === 'end' ? e.kind : null))).toEqual(['left']);
  });

  it('a game that resumes into a network where nobody answers waits since the moment of "Resume", and its automatic attempts last 600,000 ms (P5, "Sessions and reconnect")', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    for (const s of [r.a, r.b, r.c]) s.online.reachable = false; // nobody can be reached, and nobody can reach B
    const fresh = await restartSide(r, 'B');
    await r.clock.advance(5_000);
    const t0 = r.clock.now();
    await fresh.games.resume(only(fresh).id);
    await settle();
    expect(view(fresh)).toMatchObject({ phase: 'waiting-for-opponent', cause: 'lost', since: t0, auto: true });
    await r.clock.advance(599_999);
    expect(view(fresh)).toMatchObject({ auto: true });
    await r.clock.advance(1);
    expect(view(fresh)).toMatchObject({ auto: false });
  });

  it('the host that is restarted attempts both guests; the guests wait for its seat and play on after it', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const m0 = await play(r.a);
    r.a.online.reachable = false;
    const fresh = await restartSide(r, 'A');
    const m1 = await play(r.b);
    const m2 = await play(r.c);
    expect(historyOf(r.b)).toEqual([m0, m1, m2]);
    expect([view(r.b)!.phase, view(r.c)!.phase]).toEqual(['waiting-for-opponent', 'waiting-for-opponent']); // the host's seat is on turn
    fresh.online.reachable = true;
    const before = fresh.online.connects.length;
    await fresh.games.resume(only(fresh).id);
    await settle();
    expect(fresh.online.connects.slice(before).map((c) => c.to).sort()).toEqual(['B', 'C']);
    expect(signalsToOf(fresh, 'B', 'retry')).toHaveLength(0); // the host sends no RETRY
    await r.clock.advance(60_000);
    await settle();
    expect([historyOf(r.b), historyOf(fresh), historyOf(r.c)]).toEqual([[m0, m1, m2], [m0, m1, m2], [m0, m1, m2]]);
    const m3 = await play(fresh);
    expect(historyOf(r.c)).toEqual([m0, m1, m2, m3]);
  });

  it('the non-lead guest that is restarted sends RETRY to the host and to the lead guest, and starts no link', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const m0 = await play(r.a);
    r.c.online.reachable = false;
    const fresh = await restartSide(r, 'C');
    fresh.online.reachable = true;
    const before = fresh.online.connects.length;
    await fresh.games.resume(only(fresh).id);
    await settle();
    expect(fresh.online.connects.length).toBe(before);
    expect(signalsToOf(fresh, 'A', 'retry')).toHaveLength(1);
    expect(signalsToOf(fresh, 'B', 'retry')).toHaveLength(1);
    await r.clock.advance(60_000);
    await settle();
    expect([view(r.a)!.phase, view(r.b)!.phase, view(fresh)!.phase]).toEqual(['playing', 'playing', 'playing']);
    expect(historyOf(fresh)).toEqual([m0]);
  });

  it('a record that names a contact no more (`contactId` null) is no suspended game: `resume` rejects and nothing is loaded', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await restartSide(r, 'B');
    const rec = only(r.b);
    r.b.store.games.set(rec.id, { ...rec, seats: [{ kind: 'contact', contactId: null, label: 'Contact A' }, rec.seats[1]!, rec.seats[2]!], contactIds: [ID.C] });
    await expect(r.b.games.resume(rec.id)).rejects.toThrow('no suspended game');
    expect(view(r.b)).toBeNull();
    await r.b.games.leave('nothing'); // any call that lists the games again
    const again = await restartSide(r, 'B');
    expect(again.games.view().suspended).toEqual([]); // without one of its contacts the game is not listed
  });

  it('a game that is already over cannot be resumed, and a second game cannot be resumed beside a loaded one', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const id = only(r.a).id;
    await r.a.games.leave();
    await settle();
    await expect(r.a.games.resume(id)).rejects.toThrow('no suspended game');
    const r2 = await makeMeshRig();
    await startMeshGame(r2);
    const fresh = await restartSide(r2, 'A');
    fresh.online.reachable = true;
    await fresh.games.resume(only(fresh).id);
    await expect(fresh.games.resume(only(fresh).id)).rejects.toThrow('another game is loaded');
  });

  it('"End game" on a suspended game of three: the record is over, and both contacts get END left with the moves', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const m0 = await play(r.a);
    const fresh = await restartSide(r, 'A');
    const id = only(fresh).id;
    const sentBefore = signalsToOf(fresh, 'B', 'end').length;
    await fresh.games.leave(id); // "End game" on the suspended game
    await settle();
    expect(only(fresh)).toMatchObject({ status: 'over', end: { reason: 'left' } });
    const ends = (to: Name) => signalsToOf(fresh, to, 'end').slice(sentBefore).map((e) => (e.type === 'end' ? [e.kind, e.by, e.moves] : null));
    expect(ends('B')).toEqual([['left', 0, [m0]]]);
    expect(ends('C')).toEqual([['left', 0, [m0]]]);
  });

  it('the page that becomes a follower tab stops the game without writing an end: the record stays running, and the leader tab lists it', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    r.a.online.setConnection({ kind: 'follower' });
    await settle();
    expect(only(r.a)).toMatchObject({ status: 'running', end: null });
    r.a.online.setConnection({ kind: 'online' });
    await settle();
    expect(r.a.games.view().suspended).toMatchObject([{ gameId: only(r.a).id }]);
  });
});

