/**
 * The numeric boundaries and the guards of a game of three people that the other test files pass at one side only (found by the manual mutation of step 3a): the 2,000 ms
 * between two attempts on one link, the 10,000 ms of RETRY, the 2,000 ms between two honoured STARTs, the 1,000 ms of HELP, the 600,000 ms of automatic attempts, and the guards of
 * a signal of another game.
 * Oracle: docs/plans/2026-12-14-online-help-and-three-players.spec.md ("The mesh", "When HELP and the levels travel", "A player drops") and docs/plans/2026-12-10-online-game.spec.md
 * ("Sessions and reconnect": 2,000 ms between two attempts and between two honoured STARTs, one RETRY per 10,000 ms, 600,000 ms of automatic attempts; "Rules of the invitation",
 * rule 3: one challenge per contact). Each boundary is taken at the ON point and one millisecond before it. Every expected value is derived from those numbers.
 * Contribution: the mutants of the comparisons named above survived the first tests (the tests used values far from the boundary); each test here pins both sides of one comparison.
 */
import { describe, expect, it } from 'vitest';
import { ID, injectSignal, makeMeshRig, messagesOf, signalsToOf, startMeshGame } from './testing/mesh-fakes';
import type { MeshRig, MeshSide } from './testing/mesh-fakes';
import { CLOSED4 } from './testing/rig';
import { settle } from './testing/fakes';

const view = (s: MeshSide) => s.games.view().game;
const link = (s: MeshSide, seat: number) => view(s)!.links!.find((l) => l.seat === seat)!;
const last = (r: MeshRig, from: 'A' | 'B' | 'C', to: 'A' | 'B' | 'C') => r.net.links.filter((l) => l.from === from && l.to === to).at(-1)!;

describe('2,000 ms between two attempts on one link', () => {
  it('"Reconnect" of a link that has a session closes it and attempts again: a new session', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(3_000);
    const n = r.a.online.connects.length;
    r.a.games.reconnect(ID.B);
    await r.clock.advance(100);
    expect(r.a.online.connects).toHaveLength(n + 1);
    expect(last(r, 'A', 'B').initiator.isLive).toBe(true);
    expect(r.net.links.filter((l) => l.from === 'A' && l.to === 'B')[0]!.initiator.isLive).toBe(false);
    expect(link(r.a, 1).phase).toBe('playing');
  });

  it('a click 1,999 ms after the last attempt waits for nothing and is dropped; one at 2,000 ms attempts', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(25_000);
    r.net.blocked.add('AC');
    last(r, 'A', 'C').drop();
    await settle(); // the automatic attempt, at once
    const n = r.a.online.connects.length;
    await r.clock.advance(1_999);
    r.a.games.reconnect(ID.C);
    await settle();
    expect(r.a.online.connects).toHaveLength(n);
    await r.clock.advance(1);
    r.a.games.reconnect(ID.C);
    await settle();
    expect(r.a.online.connects).toHaveLength(n + 1);
  });
});

describe('one RETRY per 10,000 ms', () => {
  const broken = async (): Promise<{ r: MeshRig; gameId: Uint8Array }> => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    await r.clock.advance(70_000); // the `room.open` of the start are out of the 60,000 ms window
    r.net.blocked.add('AC');
    last(r, 'A', 'C').drop();
    await settle();
    return { r, gameId };
  };

  it('a RETRY that A honours: a second at 9,999 ms later is not, one at 10,000 ms later is', async () => {
    const { r, gameId } = await broken();
    await r.clock.advance(3_000); // past the 2,000 ms between two attempts
    const n = r.a.online.connects.length;
    injectSignal(r.a, 'C', { type: 'retry', gameId });
    await settle();
    expect(r.a.online.connects).toHaveLength(n + 1);
    await r.clock.advance(9_999);
    injectSignal(r.a, 'C', { type: 'retry', gameId });
    await settle();
    const meanwhile = r.a.online.connects.length;
    await r.clock.advance(1);
    injectSignal(r.a, 'C', { type: 'retry', gameId });
    await settle();
    expect(r.a.online.connects.length).toBe(meanwhile + 1);
  });

  it('a RETRY while an attempt for that link runs is not honoured and does not use the 10,000 ms', async () => {
    const { r, gameId } = await broken();
    await r.clock.advance(3_000);
    let release!: () => void;
    r.a.online.probeGate = new Promise<void>((res) => (release = res));
    r.a.games.reconnect(ID.C); // the attempt starts and waits at the probe
    await settle();
    const n = r.a.online.connects.length;
    injectSignal(r.a, 'C', { type: 'retry', gameId }); // while it runs
    await settle();
    r.a.online.probeGate = null;
    release();
    await settle();
    await r.clock.advance(3_000);
    injectSignal(r.a, 'C', { type: 'retry', gameId }); // 3,000 ms later: the one before did not count
    await settle();
    expect(r.a.online.connects.length).toBeGreaterThan(n + 1);
  });

  it('a guest sends RETRY for a link at most once in 10,000 ms: not at 9,999 ms, again at 10,000 ms', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(25_000);
    r.net.blocked.add('AC');
    r.net.blocked.add('BC');
    last(r, 'A', 'C').drop();
    last(r, 'B', 'C').drop();
    await settle();
    r.c.games.reconnect(ID.A);
    await r.clock.advance(9_999);
    r.c.games.reconnect(ID.A);
    await settle();
    expect(signalsToOf(r.c, 'A', 'retry')).toHaveLength(1);
    await r.clock.advance(1);
    r.c.games.reconnect(ID.A);
    await settle();
    expect(signalsToOf(r.c, 'A', 'retry')).toHaveLength(2);
  });
});

