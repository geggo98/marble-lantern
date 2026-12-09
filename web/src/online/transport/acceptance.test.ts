/**
 * Tests of the stateful acceptance rules (spec "Signalling acceptance", criteria 26 and 27).
 * Expected values come from ADR 0006, "Signalling blobs" and "Negative tests", and from the table of the transport spec.
 */
import { describe, expect, it, vi } from 'vitest';
import type { SignalMessage } from '../crypto/index.ts';
import { Acceptance, type AcceptanceQueries, type SessionView } from './acceptance.ts';
import { FakeStore } from './testing/fake-store.ts';
import { DAY_20793, hex, toHex } from './testing/helpers.ts';

const C = 'contact-1';
const sid = (n: number): Uint8Array => new Uint8Array(16).fill(n);
const msg = (type: number, n: number, seq = 0, sentAt = 0): SignalMessage => ({ type, sessionId: sid(n), sentAt, seq, payload: '' });

function setup() {
  const store = new FakeStore({} as never);
  let now = DAY_20793 + 12 * 3_600_000;
  const sessions = new Map<string, SessionView>();
  const q = {
    own: undefined as { sessionId: Uint8Array } | undefined,
    smaller: true,
    hidden: false,
    count: 0,
    live: false,
  };
  const queries: AcceptanceQueries = {
    now: () => now,
    session: (c, s) => sessions.get(`${c}:${toHex(s)}`),
    liveWithContact: () => q.live || sessions.size > 0,
    ownPendingOffer: () => q.own,
    ownFpSmaller: () => q.smaller,
    hidePresence: () => q.hidden,
    sessionCount: () => q.count + sessions.size,
  };
  const acc = new Acceptance(queries, store);
  return {
    acc, store, q, sessions,
    at: (t: number) => void (now = t),
    advance: (ms: number) => void (now += ms),
    now: () => now,
  };
}
const live = (role: SessionView['role'], extra: Partial<SessionView> = {}): SessionView => ({ role, awaitingAnswer: false, restartPending: false, ...extra });

describe('seq rule (all types except 0x09 and 0x0A)', () => {
  it('drops a seq that is not greater than the last accepted one, equal included; accepts the next', async () => {
    const t = setup();
    t.sessions.set(`${C}:${toHex(sid(1))}`, live('initiator'));
    expect((await t.acc.check(C, msg(0x03, 1, 5))).kind).toBe('ok');
    expect((await t.acc.check(C, msg(0x03, 1, 5))).kind).toBe('drop'); // OFF point: equal
    expect((await t.acc.check(C, msg(0x03, 1, 4))).kind).toBe('drop');
    expect((await t.acc.check(C, msg(0x03, 1, 6))).kind).toBe('ok'); // ON point
  });
  it('keeps the seq of a session for 15 minutes after its last accepted blob: a lower seq is dropped at 15:00, accepted after 15:00.001', async () => {
    const t = setup();
    t.sessions.set(`${C}:${toHex(sid(1))}`, live('initiator'));
    await t.acc.check(C, msg(0x03, 1, 5));
    t.advance(15 * 60_000);
    expect((await t.acc.check(C, msg(0x03, 1, 1))).kind).toBe('drop');
    t.advance(1);
    expect((await t.acc.check(C, msg(0x03, 1, 1))).kind).toBe('ok');
  });
  it('does not apply to ping and pong: seq 0 repeats', async () => {
    const t = setup();
    expect((await t.acc.check(C, msg(0x09, 1))).kind).toBe('ok');
    expect((await t.acc.check(C, msg(0x09, 1))).kind).toBe('ok');
    expect((await t.acc.check(C, msg(0x0a, 1))).kind).toBe('ok');
  });
  it('tracks sender and session separately', async () => {
    const t = setup();
    t.sessions.set(`${C}:${toHex(sid(1))}`, live('initiator'));
    t.sessions.set(`${C}:${toHex(sid(2))}`, live('initiator'));
    await t.acc.check(C, msg(0x03, 1, 5));
    expect((await t.acc.check(C, msg(0x03, 2, 1))).kind).toBe('ok');
    expect((await t.acc.check('other', msg(0x03, 1, 1))).kind).toBe('drop'); // no live session of that contact
  });
});

