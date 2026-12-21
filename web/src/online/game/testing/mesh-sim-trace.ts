/**
 * The generator of the traces that the mesh simulator of the Info part replays (web/src/about/data/mesh-sim.json; figure web/src/about/figures/MeshSimFigure.tsx).
 *
 * Each scenario runs three real instances of the online game (`createOnlineGames`: `runner.ts`, `mesh-game.ts`, `match.ts`, `mesh-start.ts`, `codec.ts`) on the rig of the
 * mesh tests (`mesh-fakes.ts`). The recorder takes the place of the wire between the two ends of every fake session: it keeps each record back and hands it over when the
 * scenario says so, one record or one wave of records per step, in send order per session and direction (ledger row A2 of docs/verification/online-mesh/LEDGER.md). After each
 * step it reads the state of every side from that side's view, game controller and store. So the figure cannot show a transition that the code does not make.
 *
 * Three values of a state are not in any view, because the game keeps them in private fields: the ACK queue of a link, the messages that wait at a side, and the compared
 * prefix of a co-player. The recorder follows them on the wire and checks them against the code where the code shows them: the real table `meshAckVerdict` decides every ACK
 * and must agree with the link phase of the view afterwards, and the smallest compared prefix must equal `commonPly` of the view after a desync.
 *
 * The faulty side of the scenario `desync` has no game instance: the scenario sends its messages by hand, as docs/verification/online-mesh/FindingF1.dfy describes them.
 *
 * Origin: the task of 2026-12-21 (an animated simulator of the mesh for the in-app documentation, driven by the real code).
 * Rationale: the offline build may hold no code of web/src/online/ (scripts/web/build.zsh, check 6), and the Info part is in that build, so the figure cannot import the game
 * code. A recorded trace can be shipped, and `mesh-sim-trace.test.ts` fails when the code no longer produces it.
 * Limits: a trace shows the runs that the scenarios script, not every run; the transport is the fake of the tests, not WebRTC. Do not import this file from production code.
 */
import { decodeMoves } from '../../../app/game-url';
import type { Peer, SimLink, SimOver, SimPacket, SimScenario, SimSide, SimState, SimStep, SimTraces, SimWaiting } from '../../../about/figures/mesh-sim-types';
import { SIGNAL_TYPE, encodeMessage, encodeSignal, parseMessage, parseSignal } from '../codec';
import { commonPrefix, meshAckVerdict } from '../match';
import type { History } from '../match';
import type { GameMessage, StoredLevel } from '../types';
import { settle } from './fakes';
import type { FakeSession } from './fakes';
import { ID, linkOf, makeMeshRig, scriptedResponder, startMeshGame } from './mesh-fakes';
import type { MeshLink, MeshRig, MeshSide } from './mesh-fakes';
import { CLOSED4 } from './rig';

const NAMES: readonly Peer[] = ['A', 'B', 'C'];
const SEAT: Record<Peer, 0 | 1 | 2> = { A: 0, B: 1, C: 2 };
const OWNERS = [0, 1, 2] as const;
const pairOf = (x: Peer, y: Peer): string => [x, y].sort().join('');

/** One end of a session, as the recorder follows it. */
interface Track {
  owner: Peer;
  peer: Peer;
  end: FakeSession;
  listeners: Set<(b: Uint8Array) => void>;
  /** The ACK queue of the owner on this session, its highest accepted n and its length right after the merge. */
  q: number[];
  hiAck: number;
  mergedLen: number;
  /** The peer's first SYNC of this session was handled. */
  syncSeen: boolean;
  /** What arrived and waits at the owner, with what is needed to handle it later. */
  waiting: (SimWaiting & { history?: History })[];
  /** What the owner sends on this session does not arrive for now. */
  stalled: boolean;
}

type Pending =
  | { kind: 'msg'; p: SimPacket; track: Track; body: Uint8Array; m: GameMessage }
  | { kind: 'close'; track: Track; reason: 'normal' | 'player-left' }
  | { kind: 'signal'; p: SimPacket; endKind: string; history: History; run: () => void };

export interface Select {
  from?: Peer;
  to?: Peer;
  kind?: SimPacket['kind'];
  copy?: boolean;
}

const matches = (p: SimPacket, s: Select): boolean =>
  (s.from === undefined || p.from === s.from) && (s.to === undefined || p.to === s.to) && (s.kind === undefined || p.kind === s.kind) && (s.copy === undefined || (p.copy === true) === s.copy);

const isOpen = (s: FakeSession): boolean => s.state_.kind === 'open' || s.state_.kind === 'interrupted';

export class Recorder {
  readonly tracks = new Map<FakeSession, Track>();
  readonly compared = new Map<string, number>();
  pending: Pending[] = [];
  faulty: Peer | null = null;
  steps: SimStep[] = [];
  start: SimState | null = null;
  #nextId = 1;
  /** The bytes of every record that was sent, for a copy of it. */
  readonly #bodies = new Map<number, { track: Track; body: Uint8Array }>();

  constructor(readonly r: MeshRig) {
    r.net.onLink = (l: MeshLink) => {
      this.#wrapEnd(l.initiator, l.from as Peer, l.to as Peer);
      this.#wrapEnd(l.responder, l.to as Peer, l.from as Peer);
    };
    for (const name of NAMES) this.#wrapSignals(name);
  }

  side(name: Peer): MeshSide {
    return this.r[name.toLowerCase() as 'a' | 'b' | 'c'];
  }

