/**
 * The invitation of two guests (spec, "Invitation with two guests", rules 1 to 7 and the CHALLENGE section; criteria 16 (accept side), 17 (replaced) and 23).
 * Oracle: docs/plans/2026-12-14-online-help-and-three-players.spec.md. Every expected value is derived from the rule it names; none is read from the code under test.
 * Contribution: these tests take the branches of the host's challenge, of the guest's prompt and of the answers in `runner.ts` and `mesh-game.ts` that the two-player
 * tests (runner.invitation.test.ts) do not reach: probing both guests first, one CHALLENGE per guest with the co-guest named, the disabled "Accept", the missing guest,
 * the answer window of two guests and the glare of a host.
 */
import { describe, expect, it } from 'vitest';
import { parseSignal } from './codec';
import { CLOSED4 } from './testing/rig';
import { FP, ID, injectSignal, makeMeshRig, parseSentChallenge, signalsOf, signalsToOf, startMeshGame, threeSeats } from './testing/mesh-fakes';
import type { MeshRig } from './testing/mesh-fakes';
import { settle } from './testing/fakes';
import type { AppSignal } from './types';

const challengeTo = (r: MeshRig, to: 'B' | 'C') => signalsToOf(r.a, to, 'challenge')[0] as Extract<AppSignal, { type: 'challenge' }>;
const gameOf = (s: MeshRig['a']) => s.games.view().game;

describe('the host: two probes, two CHALLENGEs (rules 1 and 2)', () => {
  it('both guests are probed before anything is sent; each gets a CHALLENGE with its own seat and the other guest as the third seat', async () => {
    const r = await makeMeshRig();
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] })).toBe('sent');
    await settle();
    expect(r.a.online.probes.map((p) => p.to).sort()).toEqual(['B', 'C']);
    const toB = challengeTo(r, 'B');
    const toC = challengeTo(r, 'C');
    // the same game, the same variant and start position
    expect(toB.gameId).toEqual(toC.gameId);
    expect([toB.players, toB.hostSeat, toB.variant, toB.start]).toEqual([3, 0, CLOSED4, []]);
    expect([toC.players, toC.hostSeat, toC.variant, toC.start]).toEqual([3, 0, CLOSED4, []]);
    // B sits on seat 1 and C on seat 2; each is told the other's fingerprint (spec, "The CHALLENGE")
    expect([toB.yourSeat, toC.yourSeat]).toEqual([1, 2]);
    expect(toB.third).toEqual({ kind: 'person', fingerprint: FP.C });
    expect(toC.third).toEqual({ kind: 'person', fingerprint: FP.B });
    // the final layout: 60 bytes for a new game
    expect(Buffer.from(r.a.online.sent.find((x) => x.to === 'B')!.payload, 'base64url')).toHaveLength(60);
    const v = gameOf(r.a)!;
    expect(v.phase).toBe('challenging');
    expect([v.players, v.localSeat, v.hostSeat, v.role]).toEqual([3, 0, 0, 'host']);
    // the guests' windows are 120,000 ms from the arrival; the view names the end of the window that counts from the time the service took the CHALLENGEs (rule 2)
    if (v.phase === 'challenging') expect(v.answerBy).toBe(r.clock.now() + 120_000);
  });

  it('the host may sit on any seat: the guests take the others in order', async () => {
    const r = await makeMeshRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 2), start: [] });
    await settle();
    expect([challengeTo(r, 'B').yourSeat, challengeTo(r, 'C').yourSeat, challengeTo(r, 'B').hostSeat]).toEqual([0, 1, 2]);
  });

  it('a start position goes to both guests, and a continued game is checked once (rule 13) before anything is sent', async () => {
    const r = await makeMeshRig();
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [1, 2, 3] })).toBe('sent');
    await settle();
    expect(r.a.checkPosition).toHaveBeenCalledTimes(1);
    expect([challengeTo(r, 'B').start, challengeTo(r, 'C').start]).toEqual([[1, 2, 3], [1, 2, 3]]);
    const q = await makeMeshRig();
    q.a.checkPosition.mockResolvedValueOnce('illegal');
    expect(await q.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [1, 2, 3] })).toBe('unsupported');
    expect(q.a.online.sent).toHaveLength(0);
  });

  it('a continued start position of three players: 299 moves on 4 rows go out, 300 are unsupported and are not even replayed', async () => {
    const r = await makeMeshRig();
    const walk = (n: number): number[] => Array.from({ length: n }, () => 1);
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: walk(300) })).toBe('unsupported');
    expect(r.a.checkPosition).not.toHaveBeenCalled();
    expect(r.a.online.sent).toHaveLength(0);
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: walk(299) })).toBe('sent');
    expect(r.a.checkPosition.mock.calls[0]![1]).toHaveLength(299);
  });

  it('if one guest is offline, challenge() returns offline and sends nothing', async () => {
    const r = await makeMeshRig();
    r.c.online.reachable = false;
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] })).toBe('offline');
    await settle();
    expect(r.a.online.sent).toHaveLength(0);
    expect(gameOf(r.a)).toBeNull();
  });

  it('a guest that is no contact of the host is not-contacts, and nothing is probed or sent', async () => {
    const r = await makeMeshRig();
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, 'x'.repeat(43), 0), start: [] })).toBe('not-contacts');
    expect(r.a.online.probes).toHaveLength(0);
    expect(r.a.online.sent).toHaveLength(0);
  });

  it('the same contact twice is a call that cannot be right', async () => {
    const r = await makeMeshRig();
    await expect(r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.B, 0), start: [] })).rejects.toThrow(RangeError);
  });

  it('a second challenge, or an engine that cannot play the variant, is busy or unsupported', async () => {
    const r = await makeMeshRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] });
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] })).toBe('busy');
    const q = await makeMeshRig();
    q.a.ensureVariant.mockResolvedValueOnce(false);
    expect(await q.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] })).toBe('unsupported');
  });

  it('if the service does not take one CHALLENGE, the guest that has the other gets CANCEL withdrawn and the host has no game', async () => {
    const r = await makeMeshRig();
    r.b.online.setConnection({ kind: 'off' }); // B: unreachable for signals
    r.b.online.reachable = true;
    // B answers probes but its node refuses signals: make C the one that fails to take it
    r.b.online.setConnection({ kind: 'online' });
    const send = r.a.online.sendAppSignal.bind(r.a.online);
    r.a.online.sendAppSignal = async (contactId, type, sessionId, payload) => (r.a.online.nameOf(contactId) === 'C' && type === 0x10 ? 'hidden' : send(contactId, type, sessionId, payload));
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] })).toBe('hidden');
    await settle();
    expect(gameOf(r.a)).toBeNull();
    expect(signalsToOf(r.a, 'B', 'cancel')).toMatchObject([{ reason: 'withdrawn' }]);
    expect(r.b.games.view().incoming).toEqual([]);
  });
});

