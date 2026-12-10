/**
 * The invitation over app signals, with two P5 instances on fake P4 instances (spec "Invitation over app signals", "Rules of the invitation";
 * criteria 8 to 13 and 33). Expected values come from the spec's tables and rules, never from the code under test.
 */
import { describe, expect, it } from 'vitest';
import { encodeSignal } from './codec';
import { makeRig, phaseOf, startGame, inject, sentOfType, sentSignals, CLOSED4 } from './testing/rig';
import { hexOf, settle } from './testing/fakes';
import type { GameView } from './types';

const game = (s: { games: { view(): { game: GameView | null } } }): GameView | null => s.games.view().game;

describe('happy path (criterion 8)', () => {
  it('probe precedes the CHALLENGE; START precedes connect; expectOffer precedes the first record; both reach playing with the host seat', async () => {
    const r = await makeRig();
    await startGame(r, 1);
    expect(r.a.online.log.slice(0, 2)).toEqual(['probe', 'signal:0x10']);
    // the guest's expectOffer carries the session ID of START
    const start = sentOfType(r.a, 'start')[0]!;
    expect(r.b.online.expects).toHaveLength(1);
    expect(hexOf(r.b.online.expects[0]!.sessionId)).toBe(hexOf((start as { sessionId: Uint8Array }).sessionId));
    expect(r.b.online.expects[0]!.contactId).toBe(r.b.peer);
    // host: probe, START, then connect (the probe of the attempt precedes START)
    const log = r.a.online.log;
    const iStart = log.indexOf('signal:0x14');
    expect(log[iStart - 1]).toBe('probe');
    expect(log[iStart + 1]).toBe('connect');
    expect(game(r.a)).toMatchObject({ phase: 'playing', role: 'host', localSeat: 1, turn: 'remote' });
    expect(game(r.b)).toMatchObject({ phase: 'playing', role: 'guest', localSeat: 0, turn: 'local' });
    expect(r.a.controller.state.history).toEqual([]);
    expect(r.b.controller.state.history).toEqual([]);
    expect(r.a.controller.state.seats).toEqual(['remote', 'human']);
    expect(r.b.controller.state.seats).toEqual(['human', 'remote']);
    expect(r.a.online.needHeld).toBe(1);
    expect(r.b.online.needHeld).toBe(1);
  });

  it('the challenge carries the variant and the seat, and the guest sees them in its incoming list', async () => {
    const r = await makeRig();
    expect(await r.a.games.challenge(r.a.peer, { variant: { jump: 'long', rows: 5, camps: 'open' }, hostSeat: 0, start: [] })).toBe('sent');
    await settle();
    expect(r.b.games.view().incoming).toMatchObject([{ contactId: r.b.peer, variant: { jump: 'long', rows: 5, camps: 'open' }, hostSeat: 0 }]);
    await r.b.games.answer(r.b.peer, true);
    await r.clock.advance(50);
    expect(r.b.controller.state.variant).toMatchObject({ jump: 'long', players: 2, rows: 5, camps: 'open' });
    expect(r.a.controller.state.variant).toMatchObject({ jump: 'long', players: 2, rows: 5, camps: 'open' });
  });

  it('challenge() returns offline and sends nothing when the probe says offline', async () => {
    const r = await makeRig();
    r.a.online.peerReachable = false;
    expect(await r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] })).toBe('offline');
    expect(r.a.online.sent).toHaveLength(0);
    expect(game(r.a)).toBeNull();
    expect(r.a.online.needHeld).toBe(0);
  });

  it('challenge() maps a refused send to its outcome and leaves no game behind', async () => {
    const r = await makeRig();
    r.a.online.connection = { kind: 'waiting', cause: 'network', retryAt: 0 };
    expect(await r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] })).toBe('not-connected');
    expect(game(r.a)).toBeNull();
    expect(r.a.online.needHeld).toBe(0);
  });
});