  /** The recorder is the wire of this end: it takes what the end sends, and it holds the listeners that receive what the other end sent. */
  #wrapEnd(end: FakeSession, owner: Peer, peer: Peer): void {
    const t: Track = { owner, peer, end, listeners: new Set(), q: [], hiAck: 0, mergedLen: 0, syncSeen: false, waiting: [], stalled: false };
    this.tracks.set(end, t);
    end.onMessage = (l) => {
      t.listeners.add(l);
      return () => t.listeners.delete(l);
    };
    end.send = async (body: Uint8Array): Promise<void> => {
      if (!isOpen(end)) throw new Error('session not open');
      end.sent.push(Uint8Array.from(body));
      this.#enqueue(t, Uint8Array.from(body), false);
    };
    end.close = async (reason: 'normal' | 'player-left'): Promise<void> => {
      end.closeCalls.push(reason);
      if (!end.isLive) return;
      end.set({ kind: 'closed', reason });
      // the close reaches the other end after the records that were sent before it
      this.pending.push({ kind: 'close', track: t, reason });
      this.#flushCloses();
    };
  }

  #enqueue(t: Track, body: Uint8Array, copy: boolean): SimPacket {
    const m = parseMessage(body, 375, 0);
    if (m === null) throw new Error('a record that the codec refuses');
    const p: SimPacket = { id: this.#nextId++, from: t.owner, to: t.peer, kind: m.type, via: 'session' };
    if (m.type === 'move') p.n = m.ply;
    else if (m.type === 'ack') p.n = m.n;
    else if (m.type === 'sync') p.n = m.moves.length;
    else if (m.type === 'help') p.n = m.help;
    if (copy) p.copy = true;
    // the game puts the ply of a MOVE into the ACK queue of the link when it hands the MOVE to the session (`#sendOwnMove`)
    if (m.type === 'move' && !copy && t.owner !== this.faulty) t.q.push(m.ply);
    this.#bodies.set(p.id, { track: t, body });
    this.pending.push({ kind: 'msg', p, track: t, body, m });
    return p;
  }

  /** END travels as an app signal through the signalling service; every other signal (CHALLENGE, ACCEPT, START, RETRY, CANCEL) passes at once and is not drawn. */
  #wrapSignals(name: Peer): void {
    const online = this.side(name).online;
    const original = online.sendAppSignal.bind(online);
    online.sendAppSignal = async (contactId, type, sessionId, payload) => {
      if (type !== SIGNAL_TYPE.end) return original(contactId, type, sessionId, payload);
      const to = online.nameOf(contactId) as Peer;
      const parsed = parseSignal(type, payload);
      if (parsed.kind !== 'ok' || parsed.signal.type !== 'end') throw new Error('an END that the codec refuses');
      const e = parsed.signal;
      this.#enqueueEnd(name, to, e.kind, { moves: e.moves, levels: e.levels }, () => this.r.net.node(to).deliver(name, { type, sessionId: Uint8Array.from(sessionId), sentAt: this.r.clock.now(), payload }));
      return 'sent';
    };
  }

  #enqueueEnd(from: Peer, to: Peer, endKind: string, history: History, run: () => void): void {
    this.pending.push({ kind: 'signal', p: { id: this.#nextId++, from, to, kind: 'end', via: 'service', n: history.moves.length }, endKind, history, run });
  }

  /** An END of the faulty side, sent by hand. */
  faultyEnd(to: Peer, endKind: 'desync', history: History): void {
    const from = this.faulty!;
    const payload = { type: 'end' as const, gameId: this.gameId!, kind: endKind, by: SEAT[from], moves: [...history.moves], levels: [...history.levels] };
    // the same path as `injectSignal` of the mesh fakes
    const { type, payload: text } = encodeSignal(payload);
    this.#enqueueEnd(from, to, endKind, history, () => this.side(to).online.deliver(from, { type, sessionId: new Uint8Array(16), sentAt: this.r.clock.now(), payload: text }));
  }
  gameId: Uint8Array | null = null;

  /** A close takes effect at the other end once no earlier record of its end is on the way. */
  #flushCloses(): void {
    for (;;) {
      const i = this.pending.findIndex((x, k) => x.kind === 'close' && !this.pending.slice(0, k).some((y) => y.kind === 'msg' && y.track === x.track));
      if (i < 0) return;
      const c = this.pending.splice(i, 1)[0] as Extract<Pending, { kind: 'close' }>;
      const to = c.track.end.peer;
      if (to.isLive) to.set({ kind: 'closed', reason: c.reason });
    }
  }

  /** The records whose session has ended at the receiving end never arrive. */
  #sweepLost(): number[] {
    const lost: number[] = [];
    this.pending = this.pending.filter((x) => {
      if (x.kind !== 'msg' || isOpen(x.track.end.peer)) return true;
      lost.push(x.p.id);
      return false;
    });
    this.#flushCloses();
    return lost;
  }

  /** The current session end of `owner` towards `peer`, or none while the link has no session. */
  track(owner: Peer, peer: Peer): Track | null {
    const all = [...this.tracks.values()].filter((t) => t.owner === owner && t.peer === peer);
    const t = all.at(-1);
    return t && t.end.isLive ? t : null;
  }

  stall(from: Peer, to: Peer, on = true): void {
    const t = this.track(from, to);
    if (!t) throw new Error(`no session ${from} to ${to}`);
    t.stalled = on;
  }

  #view(name: Peer) {
    return this.side(name).games.view().game;
  }

  #history(name: Peer): History {
    const v = this.#view(name);
    return { moves: [...this.side(name).controller.state.history], levels: [...(v?.levels ?? [])] as StoredLevel[] };
  }

  #linkPhase(name: Peer, peer: Peer): SimLink['phase'] {
    return this.#view(name)?.links?.find((l) => l.seat === SEAT[peer])?.phase ?? 'down';
  }

  #phase(name: Peer): SimSide['phase'] {
    if (name === this.faulty) return 'faulty';
    const v = this.#view(name);
    if (!v) throw new Error(`side ${name} has no game`);
    if (v.phase === 'waiting-for-opponent') return 'waiting';
    if (v.phase === 'challenging') return 'starting';
    return v.phase;
  }

  snapshot(): SimState {
    const sides = {} as Record<Peer, SimSide>;
    for (const name of NAMES) {
      if (name === this.faulty) {
        sides[name] = { phase: 'faulty', moves: 0, stored: 0, turn: false, help: 0, over: null, links: {} };
        continue;
      }
      const s = this.side(name);
      const v = this.#view(name)!;
      const phase = this.#phase(name);
      const moves = s.controller.state.history.length;
      const record = [...s.store.games.values()][0];
      const links: Partial<Record<Peer, SimLink>> = {};
      for (const l of v.links ?? []) {
        const peer = NAMES[l.seat]!;
        const t = l.phase === 'down' ? null : this.track(name, peer);
        links[peer] = {
          phase: l.phase, paused: l.syncPaused, unconfirmed: l.unconfirmed, queue: t ? [...t.q] : [],
          waiting: t ? t.waiting.map((w) => (w.n === undefined ? { kind: w.kind } : { kind: w.kind, n: w.n })) : [],
          compared: this.compared.get(`${name}>${peer}`) ?? 0,
        };
      }
      const over: SimOver | null = v.phase === 'over' ? { reason: v.reason as SimOver['reason'], commonPly: v.commonPly, undoPly: v.undoPly } : null;
      const help = v.seats.find((x) => x.who === 'local')?.help ?? 'none';
      sides[name] = {
        phase, moves, stored: record ? decodeMoves(record.moves).length : 0,
        turn: (phase === 'playing' || phase === 'waiting') && s.controller.isHumanTurn(),
        help: (['none', 'targets', 'ai'] as const).indexOf(help) as 0 | 1 | 2, over, links,
      };
    }
    const flight = this.pending.flatMap((x): SimPacket[] => (x.kind === 'close' ? [] : [x.kind === 'msg' && x.track.stalled ? { ...x.p, stuck: true } : x.p]));
    return { sides, flight };
  }

  // ---- what a delivery does to the values that the recorder follows ----

  #bump(name: Peer, peer: Peer, local: History, theirs: History): void {
    const key = `${name}>${peer}`;
    this.compared.set(key, Math.max(this.compared.get(key) ?? 0, commonPrefix(local, theirs)));
  }

  /** The first SYNC of a session was merged: the ACK that answers it names the length right after the merge. */
  #merged(t: Track, local: History, theirs: History, ackN: number): void {
    t.syncSeen = true;
    t.mergedLen = ackN;
    this.#bump(t.owner, t.peer, local, theirs);
  }

  /** The real table decides the ACK; the queue follows its verdict, and the view must agree afterwards. */
  #ack(t: Track, n: number, linkPhase: SimLink['phase']): string {
    const v = meshAckVerdict({ phase: linkPhase === 'syncing' ? 'after-sync' : 'playing', n, mergedLen: t.mergedLen, hiAck: t.hiAck, queue: t.q, owner: OWNERS, me: SEAT[t.owner], peer: SEAT[t.peer] });
    if (v.kind === 'settled') {
      t.hiAck = n;
      t.q = [];
    } else if (v.kind === 'confirmed') {
      t.q.shift();
      t.hiAck = Math.max(t.hiAck, n);
    }
    return v.kind;
  }

  /** Hands one pending record or signal over, lets the receiver handle it, and names what the receiver did (the caption key and its values). */
  async #deliverOne(x: Exclude<Pending, { kind: 'close' }>): Promise<{ cap: string; args: Record<string, string | number> }> {
    const i = this.pending.indexOf(x);
    if (i < 0) throw new Error('the packet is not on the way');
    if (x.kind === 'msg' && this.pending.slice(0, i).some((y) => y.kind === 'msg' && y.track === x.track)) throw new Error(`packet ${x.p.id} (${x.p.kind}) would overtake an earlier record of its session`);
    this.pending.splice(i, 1);
    const { from, to } = x.p;
    const args: Record<string, string | number> = { from, to };
    if (x.p.n !== undefined) args.n = x.p.n;
    const mark = this.#nextId;
    const scripted = to === this.faulty;
    const before = scripted ? null : { phase: this.#phase(to), history: this.#history(to), link: this.#linkPhase(to, from) };
    if (x.kind === 'signal') x.run();
    else {
      const end = x.track.end.peer;
      if (isOpen(end)) for (const l of [...this.tracks.get(end)!.listeners]) l(Uint8Array.from(x.body));
    }
    await settle();
    this.#flushCloses();
    if (before === null) return { cap: 'faulty.reads', args };
    const sent = this.pending.flatMap((y) => (y.kind !== 'close' && y.p.id >= mark && y.p.from === to ? [y.p] : []));
    const reply = (kind: SimPacket['kind']): SimPacket | undefined => sent.find((p) => p.kind === kind && p.to === from);
    const after = { phase: this.#phase(to), history: this.#history(to), link: this.#linkPhase(to, from) };
    const grew = after.history.moves.length - before.history.moves.length;
    const ended = before.phase !== 'over' && after.phase === 'over';

    if (x.kind === 'signal') {
      this.#bump(to, from, before.history, x.history);
      if (before.phase === 'over') return { cap: 'end.after', args };
      return { cap: `end.${x.endKind}`, args };
    }
    const t = this.tracks.get(x.track.end.peer)!; // the receiver's end of this session
    const m = x.m;
    switch (m.type) {
      case 'hello':
        return { cap: sent.some((p) => p.kind === 'linked') ? 'hello.linked' : 'hello', args };
      case 'help':
        return { cap: 'help', args };
      case 'linked': {
        if (before.phase !== 'starting' || after.phase === 'starting') return { cap: before.phase === 'starting' ? 'linked.wait' : 'linked.later', args };
        // the start releases what waited (rule 9), link by link, in the order of arrival
        let released = 0;
        let local = before.history;
        for (const tr of this.tracks.values()) {
          if (tr.owner !== to || !tr.end.isLive) continue;
          for (const w of tr.waiting.splice(0)) {
            released++;
            if (w.kind === 'sync') {
              const ack = sent.find((p) => p.kind === 'ack' && p.to === tr.peer);
              if (!ack) throw new Error('the held SYNC got no ACK at the start');
              this.#merged(tr, local, w.history!, ack.n!);
              local = after.history;
            } else if (w.kind === 'ack') this.#ack(tr, w.n!, 'syncing');
          }
        }
        return { cap: released > 0 ? 'linked.release' : 'linked.start', args };
      }
      case 'sync': {
        const theirs: History = { moves: m.moves, levels: m.levels };
        if (ended) return { cap: 'sync.conflict', args };
        if (t.syncSeen) {
          this.#bump(to, from, before.history, theirs);
          return { cap: 'sync.copy', args };
        }
        const ack = reply('ack');
        if (!ack) {
          if (before.phase !== 'starting') throw new Error('a first SYNC without an ACK outside the start');
          t.waiting.push({ kind: 'sync', n: m.moves.length, history: theirs });
          return { cap: 'sync.hold', args };
        }
        this.#merged(t, before.history, theirs, ack.n!);
        args.k = grew;
        args.ack = ack.n!;
        if (grew > 0) return { cap: sent.some((p) => p.kind === 'ack' && p.to !== from) ? 'sync.merge.release' : 'sync.merge', args };
        if (theirs.moves.length >= before.history.moves.length) return { cap: 'sync.equal', args };
        // this side's SYNC carried more moves than the peer's: the view reports the pause of the peer end (`#waitForPeerStart`)
        if (!this.#view(to)?.links?.find((l) => l.seat === SEAT[from])?.syncPaused) throw new Error(`${to} merged a shorter SYNC of ${from}, but its view does not report the pause`);
        return { cap: 'sync.behind', args };
      }
      case 'move': {
        args.ply = m.ply;
        if (ended) return { cap: 'move.reject', args };
        if (before.phase === 'starting') {
          t.waiting.push({ kind: 'move', n: m.ply });
          return { cap: 'move.wait', args };
        }
        const ack = reply('ack');
        if (grew > 0) {
          args.ack = ack?.n ?? -1;
          return { cap: 'move.apply', args };
        }
        if (ack) {
          args.ack = ack.n!;
          return { cap: 'move.copy', args };
        }
        if (x.p.copy) return { cap: 'move.heldcopy', args };
        t.waiting.push({ kind: 'move', n: m.ply });
        return { cap: 'move.hold', args };
      }
      case 'ack': {
        if (t.waiting.some((w) => w.kind === 'sync')) {
          t.waiting.push({ kind: 'ack', n: m.n });
          return { cap: 'ack.wait', args };
        }
        const verdict = this.#ack(t, m.n, before.link);
        const expected = verdict === 'settled' ? 'playing' : verdict === 'close' ? 'down' : before.link;
        if (after.link !== expected) throw new Error(`the table says ${verdict} for ACK ${m.n} at ${to}, but the link of the view is ${after.link}`);
        return { cap: `ack.${verdict}`, args };
      }
      case 'resign':
        return { cap: 'resign', args };
      case 'leave':
        return { cap: 'leave', args };
      case 'reject':
        return { cap: 'reject', args };
    }
  }

  /** A held MOVE leaves the list once its ply is on the board (it was applied, or compared like a copy). */
  #tidy(): void {
    for (const t of this.tracks.values()) {
      if (t.owner === this.faulty) continue;
      const phase = this.#phase(t.owner);
      const moves = this.side(t.owner).controller.state.history.length;
      if (phase !== 'starting') t.waiting = t.waiting.filter((w) => !(w.kind === 'move' && moves > w.n!));
    }
  }

  #push(step: Omit<SimStep, 'state' | 'lost'> & { lost?: number[] }): void {
    this.#tidy();
    const prior = new Set((this.steps.at(-1)?.state ?? this.start)?.flight.map((p) => p.id));
    const lost = [...(step.lost ?? []), ...this.#sweepLost()].filter((id) => prior.has(id)); // a record that was sent and lost within one step never showed
    for (const id of step.deliver) if (!prior.has(id)) throw new Error(`step ${step.cap} delivers packet ${id}, which the state before it does not show`);
    this.steps.push({ ...step, lost, state: this.snapshot() });
  }

  #find(sel: Select): Exclude<Pending, { kind: 'close' }> {
    const x = this.pending.find((y) => y.kind !== 'close' && matches(y.p, sel));
    if (!x || x.kind === 'close') throw new Error(`nothing on the way matches ${JSON.stringify(sel)}`);
    return x;
  }

  // ---- the steps of a scenario ----

  /** The recording starts here: what happened before is the setup. */
  begin(): void {
    this.#tidy();
    this.#sweepLost();
    this.steps = [];
    this.start = this.snapshot();
  }

  /** Setup: everything that can arrive arrives, in send order, without a step. */
  async drain(): Promise<void> {
    for (let guard = 0; guard < 500; guard++) {
      this.#sweepLost();
      const x = this.pending.find((y) => y.kind === 'signal' || (y.kind === 'msg' && !y.track.stalled && !this.pending.slice(0, this.pending.indexOf(y)).some((z) => z.kind === 'msg' && z.track === y.track)));
      if (!x || x.kind === 'close') return;
      await this.#deliverOne(x);
    }
    throw new Error('the setup does not come to rest');
  }

  /** Setup: one message arrives, without a step. */
  async pass(sel: Select): Promise<void> {
    await this.#deliverOne(this.#find(sel));
  }

  /** One step: one message arrives. `expect` is the caption that the scenario expects; another one stops the generator. */
  async deliver(sel: Select, expect?: string): Promise<void> {
    const x = this.#find(sel);
    const { cap, args } = await this.#deliverOne(x);
    if (expect !== undefined && cap !== expect) throw new Error(`${x.p.kind} ${x.p.from} to ${x.p.to}: expected ${expect}, the code did ${cap}`);
    this.#push({ cap, args, deliver: [x.p.id] });
  }

  /** One step: every message on the way that matches arrives, in send order. */
  async wave(cap: string, args: Record<string, string | number>, sel: Select, then?: () => void): Promise<void> {
    const ids = this.pending.flatMap((y) => (y.kind !== 'close' && matches(y.p, sel) && !(y.kind === 'msg' && y.track.stalled) ? [y.p.id] : []));
    if (ids.length === 0) throw new Error(`no message on the way matches ${JSON.stringify(sel)}`);
    const delivered: number[] = [];
    for (const id of ids) {
      const x = this.pending.find((y) => y.kind !== 'close' && y.p.id === id);
      if (!x || x.kind === 'close') continue; // its session ended meanwhile
      await this.#deliverOne(x);
      delivered.push(id);
    }
    if (then) {
      then();
      await settle();
    }
    this.#push({ cap, args, deliver: delivered });
  }

  /** One step: a side or the environment does something. */
  async act(cap: string, args: Record<string, string | number>, run: () => Promise<unknown> | unknown, more: { actor?: Peer; link?: SimStep['link'] } = {}): Promise<void> {
    await run();
    await settle();
    this.#flushCloses();
    this.#push({ cap, args, deliver: [], ...more });
  }

  /** A copy of a record that was sent before goes onto the same session again (the model's `SResendMove`, `SResendAck`). */
  copy(id: number): void {
    const b = this.#bodies.get(id);
    if (!b) throw new Error(`no record ${id}`);
    if (!isOpen(b.track.end)) throw new Error('the session of the record has ended');
    this.#enqueue(b.track, Uint8Array.from(b.body), true);
  }

  /** The faulty side sends a message by hand on its current session with `to`. */
  faultySend(to: Peer, m: GameMessage): void {
    const t = this.track(this.faulty!, to);
    if (!t) throw new Error(`no session of the faulty side with ${to}`);
    void t.end.send(encodeMessage(m));
  }

  lastId(sel: Select): number {
    const all = [...this.#bodies.keys()].reverse();
    for (const id of all) {
      const b = this.#bodies.get(id)!;
      const m = parseMessage(b.body, 375, 0)!;
      if ((sel.from === undefined || b.track.owner === sel.from) && (sel.to === undefined || b.track.peer === sel.to) && (sel.kind === undefined || m.type === sel.kind)) return id;
    }
    throw new Error(`no record matches ${JSON.stringify(sel)}`);
  }

  scenario(id: string): SimScenario {
    if (!this.start) throw new Error('begin() was not called');
    if (this.steps.length === 0) throw new Error(`scenario ${id} has no step`);
    return { id, start: this.start, steps: this.steps };
  }
}