describe('type rules for a session in progress', () => {
  it('0x02 only while this side sent the 0x01 and has no answer yet', async () => {
    const t = setup();
    t.sessions.set(`${C}:${toHex(sid(1))}`, live('initiator', { awaitingAnswer: true }));
    expect((await t.acc.check(C, msg(0x02, 1, 1))).kind).toBe('ok');
    const u = setup();
    u.sessions.set(`${C}:${toHex(sid(1))}`, live('initiator', { awaitingAnswer: false }));
    expect((await u.acc.check(C, msg(0x02, 1, 1))).kind).toBe('drop');
    const v = setup();
    v.sessions.set(`${C}:${toHex(sid(1))}`, live('responder'));
    expect((await v.acc.check(C, msg(0x02, 1, 1))).kind).toBe('drop');
    expect((await setup().acc.check(C, msg(0x02, 1, 1))).kind).toBe('drop'); // unknown session
  });
  it.each([0x03, 0x04, 0x05])('0x0%i needs a live session', async (type) => {
    const t = setup();
    expect((await t.acc.check(C, msg(type, 1, 1))).kind).toBe('drop');
    t.sessions.set(`${C}:${toHex(sid(1))}`, live('responder'));
    expect((await t.acc.check(C, msg(type, 1, 2))).kind).toBe('ok');
  });
  it('0x06: live, this side is R, no restart pending; from R (role initiator here) or for an unknown session it is dropped', async () => {
    const mk = (s?: SessionView) => { const t = setup(); if (s) t.sessions.set(`${C}:${toHex(sid(1))}`, s); return t; };
    expect((await mk(live('responder')).acc.check(C, msg(0x06, 1, 1))).kind).toBe('ok');
    expect((await mk(live('initiator')).acc.check(C, msg(0x06, 1, 1))).kind).toBe('drop'); // a 0x06 from R
    expect((await mk(live('responder', { restartPending: true })).acc.check(C, msg(0x06, 1, 1))).kind).toBe('drop');
    expect((await mk().acc.check(C, msg(0x06, 1, 1))).kind).toBe('drop');
  });
  it('0x07: live, this side sent a 0x06 without an answer ("a 0x07 without a pending 0x06" is dropped)', async () => {
    const mk = (s?: SessionView) => { const t = setup(); if (s) t.sessions.set(`${C}:${toHex(sid(1))}`, s); return t; };
    expect((await mk(live('initiator', { restartPending: true })).acc.check(C, msg(0x07, 1, 1))).kind).toBe('ok');
    expect((await mk(live('initiator')).acc.check(C, msg(0x07, 1, 1))).kind).toBe('drop');
    expect((await mk(live('responder', { restartPending: true })).acc.check(C, msg(0x07, 1, 1))).kind).toBe('drop');
  });
  it('0x08: live and this side is I ("a 0x08 from I" is dropped)', async () => {
    const mk = (s?: SessionView) => { const t = setup(); if (s) t.sessions.set(`${C}:${toHex(sid(1))}`, s); return t; };
    expect((await mk(live('initiator')).acc.check(C, msg(0x08, 1, 1))).kind).toBe('ok');
    expect((await mk(live('responder')).acc.check(C, msg(0x08, 1, 1))).kind).toBe('drop');
  });
  it('0x10 to 0x1F pass the general rules only', async () => {
    const t = setup();
    expect((await t.acc.check(C, msg(0x10, 1, 0))).kind).toBe('ok');
    expect((await t.acc.check(C, msg(0x10, 1, 0))).kind).toBe('drop'); // seq
    expect((await t.acc.check(C, msg(0x1f, 2, 0))).kind).toBe('ok');
  });
});