describe('a START that is a copy, or comes too soon', () => {
  it('a copy of the START whose offer is awaited changes nothing, however late it comes', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    await r.clock.advance(10_000);
    const sid = new Uint8Array(16).fill(0xc1);
    r.c.online.reachable = false; // B's own attempts cannot interfere
    injectSignal(r.c, 'B', { type: 'start', gameId, sessionId: sid });
    await settle();
    const n = r.c.online.expects.length;
    await r.clock.advance(10_000);
    injectSignal(r.c, 'B', { type: 'start', gameId, sessionId: sid });
    await settle();
    expect(r.c.online.expects).toHaveLength(n);
  });

  it('a copy of the START of the open session changes nothing, and the session stays open', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    await r.clock.advance(10_000);
    const open = r.net.links.find((l) => l.from === 'A' && l.to === 'C')!;
    const n = r.c.online.expects.length;
    injectSignal(r.c, 'A', { type: 'start', gameId, sessionId: open.initiator.sessionId });
    await settle();
    expect(r.c.online.expects).toHaveLength(n);
    expect(open.responder.isLive).toBe(true);
    expect(link(r.c, 0).phase).toBe('playing');
  });

  it('a START 1,999 ms after the one honoured is not honoured; one at 2,000 ms is', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    await r.clock.advance(10_000);
    r.c.online.reachable = false;
    injectSignal(r.c, 'B', { type: 'start', gameId, sessionId: new Uint8Array(16).fill(0xd1) });
    await settle();
    const n = r.c.online.expects.length;
    await r.clock.advance(1_999);
    injectSignal(r.c, 'B', { type: 'start', gameId, sessionId: new Uint8Array(16).fill(0xd2) });
    await settle();
    expect(r.c.online.expects).toHaveLength(n);
    await r.clock.advance(1);
    injectSignal(r.c, 'B', { type: 'start', gameId, sessionId: new Uint8Array(16).fill(0xd3) });
    await settle();
    expect(r.c.online.expects).toHaveLength(n + 1);
  });
});

describe('one HELP per link in 1,000 ms', () => {
  it('a change 999 ms after the last HELP waits; the HELP goes at 1,000 ms', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(2_000);
    await r.a.games.setHelpLevel('targets'); // goes at once
    await settle();
    const helps = () => messagesOf(r.a, 'B').filter((m) => m.type === 'help');
    expect(helps()).toHaveLength(1);
    await r.clock.advance(999);
    await r.a.games.setHelpLevel('ai');
    await settle();
    expect(helps()).toHaveLength(1);
    await r.clock.advance(1);
    expect(helps()).toEqual([{ type: 'help', help: 1 }, { type: 'help', help: 2 }]);
  });
});

describe('600,000 ms of automatic attempts', () => {
  const stuck = async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(25_000);
    r.a.online.autoOpen = false; // the attempt's session never opens
    const t0 = r.clock.now();
    last(r, 'A', 'C').drop();
    await settle();
    return { r, t0 };
  };

  it('a session that fails 1 ms before the 600,000 ms keeps the attempts going; one that fails at 600,000 ms does not', async () => {
    const a = await stuck();
    await a.r.clock.advance(599_999);
    last(a.r, 'A', 'C').fail('no-path');
    await settle();
    expect(link(a.r.a, 2).auto).toBe(true);
    const b = await stuck();
    await b.r.clock.advance(600_000);
    last(b.r, 'A', 'C').fail('no-path');
    await settle();
    expect(link(b.r.a, 2).auto).toBe(false);
  });
});