// ---- the scenarios ----

const play = async (rec: Recorder, who: Peer): Promise<number> => {
  const s = rec.side(who);
  const m = s.controller.state.legal[0]!;
  await s.games.playLocal(m);
  return m;
};
const phases = (rec: Recorder): string[] => NAMES.map((n) => rec.snapshot().sides[n].phase);
const must = (ok: boolean, what: string): void => {
  if (!ok) throw new Error(`scenario check failed: ${what}`);
};
const lengths = (rec: Recorder): number[] => NAMES.map((n) => rec.snapshot().sides[n].moves);

/** A game of A (host, seat 0), B (seat 1) and C (seat 2) in which every link plays and nothing is on the way. */
async function playing(): Promise<Recorder> {
  const r = await makeMeshRig();
  const rec = new Recorder(r);
  rec.gameId = (await startMeshGame(r)).gameId;
  await rec.drain();
  must(phases(rec).every((p) => p === 'playing'), `the game plays on every side after the setup: ${phases(rec).join(' ')}`);
  return rec;
}

/** One whole move: the side plays, both co-players apply it, both ACKs come back. Three steps. */
async function round(rec: Recorder, who: Peer, ply: number): Promise<void> {
  await rec.act('play', { who, ply }, () => play(rec, who), { actor: who });
  await rec.wave('move.wave', { who, ply }, { from: who, kind: 'move' });
  await rec.wave('ack.wave', { who, ply }, { to: who, kind: 'ack' });
}

