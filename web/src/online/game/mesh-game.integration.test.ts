/**
 * Criterion 30 of docs/plans/2026-12-14-online-help-and-three-players.spec.md ("Integration: three P5 instances over three P4 instances play a game of three to an outcome;
 * the three histories, levels and outcomes are equal"), and criterion 29 at the integration layer for one drop of every session, at the layer of its "Testing strategy": three
 * P5 instances (`createOnlineGames`) over three REAL P4 instances (`createOnline`, with real WebCrypto sealing) on P4's fake signalling server and fake peer connections
 * (`transport/testing/`). The app's `GameController` of each side runs on the fake engine; each side plays the first legal move of its position when its seat is on turn.
 *
 * Oracle (no expected value comes from the code under test):
 *   - the spec, "Moves and ACKs with two peers" and "Ending a three-player game": every move goes to both co-players, a board outcome ends the game for all three with END
 *     `finished`, and every side reaches `over` with reason `board`; a game of three has the turn order seat 0, 1, 2, ... (from the rules of the game);
 *   - the rules of the game: a game of three players on 4 rows ends at the latest at `moveLimit` plies (300; `src/game/variant.ts`), whatever the engine;
 *   - the spec, "A player drops" and "Sessions and reconnect": after a drop the sessions are rebuilt, the SYNC settles the state, and a game with a drop ends exactly like one without;
 *   - the Dafny model docs/verification/online-mesh: `P1_Settled` and `P2_Validity` (every move is the move of its seat's owner, a game without help carries the level 0).
 * Contribution: none of the unit-tested branches; the file shows that three runners and three sessions agree on the wire: the framing of MOVE, ACK and END through the real
 * session, the held move and the SYNC window under real ordering, and the end of all three sides with the same outcome.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { moveLimit } from '../../game/variant';
import { generateIdentity } from '../crypto/identity.ts';
import type { Identity } from '../crypto/identity.ts';
import { createOnline } from '../transport/index.ts';
import type { OnlineCore } from '../transport/index.ts';
import { FakeNet } from '../transport/testing/fake-peer.ts';
import { until } from '../transport/testing/fake-clock.ts';
import { FakeBrowser } from '../transport/testing/fake-tabs.ts';
import { DEFAULT_SETTINGS, FakeStore } from '../transport/testing/fake-store.ts';
import { b64, world } from '../transport/testing/helpers.ts';
import { IDENTITY_A, IDENTITY_B, contactOf } from '../transport/testing/node.ts';
import { MemoryStore } from './testing/fakes.ts';
import { CLOSED4, firstLegal, makeSide } from './testing/rig.ts';
import type { Side } from './testing/rig.ts';
import type { GameView, SeatChoice } from './types.ts';

const URL = 'wss://signal.example.test/v2/ws';
/** The third installation has a fresh identity (the production generator); the contact IDs are the base64url of the fingerprints. */
const ids = { A: b64(IDENTITY_A.fp), B: b64(IDENTITY_B.fp), C: '' };

interface Trio {
  w: ReturnType<typeof world>;
  net: FakeNet;
  sides: [Side, Side, Side];
  cores: OnlineCore[];
  drive(done: () => boolean, limit?: number): Promise<void>;
}

const open: Trio[] = [];
afterEach(() => {
  for (const t of open.splice(0)) {
    for (const s of t.sides) s.games.shutdown();
    for (const c of t.cores) c.shutdown();
  }
});

/** Three installations that are contacts of each other, all online, each with a P5 instance on its P4 instance. */
async function trio(): Promise<Trio> {
  const w = world();
  const net = new FakeNet(w.clock);
  const identityC: Identity = await generateIdentity();
  ids.C = b64(identityC.fp);
  const identities = { A: IDENTITY_A, B: IDENTITY_B, C: identityC };
  const names = ['A', 'B', 'C'] as const;
  const cores: OnlineCore[] = [];
  const sides: Side[] = [];
  for (const [i, n] of names.entries()) {
    const store = new FakeStore(identities[n]);
    store.contactList = names.filter((m) => m !== n).map((m) => contactOf(identities[m]));
    store.settingsValue = { ...DEFAULT_SETTINGS };
    const core = await createOnline({ store, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: net.peers, tabs: new FakeBrowser().tab() });
    cores.push(core);
    const mem = new MemoryStore(identities[n].fp, names.filter((m) => m !== n).map((m) => ({ id: ids[m], fp: identities[m].fp })));
    sides.push(await makeSide((i === 0 ? 'A' : 'B') as 'A' | 'B', core as never, mem, w.clock as never, i + 1));
  }
  const established = new Set<number>();
  const drive = async (done: () => boolean, limit = 400): Promise<void> => {
    for (let i = 0; i < limit && !done(); i++) {
      await w.clock.advance(100);
      for (let k = 0; k < 4; k++) await new Promise<void>((r) => setImmediate(r)); // the real WebCrypto of the sessions runs outside the fake clock
      for (const pc of net.pcs) {
        const other = net.partnerOf(pc);
        if (!established.has(pc.id) && other && pc.channel && other.channel && pc.channel.readyState === 'connecting' && pc.remoteDescriptions.length > 0 && other.remoteDescriptions.length > 0) {
          established.add(pc.id);
          established.add(other.id);
          await net.establish(pc);
        }
      }
    }
  };
  const t: Trio = { w, net, sides: sides as [Side, Side, Side], cores, drive };
  open.push(t);
  await w.clock.advance(3001);
  await until('all online', () => cores.every((c, i) => names.filter((m) => m !== names[i]).every((m) => c.state().contacts[ids[m]] === 'online')), 20_000);
  return t;
}

