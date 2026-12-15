/**
 * The pure rules of the invitation: the answer window, glare, the rate stamps and the bounds of the incoming table
 * (spec "Rules of the invitation", rules 2, 3, 5 and 9; "Bounds and timeouts").
 */
import { describe, expect, it } from 'vitest';
import { ANSWER_WINDOW_MS, HOST_ANSWER_WAIT_MS, RateStamps, answerCounts, keepsOwnChallenge } from './invitation';

describe('answerCounts: the host counts an ACCEPT or DECLINE only less than 130,000 ms after `sent` (R3; rule 5)', () => {
  it('the guest has 120,000 ms; the host waits 10,000 ms more: 129,999 ms counts, 130,000 ms does not', () => {
    expect(ANSWER_WINDOW_MS).toBe(120_000);
    expect(HOST_ANSWER_WAIT_MS).toBe(130_000);
    expect(answerCounts(1000, 1000 + 129_999)).toBe(true);
    expect(answerCounts(1000, 1000 + 130_000)).toBe(false);
  });
  it('an answer before the challenge left cannot count', () => {
    expect(answerCounts(1000, 999)).toBe(false);
  });
});

describe('keepsOwnChallenge (glare): the side with the smaller fingerprint keeps its own challenge', () => {
  const fp = (...b: number[]): Uint8Array => Uint8Array.from(b);
  it('smaller byte decides, compared byte by byte', () => {
    expect(keepsOwnChallenge(fp(1, 9), fp(2, 0))).toBe(true);
    expect(keepsOwnChallenge(fp(2, 0), fp(1, 9))).toBe(false);
    expect(keepsOwnChallenge(fp(1, 1), fp(1, 2))).toBe(true);
    expect(keepsOwnChallenge(fp(1, 2), fp(1, 1))).toBe(false);
  });
});

describe('RateStamps: at most one per contact and kind per interval', () => {
  it('10,000 ms: allowed at 10,000 and not at 9,999; kinds and contacts are separate', () => {
    const r = new RateStamps(10_000);
    expect(r.take('a', 'decline', 0)).toBe(true);
    expect(r.take('a', 'decline', 9_999)).toBe(false);
    expect(r.take('a', 'decline', 10_000)).toBe(true);
    expect(r.take('a', 'prompt', 10_001)).toBe(true);
    expect(r.take('b', 'decline', 10_001)).toBe(true);
  });
  it('a refused take does not move the stamp', () => {
    const r = new RateStamps(10_000);
    r.take('a', 'x', 0);
    r.take('a', 'x', 9_000);
    expect(r.take('a', 'x', 10_000)).toBe(true);
  });
  it('holds one stamp per contact and kind, so a peer cannot grow the table', () => {
    const r = new RateStamps(10_000);
    for (let i = 0; i < 1000; i++) r.take('a', 'x', i * 20_000);
    expect(r.size).toBe(1);
  });
});

// ---- the bounds of part F (retries) and of the help messages ----
import { ArrivalWindow, COPY_SEND_MS, FLOOD_GRACE_MS, FLOOD_MAX, FLOOD_WINDOW_MS, HELP_SEND_MS, ROOM_OPEN_MAX, ROOM_OPEN_WINDOW_MS, RoomBudget } from './invitation';

describe('the numbers of the spec, "Part D" and "Rate limits for retries"', () => {
  it('HELP once per 1,000 ms; more than 10 arrivals in 5,000 ms; one copy per 2,000 ms; 4 room.open per 60,000 ms; the grace of 5,000 ms (open question 17, delegated: proposal)', () => {
    expect([HELP_SEND_MS, FLOOD_MAX, FLOOD_WINDOW_MS, COPY_SEND_MS, ROOM_OPEN_MAX, ROOM_OPEN_WINDOW_MS, FLOOD_GRACE_MS]).toEqual([1_000, 10, 5_000, 2_000, 4, 60_000, 5_000]);
  });
});