async function happy(): Promise<SimScenario> {
  const rec = await playing();
  rec.begin();
  await rec.act('play', { who: 'A', ply: 0 }, () => play(rec, 'A'), { actor: 'A' });
  await rec.deliver({ from: 'A', to: 'B', kind: 'move' }, 'move.apply');
  await rec.deliver({ from: 'A', to: 'C', kind: 'move' }, 'move.apply');
  await rec.deliver({ from: 'B', to: 'A', kind: 'ack' }, 'ack.confirmed');
  await rec.deliver({ from: 'C', to: 'A', kind: 'ack' }, 'ack.confirmed');
  await rec.act('help.on', { who: 'B' }, () => rec.side('B').games.setHelpLevel('targets'), { actor: 'B' });
  await rec.wave('help.wave', { who: 'B' }, { from: 'B', kind: 'help' });
  await round(rec, 'B', 1);
  await round(rec, 'C', 2);
  must(lengths(rec).join() === '3,3,3', 'three moves on every board');
  await rec.act('resign.act', { who: 'A' }, () => rec.side('A').games.resign(), { actor: 'A' });
  await rec.wave('resign.wave', { who: 'A' }, { from: 'A', kind: 'resign' });
  await rec.wave('end.wave', { who: 'A' }, { kind: 'end' });
  return rec.scenario('happy');
}