describe('the guest: the prompt of a game of three (rules 3 and 4, criterion 16)', () => {
  it('a CHALLENGE of three people is listed with the host seat, its own seat and the co-guest; it is not declined as unsupported (criterion 17 is replaced)', async () => {
    const r = await makeMeshRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] });
    await settle();
    const inc = r.b.games.view().incoming;
    expect(inc).toHaveLength(1);
    expect(inc[0]).toMatchObject({ contactId: ID.A, players: 3, hostSeat: 0, seat: 1, third: { kind: 'person', contactId: ID.C, name: 'Contact C' }, kind: 'new', blocked: null });
    expect(signalsOf(r.b)).toEqual([]); // the game answers nothing by itself
    expect(r.b.ensureVariant).not.toHaveBeenCalledWith(expect.objectContaining({ players: 2 }));
  });

  it('the co-guest\'s fingerprint is the guest\'s own or the host\'s: the CHALLENGE is dropped, no prompt and no answer', async () => {
    const r = await makeMeshRig();
    const sig = (fingerprint: Uint8Array): AppSignal => ({ type: 'challenge', gameId: new Uint8Array(16).fill(9), variant: CLOSED4, players: 3, hostSeat: 0, yourSeat: 1, third: { kind: 'person', fingerprint }, start: [] });
    injectSignal(r.b, 'A', sig(FP.B)); // B's own
    injectSignal(r.b, 'A', sig(FP.A)); // the host's
    await settle();
    expect(r.b.games.view().incoming).toEqual([]);
    expect(signalsOf(r.b)).toEqual([]);
  });

  it('a copy of the CHALLENGE gives one prompt and keeps its answer window', async () => {
    const r = await makeMeshRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] });
    await settle();
    const first = r.b.games.view().incoming[0]!;
    await r.clock.advance(5_000);
    injectSignal(r.b, 'A', challengeTo(r, 'B'));
    await settle();
    expect(r.b.games.view().incoming).toHaveLength(1);
    expect(r.b.games.view().incoming[0]!.answerBy).toBe(first.answerBy);
  });

  it('a guest that is busy answers DECLINE busy', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    // C is in the game; a new host asks it for another game of three
    const other = new Uint8Array(16).fill(7);
    injectSignal(r.c, 'B', { type: 'challenge', gameId: other, variant: CLOSED4, players: 3, hostSeat: 0, yourSeat: 1, third: { kind: 'person', fingerprint: FP.A }, start: [] });
    await settle();
    expect(signalsToOf(r.c, 'B', 'decline')).toMatchObject([{ reason: 'busy', gameId: other }]);
    expect(r.c.games.view().incoming).toEqual([]);
  });

  describe('"Accept" is disabled when the co-guest is no contact, or hidden from (rule 3)', () => {
    const arrive = async (r: MeshRig) => {
      await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] });
      await settle();
    };

    it('no contact: the prompt shows with blocked, accepting does nothing, and nothing goes out', async () => {
      const r = await makeMeshRig();
      r.b.store.contactIds = r.b.store.contactIds.filter((c) => c.id !== ID.C);
      await arrive(r);
      expect(r.b.games.view().incoming[0]).toMatchObject({ blocked: 'not-a-contact', third: { kind: 'person', contactId: ID.C, name: null } });
      await r.b.games.answer(ID.A, true);
      await settle();
      expect(r.b.games.view().incoming).toHaveLength(1);
      expect(signalsOf(r.b)).toEqual([]);
      expect(gameOf(r.b)).toBeNull();
    });

    it('hidden from the co-guest: blocked; the player turns the setting off and can accept', async () => {
      const r = await makeMeshRig();
      r.b.store.contactIds = r.b.store.contactIds.map((c) => (c.id === ID.C ? ({ ...c, hidePresence: true } as typeof c) : c));
      await arrive(r);
      expect(r.b.games.view().incoming[0]).toMatchObject({ blocked: 'hidden' });
      await r.b.games.answer(ID.A, true);
      expect(r.b.games.view().incoming).toHaveLength(1);
      r.b.store.contactIds = r.b.store.contactIds.map((c) => (c.id === ID.C ? ({ ...c, hidePresence: false } as typeof c) : c));
      r.b.store.fire('contacts');
      await settle();
      expect(r.b.games.view().incoming[0]).toMatchObject({ blocked: null });
      await r.b.games.answer(ID.A, true);
      await settle();
      expect(signalsToOf(r.b, 'A', 'accept')).toHaveLength(1);
      expect(gameOf(r.b)!.phase).toBe('starting');
    });

    it('the player declines: DECLINE with the reason `declined`, as for any refusal', async () => {
      const r = await makeMeshRig();
      r.b.store.contactIds = r.b.store.contactIds.filter((c) => c.id !== ID.C);
      await arrive(r);
      await r.b.games.answer(ID.A, false);
      await settle();
      expect(signalsToOf(r.b, 'A', 'decline')).toMatchObject([{ reason: 'declined' }]);
      expect(r.b.games.view().incoming).toEqual([]);
    });

    it('the window ends (at 120,000 ms, not at 119,999): DECLINE `declined`, and an acceptable prompt sends nothing', async () => {
      const r = await makeMeshRig();
      r.b.store.contactIds = r.b.store.contactIds.filter((c) => c.id !== ID.C);
      await arrive(r);
      await r.clock.advance(119_999);
      expect(signalsOf(r.b)).toEqual([]);
      expect(r.b.games.view().incoming).toHaveLength(1);
      await r.clock.advance(1);
      expect(signalsToOf(r.b, 'A', 'decline')).toMatchObject([{ reason: 'declined' }]);
      expect(r.b.games.view().incoming).toEqual([]);
      // the other guest could accept: its window ended at the same moment, and ends without a signal
      expect(r.c.games.view().incoming).toEqual([]);
      expect(signalsOf(r.c)).toEqual([]);
    });
  });

  it('accepting a game of three: ACCEPT goes to the host, the guest game is `starting` with both co-players as seats', async () => {
    const r = await makeMeshRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] });
    await settle();
    await r.b.games.answer(ID.A, true);
    await settle();
    expect(signalsToOf(r.b, 'A', 'accept')).toHaveLength(1);
    const v = gameOf(r.b)!;
    expect(v).toMatchObject({ phase: 'starting', role: 'guest', players: 3, localSeat: 1, hostSeat: 0, contactId: ID.A });
    expect(v.seats.map((s) => [s.seat, s.who, s.contactId])).toEqual([[0, 'contact', ID.A], [1, 'local', null], [2, 'contact', ID.C]]);
    expect(v.links!.map((l) => [l.seat, l.contactId, l.phase])).toEqual([[0, ID.A, 'down'], [2, ID.C, 'down']]);
  });
});