describe('ArrivalWindow: more than `max` arrivals within `windowMs` (criteria 7 and 44)', () => {
  it('10 arrivals within 5,000 ms are fine, the 11th is over the bound', () => {
    const w = new ArrivalWindow(10, 5_000);
    for (let i = 0; i < 10; i++) expect(w.arrive(i * 100)).toBe(false);
    expect(w.arrive(1_000)).toBe(true);
  });
  it('the 11th arrival exactly 5,000 ms after the first is outside the window; 4,999 ms after is inside', () => {
    const a = new ArrivalWindow(10, 5_000);
    for (let i = 0; i < 10; i++) a.arrive(i === 0 ? 0 : 4_000 + i);
    expect(a.arrive(4_999)).toBe(true);
    const b = new ArrivalWindow(10, 5_000);
    for (let i = 0; i < 10; i++) b.arrive(i === 0 ? 0 : 4_000 + i);
    expect(b.arrive(5_000)).toBe(false);
  });
  it('slow arrivals never exceed: one per 1,000 ms for a long time', () => {
    const w = new ArrivalWindow(10, 5_000);
    for (let i = 0; i < 100; i++) expect(w.arrive(i * 1_000)).toBe(false);
  });
  it('forgets arrivals outside the window, so the table stays small', () => {
    const w = new ArrivalWindow(10, 5_000);
    for (let i = 0; i < 1000; i++) w.arrive(i * 6_000);
    expect(w.size).toBe(1);
  });
  it('a pause: arrivals that do not count are not recorded when `skip` is true', () => {
    const w = new ArrivalWindow(10, 5_000);
    for (let i = 0; i < 50; i++) expect(w.arrive(i, true)).toBe(false);
    expect(w.size).toBe(0);
  });
});

describe('RoomBudget: at most 4 room.open per 60,000 ms for a side (spec "Rate limits for retries")', () => {
  it('a free slot is now; after four spends the next slot is 60,000 ms after the oldest', () => {
    const b = new RoomBudget(4, 60_000);
    for (const t of [0, 15_000, 30_000, 45_000]) {
      expect(b.slotAt(t)).toBe(t);
      b.spend(t);
    }
    expect(b.slotAt(45_000)).toBe(60_000);
    expect(b.slotAt(59_999)).toBe(60_000);
    expect(b.slotAt(60_000)).toBe(60_000);
  });
  it('the fifth spend is at 60,000, not 59,999: a spend counts for 60,000 ms', () => {
    const b = new RoomBudget(4, 60_000);
    for (const t of [0, 1, 2, 3]) b.spend(t);
    expect(b.slotAt(59_999)).toBe(60_000);
    b.spend(60_000);
    expect(b.slotAt(60_000)).toBe(60_001);
  });
  it('three spends leave a slot free', () => {
    const b = new RoomBudget(4, 60_000);
    for (const t of [0, 1, 2]) b.spend(t);
    expect(b.slotAt(3)).toBe(3);
  });
  it('a refund gives back the slot of the spend with that time and no other: four spends, one refund, one slot free until the next spend', () => {
    // Oracle: spec "One attempt budget per side": a slot that was taken for a `room.open` that did not follow is free again; nothing else changes.
    const b = new RoomBudget(4, 60_000);
    for (const t of [0, 1, 2, 3]) b.spend(t);
    b.refund(2);
    expect(b.size).toBe(3);
    expect(b.slotAt(10)).toBe(10);
    b.spend(10);
    expect(b.slotAt(11)).toBe(60_000); // the oldest spend, 0, is the one that counts: 0, 1, 3 and 10 are in the window
    b.refund(99); // no spend with this time: nothing changes
    expect(b.size).toBe(4);
    b.refund(0); // the oldest spend: the slot is free again and the next slot is the one of the spend after it
    expect(b.size).toBe(3);
    expect(b.slotAt(11)).toBe(11);
  });
  it('holds at most `max` stamps', () => {
    const b = new RoomBudget(4, 60_000);
    for (let i = 0; i < 100; i++) b.spend(i * 100_000);
    expect(b.size).toBe(1);
  });
});