async function lost(): Promise<SimScenario> {
  const rec = await playing();
  rec.stall('A', 'C');
  rec.begin();
  await rec.act('play.stuck', { who: 'A', ply: 0, peer: 'C' }, () => play(rec, 'A'), { actor: 'A' });
  await rec.deliver({ from: 'A', to: 'B', kind: 'move' }, 'move.apply');
  await rec.deliver({ from: 'B', to: 'A', kind: 'ack' }, 'ack.confirmed');
  await rec.act('time.unconfirmed', { who: 'A', peer: 'C' }, () => rec.r.clock.advance(10_000));
  must(rec.snapshot().sides.A.links.C!.unconfirmed, 'A reports the MOVE to C as unconfirmed after 10,000 ms');
  await rec.act('rebuild', { who: 'A', peer: 'C' }, () => rebuild(rec, 'A', 'C'), { actor: 'A', link: { pair: 'AC', change: 'renew' } });
  await rec.wave('hello.wave', { pair: 'A–C' }, { kind: 'hello' });
  await rec.deliver({ from: 'A', to: 'C', kind: 'sync' }, 'sync.merge');
  await rec.deliver({ from: 'C', to: 'A', kind: 'sync' }, 'sync.behind');
  await rec.wave('linked.again', { pair: 'A–C' }, { kind: 'linked' });
  await rec.deliver({ from: 'C', to: 'A', kind: 'ack' }, 'ack.settled');
  await rec.deliver({ from: 'A', to: 'C', kind: 'ack' }, 'ack.settled');
  must(lengths(rec).join() === '1,1,1', 'the lost move is on every board once');
  await round(rec, 'B', 1);
  return rec.scenario('lost');
}

async function duplicate(): Promise<SimScenario> {
  const rec = await playing();
  rec.begin();
  await rec.act('play', { who: 'A', ply: 0 }, () => play(rec, 'A'), { actor: 'A' });
  const move = rec.lastId({ from: 'A', to: 'B', kind: 'move' });
  await rec.deliver({ from: 'A', to: 'B', kind: 'move' }, 'move.apply');
  await rec.act('copy.move', { from: 'A', to: 'B', ply: 0 }, () => rec.copy(move));
  await rec.deliver({ from: 'B', to: 'A', kind: 'ack' }, 'ack.confirmed');
  await rec.deliver({ from: 'A', to: 'B', kind: 'move', copy: true }, 'move.copy');
  await rec.deliver({ from: 'B', to: 'A', kind: 'ack' }, 'ack.copy');
  await rec.deliver({ from: 'A', to: 'C', kind: 'move' }, 'move.apply');
  const ack = rec.lastId({ from: 'C', to: 'A', kind: 'ack' });
  await rec.deliver({ from: 'C', to: 'A', kind: 'ack' }, 'ack.confirmed');
  await rec.act('copy.ack', { from: 'C', to: 'A', n: 1 }, () => rec.copy(ack));
  await rec.deliver({ from: 'C', to: 'A', kind: 'ack', copy: true }, 'ack.copy');
  must(lengths(rec).join() === '1,1,1', 'the move is on every board once, after two copies');
  await round(rec, 'B', 1);
  return rec.scenario('duplicate');
}