describe('the answers of two guests (rules 5 and 6)', () => {
  it('one ACCEPT: the host stays `challenging`; both: it is `starting` and starts both links', async () => {
    const r = await makeMeshRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] });
    await settle();
    await r.b.games.answer(ID.A, true);
    await settle();
    expect(gameOf(r.a)!.phase).toBe('challenging');
    expect(signalsToOf(r.a, 'B', 'start')).toHaveLength(0);
    await r.c.games.answer(ID.A, true);
    await settle();
    expect(signalsToOf(r.a, 'B', 'start')).toHaveLength(1);
    expect(signalsToOf(r.a, 'C', 'start')).toHaveLength(1);
    expect(r.a.online.connects.map((c) => c.to).sort()).toEqual(['B', 'C']);
  });

  it('one DECLINE: CANCEL (could not start) to the guest that accepted, and the host\'s game ends not-started with the missing guest\'s reason and seat', async () => {
    const r = await makeMeshRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] });
    await settle();
    await r.b.games.answer(ID.A, true);
    await r.c.games.answer(ID.A, false);
    await settle();
    const v = gameOf(r.a)!;
    expect(v).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'declined', by: 2 });
    expect(signalsToOf(r.a, 'B', 'cancel')).toMatchObject([{ reason: 'start-failed' }]);
    expect(signalsToOf(r.a, 'C', 'cancel')).toEqual([]);
    expect(signalsToOf(r.a, 'B', 'start')).toEqual([]);
    // B's game ends by rule 8 of the invitation
    expect(gameOf(r.b)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'opponent-cancelled' });
  });

  it('a decline for another reason keeps its reason in the detail: busy and unsupported', async () => {
    for (const reason of ['busy', 'unsupported'] as const) {
      const r = await makeMeshRig();
      await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] });
      await settle();
      injectSignal(r.a, 'B', { type: 'decline', gameId: challengeTo(r, 'B').gameId, reason });
      await settle();
      expect(gameOf(r.a)).toMatchObject({ phase: 'over', detail: reason, by: 1 });
      // C had not answered: its prompt goes away too
      expect(signalsToOf(r.a, 'C', 'cancel')).toMatchObject([{ reason: 'start-failed' }]);
    }
  });

  it('130,000 ms without both answers: not-started, no-answer, with the seat of the guest that did not answer; the other gets CANCEL (could not start)', async () => {
    const r = await makeMeshRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] });
    await settle();
    await r.b.games.answer(ID.A, true);
    await r.clock.advance(129_999);
    expect(gameOf(r.a)!.phase).toBe('challenging');
    await r.clock.advance(1);
    expect(gameOf(r.a)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'no-answer', by: 2 });
    expect(signalsToOf(r.a, 'C', 'cancel')).toMatchObject([{ reason: 'no-answer' }]);
    expect(signalsToOf(r.a, 'B', 'cancel')).toMatchObject([{ reason: 'start-failed' }]);
  });

  it('an ACCEPT that arrives at 129,999 ms after its CHALLENGE was handed over counts; one at 130,000 ms does not', async () => {
    const r = await makeMeshRig();
    r.b.online.reachable = true;
    await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] });
    await settle();
    const id = challengeTo(r, 'B').gameId;
    await r.clock.advance(129_999);
    injectSignal(r.a, 'B', { type: 'accept', gameId: id });
    injectSignal(r.a, 'C', { type: 'accept', gameId: id });
    await settle();
    expect(gameOf(r.a)!.phase).toBe('starting');
    const q = await makeMeshRig();
    await q.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] });
    await settle();
    const qid = challengeTo(q, 'B').gameId;
    injectSignal(q.a, 'B', { type: 'accept', gameId: qid });
    await q.clock.advance(130_000); // the timer of the host ends the game at 130,000 ms
    injectSignal(q.a, 'C', { type: 'accept', gameId: qid });
    await settle();
    expect(gameOf(q.a)).toMatchObject({ phase: 'over', detail: 'no-answer' });
  });

  it('withdrawing the challenge sends CANCEL withdrawn to both guests; their prompts go away', async () => {
    const r = await makeMeshRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] });
    await settle();
    r.a.games.cancelChallenge();
    await settle();
    expect(gameOf(r.a)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'cancelled' });
    expect(signalsToOf(r.a, 'B', 'cancel')).toMatchObject([{ reason: 'withdrawn' }]);
    expect(signalsToOf(r.a, 'C', 'cancel')).toMatchObject([{ reason: 'withdrawn' }]);
    expect(r.b.games.view().incoming).toEqual([]);
    expect(r.c.games.view().incoming).toEqual([]);
  });

  it('the AI offer: a new challenge with a new game ID, the accepted guest on its seat and the AI on the free seat (rule 6)', async () => {
    const r = await makeMeshRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] });
    await settle();
    const oldId = challengeTo(r, 'B').gameId;
    await r.b.games.answer(ID.A, true);
    await r.c.games.answer(ID.A, false);
    await settle();
    await r.clock.advance(10_000); // the guest's rate stamp: one prompt per contact in 10,000 ms
    const offer = r.a.games.aiOffer()!;
    expect(offer.seats).toEqual([{ kind: 'me' }, { kind: 'contact', contactId: ID.B }, { kind: 'ai', strength: 2 }]);
    expect(await r.a.games.challenge(offer)).toBe('sent');
    await settle();
    const fresh = signalsToOf(r.a, 'B', 'challenge')[1] as Extract<AppSignal, { type: 'challenge' }>;
    expect(fresh.gameId).not.toEqual(oldId);
    expect([fresh.players, fresh.yourSeat, fresh.third]).toEqual([3, 1, { kind: 'ai', strength: 2 }]);
    // that guest must accept again
    expect(r.b.games.view().incoming).toHaveLength(1);
    // no offer for a game that did not end by a missing guest
    expect(r.b.games.aiOffer()).toBeNull();
  });
});