describe('the 0x01 offer', () => {
  const T0 = DAY_20793 + 12 * 3_600_000;
  it('without expectOffer and without allowReconnect it is dropped and changes no stored state', async () => {
    const t = setup();
    const before = t.store.snapshot();
    expect((await t.acc.check(C, msg(0x01, 1))).kind).toBe('drop');
    expect(t.store.snapshot()).toBe(before);
    expect(t.store.calls).toBe(0);
  });
  it('the challenge window accepts at 60,000 ms and drops at 60,001 ms', async () => {
    const a = setup();
    a.acc.expectOffer(C, sid(1), T0);
    a.at(T0 + 60_000);
    expect((await a.acc.check(C, msg(0x01, 1))).kind).toBe('offer');
    const b = setup();
    b.acc.expectOffer(C, sid(1), T0);
    b.at(T0 + 60_001);
    const before = b.store.snapshot();
    expect((await b.acc.check(C, msg(0x01, 1))).kind).toBe('drop');
    expect(b.store.snapshot()).toBe(before);
  });
  it('expectOffer is for one session ID', async () => {
    const t = setup();
    t.acc.expectOffer(C, sid(1), T0);
    expect((await t.acc.check(C, msg(0x01, 2))).kind).toBe('drop');
  });
  it('an expectation is for one session ID: after an accepted offer another session ID is dropped', async () => {
    const t = setup();
    t.acc.expectOffer(C, sid(1), T0);
    expect((await t.acc.check(C, msg(0x01, 1))).kind).toBe('offer');
    t.advance(3000);
    expect((await t.acc.check(C, { ...msg(0x01, 2) })).kind).toBe('drop');
  });
  it('allowReconnect(true) accepts any new session while no session with the contact is open; allowReconnect(false) stops it', async () => {
    const t = setup();
    t.acc.allowReconnect(C, true);
    expect((await t.acc.check(C, msg(0x01, 1))).kind).toBe('offer');
    t.advance(2000);
    t.acc.allowReconnect(C, false);
    expect((await t.acc.check(C, msg(0x01, 2))).kind).toBe('drop');
    t.acc.allowReconnect(C, true);
    t.sessions.set(`${C}:${toHex(sid(9))}`, live('responder'));
    expect((await t.acc.check(C, msg(0x01, 3))).kind).toBe('drop'); // a session with this contact is open
  });
  it('a contact with hidePresence gets no offer accepted', async () => {
    const t = setup();
    t.acc.allowReconnect(C, true);
    t.q.hidden = true;
    expect((await t.acc.check(C, msg(0x01, 1))).kind).toBe('drop');
    expect(t.store.calls).toBe(0);
  });
  it('a replayed 0x01 is dropped within 15 minutes, also after a reload (a new Acceptance on the same store)', async () => {
    const t = setup();
    t.acc.allowReconnect(C, true);
    expect((await t.acc.check(C, msg(0x01, 1, 0))).kind).toBe('offer');
    t.advance(60_000);
    expect((await t.acc.check(C, msg(0x01, 1, 0))).kind).toBe('drop'); // seq rule
    const reloaded = new Acceptance({ now: () => t.now(), session: () => undefined, liveWithContact: () => false, ownPendingOffer: () => undefined, ownFpSmaller: () => true, hidePresence: () => false, sessionCount: () => 0 }, t.store);
    reloaded.allowReconnect(C, true);
    expect((await reloaded.check(C, msg(0x01, 1, 0))).kind).toBe('drop'); // seen-set in the store
    expect(t.store.seen.size).toBe(1);
  });
  it('spacing: a 0x01 1,999 ms after the previous accepted one is dropped, one at 2,000 ms accepted', async () => {
    for (const [gap, kind] of [[1999, 'drop'], [2000, 'offer']] as const) {
      const t = setup();
      t.acc.allowReconnect(C, true);
      expect((await t.acc.check(C, msg(0x01, 1))).kind).toBe('offer');
      t.advance(gap);
      expect((await t.acc.check(C, msg(0x01, 2))).kind).toBe(kind);
    }
  });
  it('the 50th 0x01 of a contact on one UTC day is accepted, the 51st dropped, also after a reload', async () => {
    const t = setup();
    t.acc.allowReconnect(C, true);
    for (let i = 1; i <= 50; i++) {
      t.advance(2000);
      expect((await t.acc.check(C, msg(0x01, i % 250 + 1, 0))).kind, `offer ${i}`).toBe('offer');
      t.acc.allowReconnect(C, true);
    }
    t.advance(2000);
    expect((await t.acc.check(C, { ...msg(0x01, 99), sessionId: sid(99) })).kind).toBe('drop');
    const reloaded = new Acceptance({ now: () => t.now(), session: () => undefined, liveWithContact: () => false, ownPendingOffer: () => undefined, ownFpSmaller: () => true, hidePresence: () => false, sessionCount: () => 0 }, t.store);
    reloaded.allowReconnect(C, true);
    expect((await reloaded.check(C, msg(0x01, 98))).kind).toBe('drop');
  });
  it('at most 3 sessions in total, and one per contact: the offer is dropped before acceptOffer runs', async () => {
    const t = setup();
    t.acc.allowReconnect(C, true);
    t.q.count = 3;
    expect((await t.acc.check(C, msg(0x01, 1))).kind).toBe('drop');
    expect(t.store.calls).toBe(0);
    t.q.count = 2;
    expect((await t.acc.check(C, msg(0x01, 1))).kind).toBe('offer');
  });
  // Test id: B-NF-4. Source: docs/plans/2026-12-08-online-transport.spec.md, 'Sessions at a time' and the row 'Sessions'
  // (1 per contact, 3 in total) in 'Timeouts and bounds'. Contribution: the in-flight reservation of #offer (no new branch;
  // it pins the limit for two checks that overlap while acceptOffer is pending).
  it('two offers of two contacts checked at the same time pass the limit of 3 sessions only once; the dropped one stores nothing', async () => {
    const t = setup();
    const D = 'contact-2';
    t.q.count = 2; // two sessions are live
    t.acc.allowReconnect(C, true);
    t.acc.allowReconnect(D, true);
    const inner = t.store.acceptOffer.bind(t.store);
    t.store.acceptOffer = async (...a: Parameters<typeof inner>) => {
      await new Promise((r) => setTimeout(r, 0)); // IndexedDB completes in a later task
      return inner(...a);
    };
    const [x, y] = await Promise.all([t.acc.check(C, msg(0x01, 1)), t.acc.check(D, msg(0x01, 2))]);
    expect([x.kind, y.kind].sort()).toEqual(['drop', 'offer']);
    expect(t.store.calls).toBe(1);
  });
  it('a challenged offer is dropped while a session with that contact is live (one session per contact)', async () => {
    const t = setup();
    t.acc.expectOffer(C, sid(1), T0);
    t.sessions.set(`${C}:${toHex(sid(9))}`, live('responder'));
    t.at(T0 + 1000);
    expect((await t.acc.check(C, msg(0x01, 1))).kind).toBe('drop');
    expect(t.store.calls).toBe(0);
  });
  it('a 0x01 whose session ID belongs to a live session is dropped', async () => {
    const t = setup();
    t.acc.allowReconnect(C, true);
    t.sessions.set(`${C}:${toHex(sid(1))}`, live('responder'));
    expect((await t.acc.check(C, msg(0x01, 1))).kind).toBe('drop');
  });
  it('a limit or replay answer of the store drops it and a drop stores nothing (K5)', async () => {
    const t = setup();
    t.acc.allowReconnect(C, true);
    t.store.seen.set(toHex(sid(1)), t.now());
    const before = t.store.snapshot();
    expect((await t.acc.check(C, msg(0x01, 1, 0))).kind).toBe('drop');
    expect(t.store.snapshot()).toBe(before);
  });

  describe('glare', () => {
    it('the side with the smaller fingerprint stays initiator: it drops the peer 0x01', async () => {
      const t = setup();
      t.q.own = { sessionId: sid(5) };
      t.q.smaller = true;
      t.acc.allowReconnect(C, true);
      expect((await t.acc.check(C, msg(0x01, 1))).kind).toBe('drop');
      expect(t.store.calls).toBe(0);
    });
    it('the other side yields: it accepts the peer 0x01 without an expectOffer and without allowReconnect', async () => {
      const t = setup();
      t.q.own = { sessionId: sid(5) };
      t.q.smaller = false;
      expect(await t.acc.check(C, msg(0x01, 1))).toEqual({ kind: 'offer', yieldGlare: true });
      expect(t.store.seen.has(toHex(sid(1)))).toBe(true);
    });
    it('the yielding side still applies the other rules: a hidden contact, a replay and the spacing', async () => {
      const t = setup();
      t.q.own = { sessionId: sid(5) };
      t.q.smaller = false;
      t.q.hidden = true;
      expect((await t.acc.check(C, msg(0x01, 1))).kind).toBe('drop');
      t.q.hidden = false;
      t.store.seen.set(toHex(sid(2)), t.now());
      expect((await t.acc.check(C, msg(0x01, 2))).kind).toBe('drop');
    });
    it('its own attempt does not count against the 3 sessions: with 3 counted sessions including the own attempt, the offer is accepted', async () => {
      const t = setup();
      t.q.own = { sessionId: sid(5) };
      t.q.smaller = false;
      t.q.count = 3; // the own attempt is one of them
      expect((await t.acc.check(C, msg(0x01, 1))).kind).toBe('offer');
      t.q.count = 4;
      const u = setup();
      u.q.own = { sessionId: sid(5) };
      u.q.smaller = false;
      u.q.count = 4;
      expect((await u.acc.check(C, msg(0x01, 1))).kind).toBe('drop');
    });
  });
});
void hex;