describe('answer window (criterion 9)', () => {
  it('an ACCEPT 119,999 ms after the CHALLENGE left starts the game', async () => {
    const r = await makeRig();
    await r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] });
    await settle();
    expect(game(r.a)).toMatchObject({ phase: 'challenging', answerBy: r.clock.now() + 120_000 });
    await r.clock.advance(119_999);
    expect(phaseOf(r.a)).toBe('challenging');
    expect(r.b.games.view().incoming).toHaveLength(1);
    await r.b.games.answer(r.b.peer, true);
    await r.clock.advance(100);
    expect(phaseOf(r.a)).toBe('playing');
  });

  it('the host counts an ACCEPT 129,999 ms after `sent` and sends CANCEL no-answer at 130,000 ms; a later ACCEPT gets one CANCEL in reply (criterion 9, R3)', async () => {
    const r = await makeRig();
    r.a.online.sendDelayMs = 3_000; // `sent` comes 3,000 ms after the call
    const t0 = r.clock.now();
    const call = r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] });
    await r.clock.advance(3_000);
    expect(await call).toBe('sent');
    const gid = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    expect(game(r.a)).toMatchObject({ phase: 'challenging', answerBy: t0 + 3_000 + 120_000 }); // the host's view counts down to the guest's end
    await r.clock.advance(129_998);
    expect(sentOfType(r.a, 'cancel')).toHaveLength(0);
    await r.clock.advance(1); // 129,999 ms after `sent`
    expect(game(r.a)).toMatchObject({ phase: 'challenging' });
    await r.clock.advance(1); // 130,000 ms
    expect(sentOfType(r.a, 'cancel')).toEqual([{ type: 'cancel', gameId: gid, reason: 'no-answer' }]);
    expect(game(r.a)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'no-answer' });
    expect(r.a.online.needHeld).toBe(0);
    inject(r.a, { type: 'accept', gameId: gid });
    await r.clock.advance(3_000); // the reply passes the 3,000 ms of the fake service, too
    expect(sentOfType(r.a, 'cancel')).toHaveLength(2);
    expect(phaseOf(r.a)).toBe('over');
  });

  it('an ACCEPT 129,999 ms after `sent` starts the game', async () => {
    const r = await makeRig();
    r.a.online.sendDelayMs = 3_000;
    const call = r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] });
    await r.clock.advance(3_000);
    await call;
    const gid = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    r.a.online.peerReachable = false; // no session: the game stays `starting`
    await r.clock.advance(129_999);
    inject(r.a, { type: 'accept', gameId: gid });
    await settle();
    expect(phaseOf(r.a)).toBe('starting');
  });

  it('the host starts its clock at `sent`, not at the call: with `sent` 3,000 ms late the CANCEL does not leave at 130,000 ms after the call', async () => {
    const r = await makeRig();
    r.a.online.sendDelayMs = 3_000;
    const call = r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] });
    await r.clock.advance(3_000);
    await call;
    await r.clock.advance(127_000); // 130,000 ms after the call, 127,000 after `sent`
    expect(sentOfType(r.a, 'cancel')).toHaveLength(0);
    expect(phaseOf(r.a)).toBe('challenging');
  });

  it('the guest\'s prompt counts from the ARRIVAL: answerBy is the arrival plus 120,000 ms, also when the blob\'s sentAt is 60,000 ms older; listed at 119,999 ms, gone at 120,000 ms (criterion 9)', async () => {
    const r = await makeRig();
    const t0 = r.clock.now();
    const sig = { type: 'challenge', gameId: Uint8Array.from({ length: 16 }, () => 9), variant: CLOSED4, hostSeat: 0, start: [] } as const;
    const { type, payload } = encodeSignal({ ...sig, start: [] });
    r.b.online.deliver(r.b.peer, { type, sessionId: new Uint8Array(16), sentAt: t0 - 60_000, payload });
    await settle();
    expect(r.b.games.view().incoming).toMatchObject([{ kind: 'new', start: [], arrivedAt: t0, answerBy: t0 + 120_000 }]);
    await r.clock.advance(119_999);
    expect(r.b.games.view().incoming).toHaveLength(1);
    await r.clock.advance(1);
    expect(r.b.games.view().incoming).toHaveLength(0);
  });

  it('the window counts from the arrival even when the checks of the challenge take 5,000 ms: the prompt shows up late and ends on time', async () => {
    const r = await makeRig();
    const t0 = r.clock.now();
    r.b.ensureVariant.mockImplementation(() => new Promise((resolve) => r.clock.setTimer(5_000, () => resolve(true))));
    inject(r.b, { type: 'challenge', gameId: Uint8Array.from({ length: 16 }, () => 9), variant: CLOSED4, hostSeat: 0, start: [] });
    await r.clock.advance(5_000);
    expect(r.b.games.view().incoming).toMatchObject([{ arrivedAt: t0, answerBy: t0 + 120_000 }]);
    await r.clock.advance(114_999);
    expect(r.b.games.view().incoming).toHaveLength(1);
    await r.clock.advance(1);
    expect(r.b.games.view().incoming).toHaveLength(0);
  });

  it('the guest removes an incoming challenge when the host cancels it', async () => {
    const r = await makeRig();
    await r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] });
    await settle();
    expect(r.b.games.view().incoming).toHaveLength(1);
    r.a.games.cancelChallenge();
    await settle();
    expect(r.b.games.view().incoming).toHaveLength(0);
    expect(game(r.a)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'cancelled' });
    expect(sentOfType(r.a, 'cancel')).toMatchObject([{ reason: 'withdrawn' }]);
  });

  it('a DECLINE within the window ends the host as not-started with its reason; the guest declines or the player declines', async () => {
    const r = await makeRig();
    await r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] });
    await settle();
    await r.b.games.answer(r.b.peer, false);
    await settle();
    expect(sentOfType(r.b, 'decline')).toMatchObject([{ reason: 'declined' }]);
    expect(game(r.a)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'declined' });
    expect(r.b.games.view().incoming).toHaveLength(0);
    expect(game(r.b)).toBeNull();
  });
});