/** Advances the fake clock in steps of one second until the pair has a new session. */
async function untilSession(rec: Recorder, x: Peer, y: Peer, limit = 90): Promise<void> {
  for (let s = 0; s < limit; s++) {
    if (rec.track(x, y)) return;
    await rec.r.clock.advance(1_000);
  }
  if (!rec.track(x, y)) throw new Error(`no new session ${x}–${y} within ${limit} s`);
}

/** "Rebuild connection" of one link: the session closes and the next one of the pair opens. */
async function rebuild(rec: Recorder, who: Peer, peer: Peer): Promise<void> {
  const old = rec.track(who, peer);
  rec.side(who).games.rebuild(ID[peer]);
  await settle();
  for (let s = 0; s < 30 && (rec.track(who, peer) === null || rec.track(who, peer) === old); s++) await rec.r.clock.advance(1_000);
  must(rec.track(who, peer) !== null && rec.track(who, peer) !== old, `a new session ${who}–${peer} after the rebuild`);
}

async function outage(): Promise<SimScenario> {
  const rec = await playing();
  rec.begin();
  await rec.act('drop', { pair: 'A–C' }, () => {
    rec.r.net.blocked.add('AC');
    linkOf(rec.r, 'A', 'C').drop();
  }, { link: { pair: 'AC', change: 'down' } });
  await rec.act('play.gap', { who: 'A', ply: 0, peer: 'C' }, () => play(rec, 'A'), { actor: 'A' });
  await rec.deliver({ from: 'A', to: 'B', kind: 'move' }, 'move.apply');
  await rec.deliver({ from: 'B', to: 'A', kind: 'ack' }, 'ack.confirmed');
  await rec.act('play', { who: 'B', ply: 1 }, () => play(rec, 'B'), { actor: 'B' });
  await rec.deliver({ from: 'B', to: 'A', kind: 'move' }, 'move.apply');
  await rec.deliver({ from: 'A', to: 'B', kind: 'ack' }, 'ack.confirmed');
  await rec.deliver({ from: 'B', to: 'C', kind: 'move' }, 'move.hold');
  await rec.act('session.back', { pair: 'A–C' }, async () => {
    rec.r.net.blocked.delete('AC');
    await untilSession(rec, 'A', 'C');
  }, { link: { pair: 'AC', change: 'up' } });
  await rec.wave('hello.wave', { pair: 'A–C' }, { kind: 'hello' });
  await rec.deliver({ from: 'A', to: 'C', kind: 'sync' }, 'sync.merge.release');
  await rec.deliver({ from: 'C', to: 'B', kind: 'ack' }, 'ack.confirmed');
  await rec.deliver({ from: 'C', to: 'A', kind: 'sync' }, 'sync.behind');
  await rec.wave('linked.again', { pair: 'A–C' }, { kind: 'linked' });
  await rec.wave('ack.settle.wave', { pair: 'A–C' }, { kind: 'ack' });
  must(lengths(rec).join() === '2,2,2', 'both moves are on every board after the sync');
  must(phases(rec).every((p) => p === 'playing'), 'every side plays again');
  await round(rec, 'C', 2);
  return rec.scenario('outage');
}

async function start(): Promise<SimScenario> {
  const r = await makeMeshRig();
  const rec = new Recorder(r);
  r.net.blocked.add('BC'); // the link between the two guests finds no path at first
  rec.gameId = (await startMeshGame(r)).gameId;
  rec.begin();
  must(phases(rec).every((p) => p === 'starting'), 'no side has started');
  await rec.wave('start.hello', {}, { kind: 'hello' });
  await rec.wave('start.sync', {}, { kind: 'sync' });
  await rec.deliver({ from: 'A', to: 'B', kind: 'linked' }, 'linked.wait');
  await rec.deliver({ from: 'A', to: 'C', kind: 'linked' }, 'linked.wait');
  await rec.wave('start.ack', {}, { kind: 'ack' });
  must(phases(rec).every((p) => p === 'starting'), 'no side starts while the link of B and C has no HELLO');
  await rec.act('session.guests', { pair: 'B–C' }, async () => {
    r.net.blocked.delete('BC');
    await untilSession(rec, 'B', 'C');
  }, { link: { pair: 'BC', change: 'up' } });
  await rec.deliver({ from: 'B', to: 'C', kind: 'hello' }, 'hello.linked');
  await rec.deliver({ from: 'C', to: 'B', kind: 'hello' }, 'hello.linked');
  await rec.deliver({ from: 'C', to: 'A', kind: 'linked' }, 'linked.wait');
  await rec.deliver({ from: 'B', to: 'A', kind: 'linked' }, 'linked.start');
  await rec.wave('start.sync.guests', { pair: 'B–C' }, { kind: 'sync' });
  await rec.deliver({ from: 'C', to: 'B', kind: 'linked' }, 'linked.start');
  await rec.deliver({ from: 'B', to: 'C', kind: 'linked' }, 'linked.start');
  await rec.wave('start.ack.guests', { pair: 'B–C' }, { kind: 'ack' });
  must(phases(rec).every((p) => p === 'playing'), 'every side plays');
  await round(rec, 'A', 0);
  return rec.scenario('start');
}

