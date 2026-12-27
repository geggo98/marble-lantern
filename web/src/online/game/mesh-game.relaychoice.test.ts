/**
 * "Play directly this time" in a game of three people acts on the link whose relay failed, not on every link (finding of 2026-12-15, privacy, blocking).
 * Oracle: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "The mesh: links, sessions and attempts", bullet "Every P5 session rule holds per link":
 *   "START, `expectOffer` with the announced session ID, the 15,000 ms of the session protocol (...), the cause table, "Play directly this time", "Try later" (P5 spec, "Sessions and reconnect")."
 * and docs/adr/0007-online-consent-and-privacy-notice.md, "W-RELAY and W-RELAY-BUSY: the relay": "'Play directly this time' starts this one game as if 'Hide my IP address' were off,
 * so the contact [name] of the text gets the IP address; the stored choice for the contact and the global setting stay as they are. The choice holds for every later session of that game."
 * W-RELAY-BUSY names one contact, so only the connection to that contact loses the hiding. The P5 spec, "Sessions and reconnect": "the side passes `directOnce: true` for every later
 * session of this game" (of the link that the choice answers).
 * `hiddenFrom` of the fake P4 models the per-contact setting `ipChoice: 'hidden'`: a session with such a contact is relay-only unless `directOnce` is set for it
 * (`relayOnlyFor` in `transport/index.ts`).
 * Contribution: these tests take the branch of `relayChoice` that chooses the links for `directOnce`; they close no coverage gap of the existing line coverage but pin the finding.
 */
import { describe, expect, it } from 'vitest';
import { makeMeshRig, signalsToOf, startMeshGame } from './testing/mesh-fakes';
import type { MeshRig, MeshSide, Name } from './testing/mesh-fakes';
import { settle } from './testing/fakes';

const view = (s: MeshSide) => s.games.view().game;
const link = (s: MeshSide, seat: number) => view(s)!.links!.find((l) => l.seat === seat)!;
const last = (r: MeshRig, from: Name, to: Name) => r.net.links.filter((l) => l.from === from && l.to === to).at(-1)!;