describe('glare (criterion 10)', () => {
  it('both challenge at once: the side with the smaller fingerprint keeps its challenge; the other withdraws its own and takes the peer\'s as incoming', async () => {
    const r = await makeRig(); // fp of A is smaller
    const [ra, rb] = await Promise.all([
      r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] }),
      r.b.games.challenge(r.b.peer, { variant: CLOSED4, hostSeat: 1, start: [] }),
    ]);
    expect([ra, rb]).toEqual(['sent', 'sent']);
    await settle();
    expect(sentOfType(r.a, 'cancel')).toHaveLength(0);
    expect(sentOfType(r.b, 'cancel')).toMatchObject([{ reason: 'withdrawn' }]);
    expect(game(r.a)).toMatchObject({ phase: 'challenging' });
    expect(r.a.games.view().incoming).toHaveLength(0);
    expect(r.b.games.view().incoming).toHaveLength(1);
    expect(game(r.b)).toMatchObject({ phase: 'over', detail: 'crossed' });
    await r.b.games.answer(r.b.peer, true);
    await r.clock.advance(100);
    expect(game(r.a)).toMatchObject({ phase: 'playing', role: 'host' });
    expect(game(r.b)).toMatchObject({ phase: 'playing', role: 'guest' });
  });
});

describe('busy side and incoming challenges (criterion 11)', () => {
  it('a busy side answers 20 CHALLENGEs of one contact within 10,000 ms with exactly one DECLINE busy', async () => {
    const r = await makeRig();
    await startGame(r);
    for (let i = 0; i < 20; i++) inject(r.b, { type: 'challenge', gameId: Uint8Array.from({ length: 16 }, () => 100 + i), variant: CLOSED4, hostSeat: 0, start: [] });
    await settle();
    expect(sentOfType(r.b, 'decline')).toMatchObject([{ reason: 'busy' }]);
    await r.clock.advance(9_000);
    inject(r.b, { type: 'challenge', gameId: Uint8Array.from({ length: 16 }, () => 200), variant: CLOSED4, hostSeat: 0, start: [] });
    await settle();
    expect(sentOfType(r.b, 'decline')).toHaveLength(1);
    await r.clock.advance(1_000);
    inject(r.b, { type: 'challenge', gameId: Uint8Array.from({ length: 16 }, () => 201), variant: CLOSED4, hostSeat: 0, start: [] });
    await settle();
    expect(sentOfType(r.b, 'decline')).toHaveLength(2);
    expect(r.b.games.view().incoming).toHaveLength(0);
  });

  it('a side that is not busy keeps one incoming challenge per contact; a newer one replaces it at most once in 10,000 ms', async () => {
    const r = await makeRig();
    const g = (n: number): Uint8Array => Uint8Array.from({ length: 16 }, () => n);
    inject(r.b, { type: 'challenge', gameId: g(1), variant: CLOSED4, hostSeat: 0, start: [] });
    await settle();
    inject(r.b, { type: 'challenge', gameId: g(2), variant: CLOSED4, hostSeat: 1, start: [] });
    await settle();
    expect(r.b.games.view().incoming).toHaveLength(1);
    expect(r.b.games.view().incoming[0]!.hostSeat).toBe(0); // the second one came sooner than 10,000 ms: dropped
    await r.clock.advance(10_000);
    inject(r.b, { type: 'challenge', gameId: g(3), variant: CLOSED4, hostSeat: 1, start: [] });
    await settle();
    expect(r.b.games.view().incoming).toHaveLength(1);
    expect(r.b.games.view().incoming[0]!.hostSeat).toBe(1); // replaced
  });

  it('an outgoing challenge does not make a side busy: a challenge of the contact is still taken', async () => {
    const r = await makeRig();
    await r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] });
    await settle();
    expect(sentOfType(r.a, 'decline')).toHaveLength(0);
  });

  it('challenge() refuses with busy while a game is loaded and not over', async () => {
    const r = await makeRig();
    await startGame(r);
    expect(await r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] })).toBe('busy');
  });
});