async function pause(): Promise<SimScenario> {
  const r = await makeMeshRig();
  const rec = new Recorder(r);
  rec.gameId = (await startMeshGame(r)).gameId;
  // setup: everything arrives except what B sends to C after its HELLO and SYNC, so C has no LINKED of B and has not started
  for (const kind of ['hello', 'sync'] as const) {
    for (let guard = 0; guard < 12; guard++) {
      const on = rec.pending.find((x) => x.kind === 'msg' && x.p.kind === kind);
      if (!on) break;
      await rec.pass({ kind });
    }
  }
  rec.stall('B', 'C');
  await rec.drain();
  must(phases(rec).join() === 'playing,playing,starting', `A and B play, C has not started: ${phases(rec).join()}`);
  rec.begin();
  await rec.act('play', { who: 'A', ply: 0 }, () => play(rec, 'A'), { actor: 'A' });
  await rec.deliver({ from: 'A', to: 'B', kind: 'move' }, 'move.apply');
  await rec.deliver({ from: 'B', to: 'A', kind: 'ack' }, 'ack.confirmed');
  await rec.deliver({ from: 'A', to: 'C', kind: 'move' }, 'move.wait');
  await rec.act('time.unconfirmed', { who: 'A', peer: 'C' }, () => r.clock.advance(10_000));
  await rec.act('rebuild', { who: 'A', peer: 'C' }, () => rebuild(rec, 'A', 'C'), { actor: 'A', link: { pair: 'AC', change: 'renew' } });
  await rec.wave('hello.wave', { pair: 'A–C' }, { kind: 'hello' });
  await rec.deliver({ from: 'A', to: 'C', kind: 'sync' }, 'sync.hold');
  must(rec.snapshot().sides.C.links.A!.paused, 'C reports the link to A as paused');
  await rec.deliver({ from: 'C', to: 'A', kind: 'sync' }, 'sync.behind');
  must(rec.snapshot().sides.A.links.C!.paused, 'A reports the link to C as paused');
  await rec.wave('linked.again', { pair: 'A–C' }, { kind: 'linked' });
  await rec.deliver({ from: 'A', to: 'C', kind: 'ack' }, 'ack.wait');
  const sessionsAC = (): number => r.net.links.filter((l) => pairOf(l.from as Peer, l.to as Peer) === 'AC').length;
  const before = sessionsAC();
  const guests = rec.track('B', 'C');
  await rec.act('time.paused', { pair: 'A–C', other: 'B–C' }, () => r.clock.advance(20_000), { link: { pair: 'BC', change: 'renew' } });
  must(sessionsAC() === before && rec.snapshot().sides.A.links.C!.phase === 'syncing', 'the session of A and C is the same one 20,000 ms later');
  must(rec.track('B', 'C') !== null && rec.track('B', 'C') !== guests, 'the session of B and C ran out of its sync window, and a new one is open');
  await rec.wave('hello.wave', { pair: 'B–C' }, { kind: 'hello' });
  await rec.deliver({ from: 'B', to: 'C', kind: 'sync' }, 'sync.hold');
  await rec.deliver({ from: 'C', to: 'B', kind: 'sync' }, 'sync.behind');
  await rec.deliver({ from: 'B', to: 'C', kind: 'linked' }, 'linked.release');
  must(phases(rec).join() !== 'playing,playing,starting' && lengths(rec).join() === '1,1,1', 'C has started and holds the move');
  await rec.wave('linked.again', { pair: 'B–C' }, { kind: 'linked' });
  await rec.wave('ack.settle.all', {}, { kind: 'ack' });
  must(phases(rec).every((p) => p === 'playing') && rec.pending.length === 0, `every side plays and nothing is on the way: ${phases(rec).join()}`);
  await round(rec, 'B', 1);
  return rec.scenario('pause');
}

/** The run of docs/verification/online-mesh/FindingF1.dfy: the faulty side C sends two different legal moves of ply 2 to A and to B. */
async function desync(): Promise<SimScenario> {
  const r = await makeMeshRig();
  const rec = new Recorder(r);
  const gameId = (await startMeshGame(r)).gameId;
  rec.gameId = gameId;
  await rec.drain();
  // from here on C is played by hand: its game instance stops, and its sessions with A and B are rebuilt
  scriptedResponder(r, 'C');
  rec.faulty = 'C';
  await settle();
  await rec.drain();
  rec.side('A').games.reconnect(ID.C);
  rec.side('B').games.reconnect(ID.C);
  await r.clock.advance(3_000);
  for (const to of ['A', 'B'] as const) {
    rec.faultySend(to, { type: 'hello', gameId, players: 3, seat: 2, hostSeat: 0, aiSeat: 0xff, variant: CLOSED4, help: 0 });
    rec.faultySend(to, { type: 'sync', moves: [], levels: [] });
    rec.faultySend(to, { type: 'ack', n: 0 });
  }
  await rec.drain();
  must(phases(rec).join() === 'playing,playing,faulty', `A and B play with the faulty C: ${phases(rec).join()}`);
  // A and B play plies 0 and 1, and C answers as an honest side would
  const m0 = await play(rec, 'A');
  await rec.drain();
  rec.faultySend('A', { type: 'ack', n: 1 });
  const m1 = await play(rec, 'B');
  await rec.drain();
  rec.faultySend('B', { type: 'ack', n: 2 });
  await rec.drain();
  must(lengths(rec).slice(0, 2).join() === '2,2' && rec.pending.length === 0, 'A and B hold plies 0 and 1, and nothing is on the way');
  rec.begin();
  // two different legal moves of ply 2 after which one move of ply 3 is legal in both positions
  const variant = { jump: 'adjacent', players: 3, rows: 4, camps: 'closed' } as never;
  const engine = rec.side('A').engine;
  const legal2 = await engine.legalMoves([m0, m1], variant);
  let found: { x: number; y: number; z: number } | null = null;
  for (const x of legal2) {
    for (const y of legal2) {
      if (found || x === y) continue;
      const afterY = await engine.legalMoves([m0, m1, y], variant);
      const z = (await engine.legalMoves([m0, m1, x], variant)).find((v) => afterY.includes(v));
      if (z !== undefined) found = { x, y, z };
    }
  }
  if (!found) throw new Error('no pair of moves for the run of finding F1');
  const { x, y, z } = found;
  await rec.act('faulty.split', { who: 'C', ply: 2 }, () => {
    rec.faultySend('A', { type: 'move', ply: 2, move: x, help: 0 });
    rec.faultySend('B', { type: 'move', ply: 2, move: y, help: 0 });
  }, { actor: 'C' });
  await rec.deliver({ from: 'C', to: 'A', kind: 'move' }, 'move.apply');
  await rec.deliver({ from: 'C', to: 'B', kind: 'move' }, 'move.apply');
  await rec.wave('faulty.acks', {}, { to: 'C', kind: 'ack' });
  await rec.act('play.split', { who: 'A', ply: 3 }, () => rec.side('A').games.playLocal(z), { actor: 'A' });
  await rec.deliver({ from: 'A', to: 'B', kind: 'move' }, 'move.apply');
  await rec.deliver({ from: 'B', to: 'A', kind: 'ack' }, 'ack.confirmed');
  await rec.wave('faulty.reads', { from: 'A', to: 'C' }, { to: 'C' });
  must(lengths(rec).slice(0, 2).join() === '4,4' && phases(rec).slice(0, 2).join() === 'playing,playing', 'both honest sides hold 4 moves and play: nothing has noticed the split');
  // the two honest apps compare their histories in a new session of their link
  await rec.act('rebuild.compare', { who: 'A', peer: 'B' }, () => rebuild(rec, 'A', 'B'), { actor: 'A', link: { pair: 'AB', change: 'renew' } });
  await rec.wave('hello.wave', { pair: 'A–B' }, { kind: 'hello' });
  await rec.deliver({ from: 'A', to: 'B', kind: 'sync' }, 'sync.conflict');
  await rec.deliver({ from: 'B', to: 'A', kind: 'sync' }, 'sync.conflict');
  await rec.wave('desync.ends', {}, { kind: 'end' });
  must(!rec.pending.some((p) => p.kind !== 'close'), 'nothing is on the way after the ENDs');
  const over = (n: Peer): number | null => rec.snapshot().sides[n].over?.commonPly ?? null;
  must(phases(rec).slice(0, 2).join() === 'over,over', 'both honest games are over');
  // C has shown no history yet, so nothing of it is compared
  must(over('A') === 0 && over('B') === 0, `the common ply is 0 before C shows a history: ${over('A')} ${over('B')}`);
  await rec.act('faulty.end', { who: 'C' }, () => {
    rec.faultyEnd('A', 'desync', { moves: [m0, m1, x], levels: [0, 0, 0] });
    rec.faultyEnd('B', 'desync', { moves: [m0, m1, y], levels: [0, 0, 0] });
  }, { actor: 'C' });
  await rec.deliver({ from: 'C', to: 'A', kind: 'end' }, 'end.after');
  await rec.deliver({ from: 'C', to: 'B', kind: 'end' }, 'end.after');
  must(over('A') === 2 && over('B') === 2, `the common ply is 2 on both honest sides: ${over('A')} ${over('B')}`);
  for (const n of ['A', 'B'] as const) {
    const links = rec.snapshot().sides[n].links;
    const least = Math.min(...Object.values(links).map((l) => l!.compared));
    must(least === over(n), `the compared prefixes that the recorder followed give the common ply of the view at ${n}: ${least} and ${over(n)}`);
    must(rec.side(n).games.restartOffer('common')?.ply === 2, `the restart offer of ${n} starts at ply 2`);
  }
  rec.steps.push({ cap: 'desync.offer', args: { k: 2 }, deliver: [], lost: [], state: rec.snapshot() });
  return rec.scenario('desync');
}