describe('glare of a host (rule 7)', () => {
  it('a host whose challenge crosses one with a smaller fingerprint yields: its whole game is withdrawn, CANCEL to both guests, and the incoming one is listed', async () => {
    const r = await makeMeshRig();
    await r.b.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.A, ID.C, 0), start: [] }); // B (fingerprint 0x02...) is out first
    await settle();
    await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] }); // A (0x01...) challenges B while B waits
    await settle();
    expect(gameOf(r.a)!.phase).toBe('challenging');
    expect(gameOf(r.b)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'crossed' });
    expect(signalsToOf(r.b, 'A', 'cancel')).toMatchObject([{ reason: 'withdrawn' }]);
    expect(signalsToOf(r.b, 'C', 'cancel')).toMatchObject([{ reason: 'withdrawn' }]);
    expect(r.b.games.view().incoming.map((i) => i.contactId)).toEqual([ID.A]);
  });

  it('a host whose challenge crosses one with a larger fingerprint keeps its own and ignores the incoming one', async () => {
    const r = await makeMeshRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] });
    await settle();
    await r.clock.advance(1_000);
    await r.b.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.A, ID.C, 0), start: [] });
    await settle();
    expect(gameOf(r.a)!.phase).toBe('challenging');
    expect(r.a.games.view().incoming).toEqual([]);
    expect(signalsToOf(r.a, 'B', 'cancel')).toEqual([]);
  });
});

describe('replays', () => {
  it('an ACCEPT for a challenge that timed out gets CANCEL no-answer, at most one per 10,000 ms; a replayed ACCEPT of a running game gets none', async () => {
    const r = await makeMeshRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] });
    await settle();
    const id = challengeTo(r, 'B').gameId;
    r.a.games.cancelChallenge();
    await settle();
    const before = signalsToOf(r.a, 'B', 'cancel').length;
    injectSignal(r.a, 'B', { type: 'accept', gameId: id });
    injectSignal(r.a, 'B', { type: 'accept', gameId: id });
    await settle();
    expect(signalsToOf(r.a, 'B', 'cancel').slice(before)).toMatchObject([{ reason: 'no-answer' }]);
    const q = await makeMeshRig();
    await startMeshGame(q);
    const gid = challengeTo(q, 'B').gameId;
    const n = q.a.online.sent.length;
    injectSignal(q.a, 'B', { type: 'accept', gameId: gid });
    await settle();
    expect(q.a.online.sent.slice(n).filter((x) => parseSignal(x.type, x.payload).kind === 'ok' && (parseSignal(x.type, x.payload) as { signal: AppSignal }).signal.type === 'cancel')).toEqual([]);
  });
});