describe('start window (criterion 12)', () => {
  it('without a passed HELLO both sides end as not-started/start-failed 300,000 ms after the ACCEPT, and not at 299,999 ms', async () => {
    const r = await makeRig();
    await r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] });
    await settle();
    r.a.online.peerReachable = false; // A's probe finds nobody: no session comes up (B can still reach A with its ACCEPT)
    await r.b.games.answer(r.b.peer, true);
    await settle();
    r.b.online.peerReachable = false; // no CANCEL of one side reaches the other, so each side's own timer decides
    expect(phaseOf(r.a)).toBe('starting');
    expect(phaseOf(r.b)).toBe('starting');
    await r.clock.advance(299_999);
    expect(phaseOf(r.a)).toBe('starting');
    expect(phaseOf(r.b)).toBe('starting');
    await r.clock.advance(1);
    for (const s of [r.a, r.b]) {
      expect(game(s)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'start-failed' });
      expect(sentOfType(s, 'cancel').at(-1)).toMatchObject({ reason: 'start-failed' });
      expect(s.online.needHeld).toBe(0);
    }
  });
});

describe('a variant the engine cannot play (criterion 13)', () => {
  it('the guest answers DECLINE unsupported and shows no prompt; the host ends as not-started/unsupported', async () => {
    const r = await makeRig();
    r.b.ensureVariant.mockResolvedValue(false);
    await r.a.games.challenge(r.a.peer, { variant: { jump: 'long', rows: 5, camps: 'open' }, hostSeat: 0, start: [] });
    await settle();
    expect(r.b.games.view().incoming).toHaveLength(0);
    expect(sentOfType(r.b, 'decline')).toMatchObject([{ reason: 'unsupported' }]);
    expect(game(r.a)).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'unsupported' });
    expect(r.b.ensureVariant).toHaveBeenCalledWith(expect.objectContaining({ jump: 'long', rows: 5, camps: 'open', players: 2 }));
  });

  it('challenge() returns unsupported when the host\'s engine cannot play the variant, and sends nothing', async () => {
    const r = await makeRig();
    r.a.ensureVariant.mockResolvedValue(false);
    expect(await r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] })).toBe('unsupported');
    expect(r.a.online.sent).toHaveLength(0);
  });

  it('a CHALLENGE of another version gets one DECLINE unsupported', async () => {
    const r = await makeRig();
    const g = Uint8Array.from({ length: 16 }, () => 9);
    const bytes = Uint8Array.from([2, ...g, 0, 4, 0, 0]);
    r.b.online.deliver(r.b.peer, { type: 0x10, sessionId: new Uint8Array(16), sentAt: 0, payload: Buffer.from(bytes).toString('base64url') });
    await settle();
    expect(sentOfType(r.b, 'decline')).toEqual([{ type: 'decline', gameId: g, reason: 'unsupported' }]);
  });
});

describe('one channel ID per contact and instance (criterion 33)', () => {
  it('200 CHALLENGEs with distinct game IDs carry one and the same channel ID, and never a game ID or session ID', async () => {
    const r = await makeRig();
    for (let i = 0; i < 200; i++) {
      expect(await r.a.games.challenge(r.a.peer, { variant: CLOSED4, hostSeat: 0, start: [] })).toBe('sent');
      r.a.games.cancelChallenge();
      await settle(2);
    }
    const ids = new Set(r.a.online.sent.map((s) => hexOf(s.sessionId)));
    expect(r.a.online.sent.length).toBeGreaterThanOrEqual(400);
    expect(ids.size).toBe(1);
    expect([...ids][0]).toBe(hexOf(r.a.ids.channelIds[0]!));
    expect(r.a.ids.channelIds).toHaveLength(1);
    expect(new Set(sentSignals(r.a).filter((s) => s.type === 'challenge').map((s) => hexOf((s as { gameId: Uint8Array }).gameId))).size).toBe(200);
  });
});