async function undo(): Promise<SimScenario> {
  const rec = await playing();
  for (const [i, who] of (['A', 'B', 'C'] as const).entries()) {
    await play(rec, who);
    await rec.drain();
    must(lengths(rec).join() === `${i + 1},${i + 1},${i + 1}`, `ply ${i} is on every board`);
  }
  rec.begin();
  await round(rec, 'A', 3);
  // C's last own move is ply 2, so the take-back goes back to 2 moves: C's move and A's move after it
  await rec.act('undo', { who: 'C', k: 2 }, async () => must((await rec.side('C').games.undo()) === 'ended', 'the take-back ends the game'), { actor: 'C' });
  await rec.deliver({ from: 'C', to: 'A', kind: 'end' }, 'end.undone');
  await rec.deliver({ from: 'C', to: 'B', kind: 'end' }, 'end.undone');
  if (rec.pending.some((p) => p.kind === 'signal')) await rec.wave('end.relay', {}, { kind: 'end' });
  const st = rec.snapshot();
  must(st.sides.C.moves === 2 && st.sides.C.stored === 4, `C shows 2 moves and keeps 4 stored: ${st.sides.C.moves} ${st.sides.C.stored}`);
  must(st.sides.A.over?.undoPly === 2 && st.sides.B.over?.undoPly === 2, 'A and B know the position after the take-back');
  for (const n of NAMES) must(rec.side(n).games.restartOffer('common')?.ply === 2 && rec.side(n).games.restartOffer('mine')?.ply === 4, `${n} can offer a new game from ply 2 or from ply 4`);
  rec.steps.push({ cap: 'undo.offer', args: { k: 2, n: 4 }, deliver: [], lost: [], state: st });
  return rec.scenario('undo');
}

export const SCENARIOS: Record<string, () => Promise<SimScenario>> = { happy, lost, duplicate, outage, start, pause, desync, undo };

export const GENERATOR: SimTraces['generator'] = {
  script: 'scripts/online/gen-mesh-sim-traces.zsh',
  note: 'Recorded from the game code of web/src/online/game/ on the rig of its mesh tests by web/src/online/game/testing/mesh-sim-trace.ts; web/src/online/game/mesh-sim-trace.test.ts fails when the code no longer produces these traces. Do not edit by hand.',
};

export async function generateTraces(): Promise<SimTraces> {
  const scenarios: SimScenario[] = [];
  for (const make of Object.values(SCENARIOS)) scenarios.push(await make());
  return { generator: GENERATOR, scenarios };
}

/** A trace as text, for the eye: one line per step. */
export function describe(s: SimScenario): string {
  const state = (st: SimState): string =>
    NAMES.map((n) => {
      const x = st.sides[n];
      const links = Object.entries(x.links).map(([p, l]) => `${p}:${l!.phase[0]}${l!.paused ? '⏸' : ''}${l!.unconfirmed ? '?' : ''}q[${l!.queue.join()}]${l!.waiting.length ? `w[${l!.waiting.map((w) => `${w.kind}${w.n ?? ''}`).join()}]` : ''}c${l!.compared}`);
      return `${n} ${x.phase}${x.turn ? '*' : ''} m${x.moves}/${x.stored} h${x.help}${x.over ? ` ${x.over.reason} c=${x.over.commonPly} u=${x.over.undoPly}` : ''} {${links.join(' ')}}`;
    }).join(' | ') + `  ~ ${st.flight.map((p) => `${p.id}:${p.from}>${p.to} ${p.kind}${p.n ?? ''}${p.copy ? '+' : ''}${p.stuck ? '!' : ''}`).join(', ')}`;
  return [`== ${s.id}`, `   ${state(s.start)}`, ...s.steps.map((x, i) => `${String(i + 1).padStart(2)} ${x.cap} ${JSON.stringify(x.args)} d[${x.deliver.join()}] l[${x.lost.join()}]${x.link ? ` ${x.link.pair} ${x.link.change}` : ''}\n   ${state(x.state)}`)].join('\n');
}