describe('"Play directly this time" holds for the link whose relay failed only (spec, "Every P5 session rule holds per link"; ADR 0007, W-RELAY-BUSY)', () => {
  it('host: A hides its IP address from C only; the relay to B fails; the choice reaches the connection to B and never the one to C', async () => {
    const r = await makeMeshRig();
    r.a.online.hiddenFrom.add('C'); // A -> C: ipChoice 'hidden'; A -> B: not hidden
    await startMeshGame(r);
    await r.clock.advance(25_000);
    const cBefore = r.a.online.connects.filter((c) => c.to === 'C').length;
    r.net.blocked.add('AB');
    last(r, 'A', 'B').fail('relay-unavailable', 'D'); // the relay to B failed; the text W-RELAY-BUSY names B
    await settle();
    expect(link(r.a, 1)).toMatchObject({ phase: 'down', relayBusy: 'D' });
    expect(link(r.a, 2)).toMatchObject({ phase: 'playing', relayBusy: null });
    r.net.blocked.delete('AB');
    r.a.games.relayChoice('direct-once');
    await r.clock.advance(100);
    // B's link: the new connection is not relay-only (as if "Hide my IP address" were off for [name] = B)
    const toB = r.a.online.connects.filter((c) => c.to === 'B').at(-1)!;
    expect(toB).toMatchObject({ directOnce: true, relayOnly: false });
    expect(link(r.a, 1)).toMatchObject({ phase: 'playing', relayBusy: null });
    // C's link: untouched. No new connection, and the session still plays
    expect(r.a.online.connects.filter((c) => c.to === 'C')).toHaveLength(cBefore);
    expect(link(r.a, 2)).toMatchObject({ phase: 'playing' });
    // when C's link breaks later, its automatic attempt hides the address as before
    r.net.blocked.add('AC');
    last(r, 'A', 'C').drop();
    await settle();
    r.net.blocked.delete('AC');
    await r.clock.advance(20_000);
    const toC = r.a.online.connects.filter((c) => c.to === 'C').slice(cBefore);
    expect(toC.length).toBeGreaterThan(0);
    for (const c of toC) expect(c).toMatchObject({ relayOnly: true });
    expect(r.a.online.connects.some((c) => c.to === 'C' && c.relayOnly === false)).toBe(false);
  });

  // Oracle: ADR 0007, "Controls", row "Hide my IP address from other players". Contribution: `relayOnly` of a game of three is false as soon as one link had a session that was not relay-only.
  it('the view says relay-only while every session of every link was, and no longer after "Play directly this time" for one link', async () => {
    const r = await makeMeshRig();
    r.a.online.hiddenFrom.add('B');
    r.a.online.hiddenFrom.add('C');
    await startMeshGame(r);
    await r.clock.advance(25_000);
    expect(view(r.a)).toMatchObject({ relayOnly: true });
    expect(view(r.c)).toMatchObject({ relayOnly: false });
    r.net.blocked.add('AB');
    last(r, 'A', 'B').fail('relay-unavailable', 'D');
    await settle();
    r.net.blocked.delete('AB');
    r.a.games.relayChoice('direct-once');
    await r.clock.advance(100);
    expect(view(r.a)).toMatchObject({ relayOnly: false });
    // a later relay-only session of the other link does not take the address back from B
    last(r, 'A', 'C').drop();
    await settle();
    await r.clock.advance(20_000);
    expect(r.a.online.connects.filter((c) => c.to === 'C').at(-1)).toMatchObject({ relayOnly: true });
    expect(view(r.a)).toMatchObject({ relayOnly: false });
  });

  it('host: the choice stays with the link of B for every later session of the game (P5 spec: "for every later session of this game")', async () => {
    const r = await makeMeshRig();
    r.a.online.hiddenFrom.add('B');
    r.a.online.hiddenFrom.add('C');
    await startMeshGame(r);
    await r.clock.advance(25_000);
    r.net.blocked.add('AB');
    last(r, 'A', 'B').fail('relay-unavailable', 'D');
    await settle();
    r.net.blocked.delete('AB');
    r.a.games.relayChoice('direct-once');
    await r.clock.advance(100);
    expect(r.a.online.connects.filter((c) => c.to === 'B').at(-1)).toMatchObject({ directOnce: true, relayOnly: false });
    last(r, 'A', 'B').drop();
    await settle();
    await r.clock.advance(20_000);
    expect(r.a.online.connects.filter((c) => c.to === 'B').at(-1)).toMatchObject({ directOnce: true, relayOnly: false });
    expect(r.a.online.connects.some((c) => c.to === 'C' && c.relayOnly === false)).toBe(false);
  });

  it('host: both relays failed; the choice acts on the contact that the waiting view names (the link that waits longest) and leaves the other link busy', async () => {
    const r = await makeMeshRig();
    r.a.online.hiddenFrom.add('B');
    r.a.online.hiddenFrom.add('C');
    await startMeshGame(r);
    await r.clock.advance(25_000);
    r.net.blocked.add('AB');
    r.net.blocked.add('AC');
    last(r, 'A', 'B').fail('relay-unavailable', 'D');
    await settle();
    await r.clock.advance(1_000);
    last(r, 'A', 'C').fail('relay-unavailable', 'D');
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'waiting-for-opponent', relayBusy: 'D' });
    r.net.blocked.delete('AB');
    r.net.blocked.delete('AC');
    const cBefore = r.a.online.connects.filter((c) => c.to === 'C').length;
    r.a.games.relayChoice('direct-once'); // the text names B: B's link has waited since the earlier failure
    expect(link(r.a, 1).relayBusy).toBeNull(); // answered: B's text is gone at once, also while the attempt is still on its way
    await r.clock.advance(100);
    expect(r.a.online.connects.filter((c) => c.to === 'B').at(-1)).toMatchObject({ directOnce: true, relayOnly: false });
    expect(r.a.online.connects.filter((c) => c.to === 'C')).toHaveLength(cBefore);
    expect(link(r.a, 2)).toMatchObject({ phase: 'down', relayBusy: 'D' }); // C is still asked, with its own text
    r.a.games.relayChoice('direct-once');
    await r.clock.advance(100);
    expect(r.a.online.connects.filter((c) => c.to === 'C').at(-1)).toMatchObject({ directOnce: true, relayOnly: false });
  });

  it('guest C: hides from the host A only; the relay to B fails; the choice sends RETRY to B and `expectOffer` for B has directOnce, for A it does not', async () => {
    const r = await makeMeshRig();
    r.c.online.hiddenFrom.add('A');
    await startMeshGame(r);
    await r.clock.advance(25_000);
    const aBefore = r.c.online.expects.filter((e) => e.from === 'A').length;
    r.net.blocked.add('BC');
    last(r, 'B', 'C').fail('relay-unavailable', 'D');
    await settle();
    expect(link(r.c, 1)).toMatchObject({ phase: 'down', relayBusy: 'D' });
    r.net.blocked.delete('BC');
    const retriesBefore = signalsToOf(r.c, 'A', 'retry').length;
    r.c.games.relayChoice('direct-once');
    await r.clock.advance(100);
    expect(signalsToOf(r.c, 'B', 'retry').length).toBeGreaterThan(0);
    expect(signalsToOf(r.c, 'A', 'retry')).toHaveLength(retriesBefore); // the link to A did not fail: no RETRY, so no new session there
    const fromB = r.c.online.expects.filter((e) => e.from === 'B').at(-1)!;
    expect(fromB).toMatchObject({ directOnce: true, relayOnly: false });
    expect(r.c.online.expects.filter((e) => e.from === 'A')).toHaveLength(aBefore);
    // a later START from A is expected with the hiding
    r.net.blocked.add('AC');
    last(r, 'A', 'C').drop();
    await settle();
    r.net.blocked.delete('AC');
    await r.clock.advance(20_000);
    const fromA = r.c.online.expects.filter((e) => e.from === 'A').slice(aBefore);
    expect(fromA.length).toBeGreaterThan(0);
    for (const e of fromA) expect(e).toMatchObject({ relayOnly: true });
  });

  it('host, before the start: the relay to B fails while the game starts; the choice acts on the link to B only, not on the link to C that A hides from', async () => {
    const r = await makeMeshRig();
    r.a.online.hiddenFrom.add('C');
    r.net.onLink = (l) => {
      if (l.from === 'A' && l.to === 'B') queueMicrotask(() => queueMicrotask(() => l.fail('relay-unavailable', 'D')));
    };
    await startMeshGame(r);
    await r.clock.advance(1_000);
    expect(view(r.a)).toMatchObject({ phase: 'starting', relayBusy: 'D' });
    const cBefore = r.a.online.connects.filter((c) => c.to === 'C').length;
    r.net.onLink = null;
    r.a.games.relayChoice('direct-once');
    await r.clock.advance(3_000);
    expect(r.a.online.connects.filter((c) => c.to === 'B').at(-1)).toMatchObject({ directOnce: true, relayOnly: false });
    expect(r.a.online.connects.filter((c) => c.to === 'C')).toHaveLength(cBefore);
    expect(r.a.online.connects.some((c) => c.to === 'C' && c.relayOnly === false)).toBe(false);
  });
});