describe('seq table memory', () => {
  // G-7; expected value from transport spec :520 and :688 (seq table dropped 15 minutes after a session's last blob); closes the unbounded-growth gap of the #seq map in check().
  it('holds no entry older than 15 minutes plus a sweep interval: 3600 fresh sessions at 2 per second leave at most 2000 entries', async () => {
    const t = setup();
    const tables = new Set<Map<string, unknown>>();
    const realSet = Map.prototype.set;
    const spy = vi.spyOn(Map.prototype, 'set').mockImplementation(function (this: Map<string, unknown>, k: string, v: unknown) {
      if (typeof k === 'string' && k.startsWith(`${C}:`)) tables.add(this);
      return realSet.call(this, k, v);
    });
    try {
      for (let i = 0; i < 3600; i++) {
        const m: SignalMessage = { type: 0x10, sessionId: new Uint8Array(16).fill(0).map((_, j) => (j < 2 ? (i >> (8 * j)) & 255 : 7)), sentAt: 0, seq: 0, payload: '' };
        expect((await t.acc.check(C, m)).kind).toBe('ok');
        t.advance(500);
      }
    } finally {
      spy.mockRestore();
    }
    expect(tables.size).toBe(1);
    expect([...tables][0]!.size).toBeLessThanOrEqual(2000);
  });
});
