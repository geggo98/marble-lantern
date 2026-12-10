/**
 * Bounds of the tables, the forward-only store and replays (spec "Obligation of the security argument", "Storage", "Rules of the invitation" rule 3).
 */
import { describe, expect, it } from 'vitest';
import { encodeMoves } from '../../app/game-url';
import { settle } from './testing/fakes';
import { CLOSED4, firstLegal, inject, makeRig, sentOfType, startGame } from './testing/rig';

const gid = (n: number, m = 0): Uint8Array => Uint8Array.from({ length: 16 }, (_, i) => (i === 0 ? n : i === 1 ? m : 3));

describe('incoming challenges: 1 per contact, 96 in total', () => {
  it('the 96th contact gets a prompt, the 97th does not', async () => {
    const r = await makeRig();
    for (let i = 0; i < 97; i++) inject(r.b, { type: 'challenge', gameId: gid(i + 1), variant: CLOSED4, hostSeat: 0, start: [] }, `contact-${i}`);
    await settle(20);
    expect(r.b.games.view().incoming).toHaveLength(96);
    expect(r.b.games.view().incoming.some((i) => i.contactId === 'contact-96')).toBe(false);
    expect(r.b.games.view().incoming.some((i) => i.contactId === 'contact-95')).toBe(true);
  });
  it('a replay of a challenge whose game ID belongs to a stored game is dropped', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.leave();
    await r.clock.advance(10);
    const g = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    inject(r.b, { type: 'challenge', gameId: g, variant: CLOSED4, hostSeat: 0, start: [] });
    await settle();
    expect(r.b.games.view().incoming).toHaveLength(0);
  });
  it('a replayed ACCEPT of a game that runs is ignored: no CANCEL', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const g = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    inject(r.a, { type: 'accept', gameId: g });
    await settle();
    expect(sentOfType(r.a, 'cancel')).toHaveLength(0);
    expect(r.a.games.view().game?.phase).toBe('playing');
  });
  it('a CANCEL for an incoming challenge removes it; one with another game ID does not', async () => {
    const r = await makeRig();
    inject(r.b, { type: 'challenge', gameId: gid(1), variant: CLOSED4, hostSeat: 0, start: [] });
    await settle();
    inject(r.b, { type: 'cancel', gameId: gid(2), reason: 'withdrawn' });
    await settle();
    expect(r.b.games.view().incoming).toHaveLength(1);
    inject(r.b, { type: 'cancel', gameId: gid(1), reason: 'withdrawn' });
    await settle();
    expect(r.b.games.view().incoming).toHaveLength(0);
  });
  it('the guest removes a challenge 120,000 ms after it arrived: present at 119,999, gone at 120,000', async () => {
    const r = await makeRig();
    inject(r.b, { type: 'challenge', gameId: gid(1), variant: CLOSED4, hostSeat: 0, start: [] });
    await settle();
    await r.clock.advance(119_999);
    expect(r.b.games.view().incoming).toHaveLength(1);
    await r.clock.advance(1);
    expect(r.b.games.view().incoming).toHaveLength(0);
  });
});

describe('the store is forward only (criterion 31, as the runner meets it)', () => {
  it('a refused write stops the game, lists it as suspended and sends no MOVE', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const id = [...r.a.store.games.keys()][0]!;
    const other = r.a.controller.state.legal;
    // the stored history is longer than the local one: the write of the loaded game is a step back and is refused
    r.a.store.games.get(id)!.moves = encodeMoves([other[0]!, other[1]!]);
    const moves = r.a.online.links.at(-1)!.initiator.sent.length;
    await r.a.games.playLocal(firstLegal(r.a));
    await settle();
    expect(r.a.games.view().game).toBeNull();
    expect(r.a.games.view().suspended).toMatchObject([{ gameId: id }]);
    expect(r.a.online.needHeld).toBe(0);
    expect(r.a.online.links.at(-1)!.initiator.sent.length).toBe(moves);
    expect(r.a.store.games.get(id)!.status).toBe('running');
  });
  it('deleteGame removes a finished game and leaves a running one', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const id = [...r.a.store.games.keys()][0]!;
    await r.a.games.deleteGame(id);
    expect(r.a.store.games.has(id)).toBe(true);
    await r.a.games.resign();
    await r.clock.advance(10);
    await r.a.games.deleteGame(id);
    expect(r.a.store.games.has(id)).toBe(false);
    expect(await r.a.games.listGames()).toEqual([]);
  });
});

describe('a new game after one that is over', () => {
  it('the finished game stays in the view until the next one starts; busy is not reported for it', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.resign();
    await r.clock.advance(10);
    expect(r.a.games.view().game).toMatchObject({ phase: 'over', reason: 'resigned' });
    expect(await r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 1, start: [] })).toBe('sent');
    expect(r.a.games.view().game).toMatchObject({ phase: 'challenging' });
  });
});