describe('the time of a link that waits', () => {
  it('a link that stopped its automatic attempts (relay limit) and is tried again on demand keeps its first time: the attempts end 600,000 ms after it went down', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.clock.advance(70_000);
    r.net.blocked.add('AC');
    const t0 = r.clock.now();
    last(r, 'A', 'C').fail('relay-limit'); // no automatic attempts for this cause
    await settle();
    expect(link(r.a, 2)).toMatchObject({ auto: false, since: t0 });
    await r.clock.advance(100_000);
    r.a.games.reconnect(ID.C); // an attempt on demand: its session fails, and the link waits again
    await settle();
    expect(link(r.a, 2)).toMatchObject({ auto: true, since: t0 }); // inside the 600,000 ms of the first time
    // the next automatic attempt gets a session that never opens, so no end of a session re-reads the time: the timer alone ends the attempts
    r.net.blocked.delete('AC');
    r.a.online.autoOpen = false;
    await r.clock.advance(25_000);
    expect(link(r.a, 2).phase).toBe('down'); // a session in its handshake is not open: the link still waits ("Phases and the view for three")
    await r.clock.advance(t0 + 600_000 - r.clock.now() - 1);
    expect(link(r.a, 2).auto).toBe(true);
    await r.clock.advance(1);
    expect(link(r.a, 2).auto).toBe(false);
  });
});

describe('signals of another game, and of a contact that is no guest', () => {
  it('a CANCEL, END, START or RETRY with another game ID changes nothing', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const other = new Uint8Array(16).fill(0x99);
    await r.clock.advance(10_000);
    const n = r.a.online.expects.length + r.a.online.connects.length;
    injectSignal(r.a, 'B', { type: 'cancel', gameId: other, reason: 'withdrawn' });
    injectSignal(r.a, 'B', { type: 'end', gameId: other, kind: 'left', by: 1, moves: [], levels: [] });
    injectSignal(r.a, 'B', { type: 'retry', gameId: other });
    injectSignal(r.a, 'B', { type: 'start', gameId: other, sessionId: new Uint8Array(16).fill(1) });
    await settle();
    expect(view(r.a)!.phase).toBe('playing');
    expect(r.a.online.expects.length + r.a.online.connects.length).toBe(n);
  });

  it('while the host\'s challenge is out, a challenge from a contact that is none of its guests is listed, not a glare', async () => {
    const r = await makeMeshRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: [{ kind: 'me' }, { kind: 'contact', contactId: ID.B }, { kind: 'contact', contactId: ID.C }], start: [] });
    await settle();
    injectSignal(r.a, 'D', { type: 'challenge', gameId: new Uint8Array(16).fill(0x55), variant: CLOSED4, players: 2, hostSeat: 0, yourSeat: 1, third: { kind: 'none' }, start: [] });
    await settle();
    expect(r.a.games.view().incoming.map((i) => i.contactId)).toEqual([ID.D]);
    expect(view(r.a)!.phase).toBe('challenging');
  });
});

describe('the game on the controller and the level of a co-player', () => {
  it('another game with the same seats but another variant ends the game', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const v = r.a.controller.state.variant;
    await r.a.controller.newGame({ seats: ['human', 'remote', 'remote'], variant: { ...v, jump: v.jump === 'long' ? 'adjacent' : 'long' } });
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'left' });
  });

  it('the level of a co-player is "last known" from the end of its session until its next HELLO', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    expect(view(r.a)!.seats.map((s) => s.lastKnown)).toEqual([false, false, false]);
    r.net.blocked.add('AB');
    last(r, 'A', 'B').drop();
    await settle();
    expect(view(r.a)!.seats.map((s) => s.lastKnown)).toEqual([false, true, false]);
  });

  it('an END of a game with a start position is merged first: its extension adds the move of the seat that sent it, then the end applies (P5 spec, "Receiving END")', async () => {
    const r = await makeMeshRig();
    const variant = { jump: 'adjacent', players: 3, rows: 4, camps: 'closed' } as never;
    const first = (await r.a.engine.legalMoves([], variant))[0]!;
    const second = (await r.a.engine.legalMoves([first], variant))[0]!;
    const { gameId } = await startMeshGame(r, { start: [first] });
    injectSignal(r.a, 'B', { type: 'end', gameId, kind: 'left', by: 1, moves: [first, second], levels: [3, 0] }); // ply 1 is seat 1's, B's own move
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'opponent-left', by: 1, levels: [3, 0] });
    expect([...r.a.controller.state.history]).toEqual([first, second]);
  });
});