const gv = (s: Side): GameView | null => s.games.view().game;
const phase = (s: Side): string | null => gv(s)?.phase ?? null;

const seats = (): SeatChoice[] => [{ kind: 'me' }, { kind: 'contact', contactId: ids.B }, { kind: 'contact', contactId: ids.C }];

/** A hosts (seat 0), B sits on seat 1 and C on seat 2; both accept; all three reach `playing`. */
async function startGame(t: Trio): Promise<void> {
  const [a, b, c] = t.sides;
  expect(await a.games.challenge({ variant: CLOSED4, seats: seats(), start: [] })).toBe('sent');
  await t.drive(() => b.games.view().incoming.length === 1 && c.games.view().incoming.length === 1);
  await b.games.answer(ids.A, true);
  await c.games.answer(ids.A, true);
  await t.drive(() => t.sides.every((s) => phase(s) === 'playing'), 1_200);
  expect(t.sides.map(phase)).toEqual(['playing', 'playing', 'playing']);
}

const ended = (t: Trio): boolean => t.sides.every((s) => phase(s) === 'over');
const turnOf = (s: Side): boolean => (phase(s) === 'playing' || phase(s) === 'waiting-for-opponent') && (gv(s) as { turn?: unknown }).turn === 'local';

/** Each side plays the first legal move of its position whenever its seat is on turn. Stops at an outcome or after `maxSteps` moves. */
async function playOn(t: Trio, stop: () => boolean, maxSteps: number): Promise<void> {
  for (let i = 0; i < maxSteps && !stop(); i++) {
    const mover = t.sides.find((s) => phase(s) === 'playing' && turnOf(s));
    if (!mover) {
      await t.drive(() => t.sides.some((s) => phase(s) === 'playing' && turnOf(s)) || stop(), 40);
      continue;
    }
    const before = mover.controller.state.history.length;
    await mover.games.playLocal(firstLegal(mover));
    await t.drive(() => t.sides.every((s) => s.controller.state.history.length > before) || stop(), 60);
  }
}

function expectEqualSides(t: Trio): void {
  const [a, b, c] = t.sides;
  const h = a.controller.state.history;
  expect([...b.controller.state.history]).toEqual([...h]);
  expect([...c.controller.state.history]).toEqual([...h]);
  expect(gv(b)!.levels).toEqual(gv(a)!.levels);
  expect(gv(c)!.levels).toEqual(gv(a)!.levels);
  expect(b.controller.state.outcome).toEqual(a.controller.state.outcome);
  expect(c.controller.state.outcome).toEqual(a.controller.state.outcome);
  expect(gv(a)!.levels).toEqual(h.map(() => 0)); // a game without help: every move carries the level 0
}

describe('criterion 30: three P5 instances over three P4 instances, a game of three played to an outcome', () => {
  it('host and two guests play from the start to a board outcome; histories, levels and outcomes are equal, and all three end as `board`', async () => {
    const t = await trio();
    await startGame(t);
    await playOn(t, () => ended(t), 1_200);
    expect(ended(t)).toBe(true);
    const n = t.sides[0].controller.state.history.length;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(moveLimit(t.sides[0].controller.state.variant));
    expect(t.sides[0].controller.state.outcome).not.toBeNull();
    expectEqualSides(t);
    expect(t.sides.map((s) => (gv(s) as { reason?: string }).reason)).toEqual(['board', 'board', 'board']);
  }, 170_000);

  it('with every session dropped in the middle (criterion 29, integration): the sessions are rebuilt, the SYNCs settle, and the game ends like one without a drop', async () => {
    const t = await trio();
    await startGame(t);
    await playOn(t, () => t.sides[0].controller.state.history.length >= 12 || ended(t), 80);
    const lengthBefore = t.sides[0].controller.state.history.length;
    expect(lengthBefore).toBeGreaterThanOrEqual(12);
    const connectionsBefore = t.net.pcs.length;
    for (const pc of t.net.pcs) pc.channel?.close();
    await t.drive(() => t.sides.every((s) => phase(s) === 'waiting-for-opponent') || t.net.pcs.length > connectionsBefore, 20);
    await t.drive(() => t.net.pcs.length > connectionsBefore && t.sides.every((s) => phase(s) === 'playing'), 1_500);
    expect(t.net.pcs.length).toBeGreaterThan(connectionsBefore);
    expect(t.sides.map(phase)).toEqual(['playing', 'playing', 'playing']);
    expect(t.sides[1].controller.state.history.length).toBe(lengthBefore);
    await playOn(t, () => ended(t), 1_200);
    expect(ended(t)).toBe(true);
    expectEqualSides(t);
  }, 175_000);
});
