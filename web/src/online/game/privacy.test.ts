/**
 * No secret and no address in any message, over generated games (spec "Privacy and logging"; criterion 32).
 * The games differ by a seed: which legal move is played, when the session drops, who resigns. Every byte that leaves a side is scanned.
 * Method (as P4 criterion 44): the values to look for are collected from the run itself (channel IDs, session IDs); the texts that must
 * never appear are the SDP and candidate markers and the loopback address of the fake.
 */
import { describe, expect, it } from 'vitest';
import { seeded } from '../../engines/testing/fake-engine';
import { hexOf } from './testing/fakes';
import { makeRig, startGame } from './testing/rig';
import type { Side } from './testing/rig';

const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64url');
const FORBIDDEN_TEXT = ['a=fingerprint', 'candidate:', '127.0.0.1'];

/** True when `needle` occurs in `hay` as bytes. */
function containsBytes(hay: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

async function oneGame(seed: number): Promise<{ texts: Map<string, string[]>; bytes: Map<string, Uint8Array[]>; channels: Uint8Array[]; sessions: Uint8Array[]; starts: Set<string> }> {
  const rand = seeded(seed);
  const r = await makeRig();
  await startGame(r, rand() < 0.5 ? 0 : 1);
  const sides: Side[] = [r.a, r.b];
  const steps = 8 + Math.floor(rand() * 16);
  for (let i = 0; i < steps; i++) {
    const roll = rand();
    const mover = r.a.controller.isHumanTurn() ? r.a : r.b.controller.isHumanTurn() ? r.b : null;
    if (r.a.controller.state.outcome) break;
    if (roll < 0.5 && mover && mover.games.view().game?.phase !== 'over') {
      const legal = mover.controller.state.legal;
      if (legal.length) await mover.games.playLocal(legal[Math.floor(rand() * legal.length)]!).catch(() => undefined);
      await r.clock.advance(20);
    } else if (roll < 0.65) {
      // a level change: HELP, the level of the next move, `pendingHelp` in the record (criterion 14: HELP, HELLO, SYNC, END, `help`, the new view fields)
      const who = rand() < 0.5 ? r.a : r.b;
      await who.games.setHelpLevel((['none', 'targets', 'ai'] as const)[Math.floor(rand() * 3)]!);
      await r.clock.advance(1_200);
    } else if (roll < 0.72) {
      (rand() < 0.5 ? r.a : r.b).games.rebuild();
      await r.clock.advance(3_000);
    } else if (roll < 0.9) {
      r.a.online.links.at(-1)?.drop();
      await r.clock.advance(3_000);
    } else {
      await r.clock.advance(1_000);
    }
  }
  if (!r.a.controller.state.outcome && r.a.games.view().game?.phase !== 'over') await (rand() < 0.5 ? r.a : r.b).games.resign().catch(() => undefined);
  await r.clock.advance(100);

  const texts = new Map<string, string[]>();
  const bytes = new Map<string, Uint8Array[]>();
  const add = <T>(m: Map<string, T[]>, k: string, v: T): void => void m.set(k, [...(m.get(k) ?? []), v]);
  const starts = new Set<string>();
  for (const s of sides) {
    for (const rec of s.online.sent) {
      const payload = Buffer.from(rec.payload, 'base64url');
      add(bytes, 'signal-payload', Uint8Array.from(payload));
      if (rec.type === 0x14) starts.add(hexOf(payload.subarray(17, 33)));
      add(texts, 'signal-text', `${rec.type}:${rec.payload}`);
    }
    for (const l of s.online.links) for (const e of [l.initiator, l.responder]) for (const m of e.sent) add(bytes, 'message', m);
    for (const v of s.views) add(texts, 'view', JSON.stringify(v));
    for (const rec of s.store.puts) add(texts, 'record', JSON.stringify(rec));
  }
  const channels = sides.flatMap((s) => s.ids.channelIds);
  const sessions = sides.flatMap((s) => s.ids.sessionIds);
  return { texts, bytes, channels, sessions, starts };
}

describe('no secret and no address in any message (criterion 32)', () => {
  it.each(Array.from({ length: 24 }, (_, i) => i + 1))('game %i: channel IDs and session IDs stay out of payloads, messages, views and records', async (seed) => {
    const g = await oneGame(seed);
    expect(g.channels.length).toBeGreaterThan(0);
    expect(g.sessions.length).toBeGreaterThan(0);
    const payloads = g.bytes.get('signal-payload') ?? [];
    const messages = g.bytes.get('message') ?? [];
    expect(payloads.length).toBeGreaterThan(0);
    for (const ch of g.channels) {
      for (const p of [...payloads, ...messages]) expect(containsBytes(p, ch)).toBe(false);
    }
    for (const sid of g.sessions) {
      // a session ID occurs in the START that announces it, and nowhere else
      for (const m of messages) expect(containsBytes(m, sid)).toBe(false);
      const holders = payloads.filter((p) => containsBytes(p, sid));
      for (const h of holders) {
        expect(h[0]).toBe(1); // a START: version, game ID, session ID
        expect(h.length).toBe(33);
      }
    }
    for (const [kind, list] of g.texts) {
      for (const text of list) {
        for (const id of [...g.channels, ...g.sessions]) {
          expect(text.includes(hexOf(id)), `${kind} holds an ID as hex`).toBe(false);
          if (kind !== 'signal-text') expect(text.includes(b64(id)), `${kind} holds an ID as base64url`).toBe(false);
        }
        for (const bad of FORBIDDEN_TEXT) expect(text.includes(bad)).toBe(false);
      }
    }
    for (const list of [...payloads, ...messages]) for (const bad of FORBIDDEN_TEXT) expect(Buffer.from(list).toString('latin1').includes(bad)).toBe(false);
  });

  it('the scan sees what it should: a planted channel ID in a payload is found', () => {
    const ch = Uint8Array.from({ length: 16 }, (_, i) => 200 + i);
    expect(containsBytes(Uint8Array.from([1, 2, ...ch, 9]), ch)).toBe(true);
    expect(containsBytes(Uint8Array.from([1, 2, ...ch.slice(0, 15), 9]), ch)).toBe(false);
  });

  it('the generated games include HELP, levels above none in MOVE and the record, a rebuilt session and the new view fields (criterion 14)', async () => {
    let helps = 0;
    let marked = 0;
    let rebuilt = 0;
    let views = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const g = await oneGame(seed);
      for (const m of g.bytes.get('message') ?? []) {
        if (m[1] === 0x08) helps++;
        if (m[1] === 0x03 && m[6]! > 0) marked++;
      }
      rebuilt += (g.starts.size > 1 ? 1 : 0);
      views += (g.texts.get('view') ?? []).filter((v) => v.includes('"seats"') && v.includes('"levels"') && v.includes('"rebuildAt"')).length;
    }
    expect(helps).toBeGreaterThan(0);
    expect(marked).toBeGreaterThan(0);
    expect(rebuilt).toBeGreaterThan(0);
    expect(views).toBeGreaterThan(0);
  });

  it('a game really has several signals, messages and views to scan, including a START', async () => {
    const g = await oneGame(3);
    expect((g.bytes.get('signal-payload') ?? []).length).toBeGreaterThan(3);
    expect((g.bytes.get('message') ?? []).length).toBeGreaterThan(3);
    expect((g.texts.get('view') ?? []).length).toBeGreaterThan(3);
    expect((g.texts.get('record') ?? []).length).toBeGreaterThan(0);
    expect(g.starts.size).toBeGreaterThan(0);
  });
});
