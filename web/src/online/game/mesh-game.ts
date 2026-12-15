/**
 * One online game of three people: the invitation of two guests, the sessions of the mesh, and the start by the LINKED rule. The runner holds at most one of
 * these beside its games of two players and with an AI seat; this class takes the signals, sessions and clock that concern the game.
 *
 * Origin: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Invitation with two guests" (rules 1 to 9), "The mesh: links, sessions and attempts",
 * "Phases and the view for three", "A player drops" (the attempts), "Ending a three-player game" (the ends that need no move) and "Rate limits for retries"
 * (the budget of `room.open`); the decisions of the start sit in `mesh-start.ts` (the model's tables) and those of the topology in `mesh.ts`.
 * Rationale: the runner of one link keeps one session, one ACK queue and one peer in every function. A game of three people has two of each, so its state
 * is kept per link here, and all of its work goes through one chain, as the runner's does: signals and messages of all links are handled one at a time.
 * Limits (step 3a of the spec, "Stages"): this build starts the game and brings its links to `playing`; it plays no move. `playLocal` rejects, a MOVE of a
 * co-player is a protocol violation, and every history is the start position. The merge with two peers, the held move, the ACK per link, `pendingHelp`, the
 * common position and the stored record of a game of three people (spec, "Storage for three players", criterion 32) belong to the next steps: the game is put on
 * the controller when it starts, and nothing is written to the store. A game that ends is gone; no suspended game of three exists yet.
 */
import { base64urlEncode } from '../../app/game-url';
import type { GameController } from '../../game/game';
import type { HelpLevel } from '../../game/hints-policy';
import { moveLimit, variantKey, withCamps, withRows } from '../../game/variant';
import type { Variant } from '../../game/variant';
import type { Bytes, Clock } from '../contract.ts';
import { encodeMessage, parseMessage } from './codec.ts';
import type { Ids } from './ids.ts';
import {
  ANSWER_WINDOW_MS, AUTO_WINDOW_MS, DEMAND_ATTEMPT_MS, FLOOD_GRACE_MS, FLOOD_MAX, FLOOD_WINDOW_MS, HELP_SEND_MS, HOST_ANSWER_WAIT_MS, MAX_QUEUED_MESSAGES,
  RETRY_MS, START_HONOUR_MS, START_WINDOW_MS, SYNC_WINDOW_MS, ArrivalWindow, answerCounts,
} from './invitation.ts';
import type { RateStamps, RoomBudget } from './invitation.ts';
import { MESH_GUEST_AUTO_MS, MESH_HOST_AUTO_MS, honoursRetryFrom, honoursStartFrom, linkPlan, meshAcceptedPly, meshPhase, pickAutoLink } from './mesh.ts';
import type { LinkStatus } from './mesh.ts';
import { ackVerdict, allowedInPhase, relateHistories, syncCopyVerdict } from './match.ts';
import type { History, SessionPhase } from './match.ts';
import { canDeadline, canSendLinked, canStart, freshNode, onCancel, onEnd, onLinked, withHello, withSent } from './mesh-start.ts';
import type { StartNode } from './mesh-start.ts';
import { NO_SEAT } from './types.ts';
import type {
  AppSignal, CancelReason, DeclineReason, DesyncCause, EndKind, GameMessage, GameView, LevelCode, LinkView, OnlineLike, OnlineVariant, OverDetail, OverReason, PeerSessionLike,
  RejectCode, RelayLine, Seat, SeatChoice, SeatView, SendOutcome, SessionState, StoredLevel,
} from './types.ts';

export interface MeshEnv {
  online: OnlineLike;
  controller: GameController;
  clock: Clock;
  ids: Ids;
  /** The `room.open` budget of this side, shared by every game and link: at most 4 in 60,000 ms. */
  budget: RoomBudget;
  rates: RateStamps;
  /** One app signal to a contact; the sends to one contact go one after the other. */
  sendSignal(contactId: string, signal: AppSignal): Promise<SendOutcome>;
  /** The level that the guide level of the play screen shows. */
  guide(): LevelCode;
  /** The view of the runner changed. */
  emit(): void;
  /** Whether this runner may run a game at all (a follower tab may not). */
  alive(): boolean;
}

export interface MeshParams {
  gameId: Bytes;
  variant: OnlineVariant;
  role: 'host' | 'guest';
  hostSeat: Seat;
  localSeat: Seat;
  /** The two co-players, by seat. */
  peers: { seat: Seat; contactId: string; label: string }[];
  /** The start position: no move for a new game. */
  start: number[];
}

type MPhase = 'challenging' | 'starting' | 'started' | 'over';

interface MLink {
  seat: Seat;
  contactId: string;
  label: string;
  /** This side starts the link's sessions (sends START and calls `connect`). */
  initiator: boolean;
  session: PeerSessionLike | null;
  sessionState: SessionState | null;
  sessionPhase: SessionPhase;
  /** HELLO and SYNC of this session were handed to the session; no other game message goes before them. */
  syncSent: boolean;
  offs: (() => void)[];
  expected: string | null;
  path: 'direct' | 'relay' | 'ws';
  interrupted: boolean;
  graceUntil: number;
  queued: number;
  helpWin: ArrivalWindow;
  copyWin: ArrivalWindow;
  peerSync: History | null;
  mergedLen: number;
  hiAck: number;
  /** LINKED went out on, and arrived on, this session. */
  linkedSent: boolean;
  linkedGot: boolean;
  // waiting: the link has no session
  cause: 'lost' | 'relay-limit' | 'traffic' | 'hidden';
  since: number | null;
  auto: boolean;
  relayBusy: RelayLine | null;
  directOnce: boolean;
  // attempts and the rate stamps of this link
  attempting: boolean;
  lastAttemptAt: number | null;
  lastAutoAt: number | null;
  lastStartHonouredAt: number | null;
  lastRetrySentAt: number | null;
  lastRetryHonouredAt: number | null;
  pendingStartSession: Bytes | null;
  rebuildAt: number | null;
  rebuildWanted: boolean;
  // the peer's level
  peerHelp: LevelCode | null;
  peerFresh: boolean;
  helpSent: LevelCode | null;
  helpSentAt: number | null;
}

interface MEndSpec {
  reason: OverReason;
  detail?: OverDetail | null;
  by?: number | null;
  cause?: DesyncCause | null;
  /** A game message for the open sessions, sent before they close: to every link, or to one. */
  message?: { m: GameMessage; only?: MLink };
  /** END to these co-players, with this kind and seat `by`. */
  end?: { kind: EndKind; by: number; to: readonly Seat[] };
  /** CANCEL to these contacts, each with its reason. */
  cancel?: { reason: CancelReason; to: readonly string[] }[];
  closeReason?: 'normal' | 'player-left';
  controller?: { kind: 'resigned'; side: Seat } | { kind: 'stopped' } | null;
}

const HELP_NAMES: readonly HelpLevel[] = ['none', 'targets', 'ai'];
const hexOf = (b: Bytes): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** The variant of the rules engine for a game of three people: ranking `first`. */
const meshVariant = (v: OnlineVariant): Variant => withCamps(withRows({ jump: v.jump, players: 3 }, v.rows), v.camps);

export class MeshGame {
  readonly gameId: Bytes;
  readonly idText: string;
  readonly role: 'host' | 'guest';
  readonly variant: OnlineVariant;
  readonly hostSeat: Seat;
  readonly localSeat: Seat;
  phase: MPhase;
  readonly #env: MeshEnv;
  readonly #start: number[];
  readonly #links: MLink[];
  #node: StartNode = freshNode();
  #held = false;
  #chain: Promise<void> = Promise.resolve();
  #cancels = new Map<string, () => void>();
  #releaseNeed: (() => void) | null = null;
  #over: { reason: OverReason; detail: OverDetail | null; by: number | null; cause: DesyncCause | null } | null = null;
  /** The host's challenge: when each CHALLENGE was handed to the service, and who has accepted. */
  readonly #sentAt = new Map<string, number>();
  readonly #accepted = new Set<string>();
  #lastAutoAt: number | null = null;
  #forcedAi = false;
  readonly #opened = new WeakSet<PeerSessionLike>();

  constructor(env: MeshEnv, p: MeshParams, phase: 'challenging' | 'starting') {
    this.#env = env;
    this.gameId = p.gameId;
    this.idText = base64urlEncode(p.gameId);
    this.role = p.role;
    this.variant = { ...p.variant };
    this.hostSeat = p.hostSeat;
    this.localSeat = p.localSeat;
    this.#start = [...p.start];
    this.phase = phase;
    const plan = linkPlan(p.localSeat, p.hostSeat);
    this.#links = plan.map((l) => {
      const peer = p.peers.find((x) => x.seat === l.seat)!;
      return this.#newLink(l.seat, peer.contactId, peer.label, l.initiator);
    });
    this.#releaseNeed = env.online.need('game');
  }

  #newLink(seat: Seat, contactId: string, label: string, initiator: boolean): MLink {
    return {
      seat, contactId, label, initiator, session: null, sessionState: null, sessionPhase: 'before-hello', syncSent: false, offs: [], expected: null, path: 'direct',
      interrupted: false, graceUntil: 0, queued: 0, helpWin: new ArrivalWindow(FLOOD_MAX, FLOOD_WINDOW_MS), copyWin: new ArrivalWindow(FLOOD_MAX, FLOOD_WINDOW_MS),
      peerSync: null, mergedLen: 0, hiAck: 0, linkedSent: false, linkedGot: false, cause: 'lost', since: null, auto: true, relayBusy: null, directOnce: false,
      attempting: false, lastAttemptAt: null, lastAutoAt: null, lastStartHonouredAt: null, lastRetrySentAt: null, lastRetryHonouredAt: null, pendingStartSession: null,
      rebuildAt: null, rebuildWanted: false, peerHelp: null, peerFresh: false, helpSent: null, helpSentAt: null,
    };
  }

  // ---- identity ----

  /** Whether this game has a link to the contact. */
  hasContact(contactId: string): boolean {
    return this.#links.some((l) => l.contactId === contactId);
  }

  involves(contactId: string, gameId: Bytes): boolean {
    return this.hasContact(contactId) && hexOf(gameId) === hexOf(this.gameId);
  }

  get contactIds(): string[] {
    return this.#links.map((l) => l.contactId);
  }

  get live(): boolean {
    return this.phase !== 'over';
  }

  /** The game holds the controller, started or not: no other game starts beside it. */
  get busy(): boolean {
    return this.phase === 'starting' || this.phase === 'started';
  }

  #link(contactId: string): MLink | undefined {
    return this.#links.find((l) => l.contactId === contactId);
  }

  #linkOfSeat(seat: Seat): MLink {
    return this.#links.find((l) => l.seat === seat)!;
  }

  #gone(): boolean {
    return this.phase === 'over' || !this.#env.alive();
  }

  // ---- timers ----

  #timer(name: string, ms: number, run: () => void): void {
    this.#cancels.get(name)?.();
    this.#cancels.set(name, this.#env.clock.setTimer(ms, () => {
      this.#cancels.delete(name);
      if (this.#env.alive()) run();
    }));
  }

  #untimer(name: string): void {
    this.#cancels.get(name)?.();
    this.#cancels.delete(name);
  }

  #clearTimers(): void {
    for (const c of this.#cancels.values()) c();
    this.#cancels.clear();
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(work);
    this.#chain = run.then(() => undefined, () => undefined);
    return run;
  }

  // ---- the host's challenge ----

  /**
   * The host hands the CHALLENGE to each guest (rule 2): the same game ID and start position, each with the guest's seat and the other guest's fingerprint. If one
   * is not handed over, the other gets CANCEL `withdrawn` and the game is dropped; the result is the first that was not `sent`.
   */
  async sendChallenges(variant: OnlineVariant, fingerprints: Map<string, Bytes>): Promise<SendOutcome> {
    const now = this.#env.clock.now();
    for (const l of this.#links) this.#sentAt.set(l.contactId, now); // provisional, until the service has handed the CHALLENGE over
    this.#env.emit();
    const outcomes = await Promise.all(
      this.#links.map((l) => {
        const other = this.#links.find((x) => x !== l)!;
        return this.#env.sendSignal(l.contactId, {
          type: 'challenge', gameId: this.gameId, variant, players: 3, hostSeat: this.hostSeat, yourSeat: l.seat,
          third: { kind: 'person', fingerprint: fingerprints.get(other.contactId)! }, start: [...this.#start],
        });
      }),
    );
    const failed = outcomes.find((o) => o !== 'sent');
    if (failed !== undefined) {
      // a guest that has the CHALLENGE must not be left with a prompt for a game that will not start
      if (!this.#gone()) {
        const sent = this.#links.filter((_, i) => outcomes[i] === 'sent');
        this.#drop();
        for (const l of sent) void this.#env.sendSignal(l.contactId, { type: 'cancel', gameId: this.gameId, reason: 'withdrawn' });
      }
      return failed;
    }
    // rule 2: the host's clock starts when `sendAppSignal` resolves `sent`; it waits 130,000 ms from the later one
    if (!this.#gone() && this.phase === 'challenging') {
      const at = this.#env.clock.now();
      for (const l of this.#links) this.#sentAt.set(l.contactId, at);
      this.#timer('answer', HOST_ANSWER_WAIT_MS, () => this.#answerTimeout());
      this.#env.emit();
    }
    return 'sent';
  }

  /** A loaded game that never began goes away without a trace. */
  #drop(): void {
    this.#clearTimers();
    this.#releaseNeed?.();
    this.#releaseNeed = null;
    this.phase = 'over';
    this.#over = { reason: 'not-started', detail: 'cancelled', by: null, cause: null };
    this.#env.emit();
  }

  #answerTimeout(): void {
    if (this.phase !== 'challenging') return;
    const missing = this.#links.find((l) => !this.#accepted.has(l.contactId))!;
    // the guest that accepted learns that the game could not start (rule 6); the one that did not answer, that its time is over
    const accepted = this.#links.filter((l) => this.#accepted.has(l.contactId)).map((l) => l.contactId);
    void this.#endGame({
      reason: 'not-started', detail: 'no-answer', by: missing.seat, controller: null,
      cancel: [{ reason: 'no-answer', to: [missing.contactId] }, { reason: 'start-failed', to: accepted }],
    });
  }

  /** The host withdraws its challenge (CANCEL `withdrawn` to both guests); `crossed`: a guest's challenge won the glare (rule 7). */
  cancelChallenge(detail: 'cancelled' | 'crossed' = 'cancelled'): void {
    if (this.phase !== 'challenging') return;
    void this.#endGame({ reason: 'not-started', detail, cancel: [{ reason: 'withdrawn', to: this.contactIds }], controller: null });
  }

  /** The guest's player pressed "Accept" and the ACCEPT is on its way: the 300,000 ms of rule 9 run from now. */
  beginAsGuest(): void {
    this.#timer('start', START_WINDOW_MS, () => this.#deadline());
    this.#env.emit();
  }

  onAccept(contactId: string): void {
    const l = this.#link(contactId);
    if (!l) return;
    const now = this.#env.clock.now();
    if (this.phase === 'challenging' && this.role === 'host') {
      const sentAt = this.#sentAt.get(contactId);
      if (sentAt === undefined || !answerCounts(sentAt, now)) return;
      this.#accepted.add(contactId);
      if (this.#accepted.size < this.#links.length) {
        this.#env.emit(); // "[name] accepted. Waiting for [name]."
        return;
      }
      // rule 5: both ACCEPTs have arrived within the window: the host starts both links
      this.#untimer('answer');
      this.phase = 'starting';
      this.#timer('start', START_WINDOW_MS, () => this.#deadline());
      this.#env.emit();
      for (const k of this.#links) void this.#attempt(k, 'first');
      return;
    }
    if (this.phase !== 'over') return; // a game of this ID runs already: a replayed ACCEPT (R13)
    // an ACCEPT for a challenge that timed out still gets CANCEL (P5 rule 8), at most one per contact in 10,000 ms
    if (this.#env.rates.take(contactId, 'cancel-reply', now)) void this.#env.sendSignal(contactId, { type: 'cancel', gameId: this.gameId, reason: 'no-answer' });
  }

  onDecline(contactId: string, reason: DeclineReason): void {
    const l = this.#link(contactId);
    if (!l || this.phase !== 'challenging' || this.role !== 'host') return;
    const sentAt = this.#sentAt.get(contactId);
    if (sentAt === undefined || !answerCounts(sentAt, this.#env.clock.now())) return;
    // rule 6: the other guest learns that the game could not start; the host's game ends with the detail of the missing guest
    const other = this.#links.find((x) => x !== l)!;
    void this.#endGame({ reason: 'not-started', detail: reason, by: l.seat, cancel: [{ reason: 'start-failed', to: [other.contactId] }], controller: null });
  }

  /** A CANCEL of a co-player (rule 9, last item): it ends a game that has not started as `not-started` and a game that has started as a LEAVE of that co-player. */
  onCancel(contactId: string): void {
    const l = this.#link(contactId);
    if (!l || this.phase === 'over' || this.phase === 'challenging') return;
    this.#coPlayerEnded(l, 'cancel');
  }

  /** Applies the effect of a CANCEL, END, LEAVE or RESIGN of co-player `l` on a game that is `starting` or `started` (the model's `OnRecv`). */
  #coPlayerEnded(l: MLink, kind: 'cancel' | 'left' | 'resigned' | 'desync'): void {
    const after = kind === 'cancel' ? onCancel(this.#node) : onEnd(this.#node);
    this.#node = after;
    if (after.phase === 'not-started') {
      void this.#endGame({ reason: 'not-started', detail: 'opponent-cancelled', by: l.seat, controller: null });
      return;
    }
    if (after.phase !== 'over') return;
    const other = this.#links.find((x) => x !== l)!;
    const end = { by: l.seat, to: [other.seat] as readonly Seat[] };
    if (kind === 'resigned') void this.#endGame({ reason: 'opponent-resigned', by: l.seat, end: { kind: 'resigned', ...end }, controller: { kind: 'resigned', side: l.seat } });
    else if (kind === 'desync') void this.#endGame({ reason: 'desync', detail: 'peer-reported', by: l.seat, cause: null, end: { kind: 'desync', ...end }, controller: { kind: 'stopped' } });
    else void this.#endGame({ reason: 'opponent-left', by: l.seat, end: { kind: 'left', ...end }, controller: { kind: 'stopped' } });
  }

  async onEnd(contactId: string, e: Extract<AppSignal, { type: 'end' }>): Promise<void> {
    const l = this.#link(contactId);
    if (!l || this.phase === 'over' || this.phase === 'challenging') return;
    if (e.moves.length > moveLimit(meshVariant(this.variant)) || e.levels.some((x, i) => x === 3 && i >= this.#start.length)) return;
    if (e.by !== NO_SEAT && e.by >= 3) return;
    if (this.phase === 'starting') {
      this.#coPlayerEnded(l, 'cancel');
      return;
    }
    // this build holds no move beyond the start position: an END whose history is another one cannot be merged yet
    if (e.moves.length !== this.#start.length || e.moves.some((m, i) => m !== this.#start[i])) return;
    if (e.kind === 'finished') return;
    this.#coPlayerEnded(l, e.kind);
  }

  // ---- START and RETRY ----

  /** A START of a contact: honoured only from the initiator of the link (the host, or the lead guest on the guest link); a copy and a rate-limited one change nothing. */
  onStart(contactId: string, sessionId: Bytes): void {
    const l = this.#link(contactId);
    if (!l || this.phase === 'over' || this.phase === 'challenging') return;
    if (!honoursStartFrom(this.localSeat, this.hostSeat, l.seat)) return;
    const now = this.#env.clock.now();
    const id = hexOf(sessionId);
    // a copy of the START that this side honours or has honoured: its session is open, or its offer is awaited; nothing changes (R13)
    if (l.expected === id || (l.session !== null && hexOf(l.session.sessionId) === id)) return;
    if (l.lastStartHonouredAt !== null && now - l.lastStartHonouredAt < START_HONOUR_MS) return;
    // the `room.open` of the new session counts against the budget of this side: a START over it is honoured when a slot is free, not dropped
    const slot = this.#env.budget.slotAt(now);
    if (slot > now) {
      l.pendingStartSession = sessionId; // the latest START that waits is the one that counts
      this.#timer(`start-budget:${l.seat}`, slot - now, () => {
        const sid = l.pendingStartSession;
        l.pendingStartSession = null;
        if (sid && this.phase !== 'over') this.#honourStart(l, sid);
      });
      return;
    }
    this.#honourStart(l, sessionId);
  }

  #honourStart(l: MLink, sessionId: Bytes): void {
    const now = this.#env.clock.now();
    l.lastStartHonouredAt = now;
    this.#env.budget.spend(now);
    if (l.session) {
      this.#closeSession(l, l.session, 'normal');
      this.#linkDown(l, 'lost', true, null);
    }
    l.expected = hexOf(sessionId);
    this.#env.online.expectOffer(l.contactId, sessionId, now, { directOnce: l.directOnce });
    // "The lead guest's first attempt follows the host's first START": the guest link of the lead guest
    if (l.seat === this.hostSeat) for (const k of this.#links) if (k.initiator && k.lastAttemptAt === null) void this.#attempt(k, 'first');
  }

  /** A RETRY of a contact: honoured on a link that this side starts, at most one per 10,000 ms, and not while an attempt for the link runs. */
  onRetry(contactId: string): void {
    const l = this.#link(contactId);
    if (!l || this.phase === 'over' || this.phase === 'challenging') return;
    if (!honoursRetryFrom(this.localSeat, this.hostSeat, l.seat)) return;
    const now = this.#env.clock.now();
    if (this.#attemptRunning(l)) return;
    if (l.lastRetryHonouredAt !== null && now - l.lastRetryHonouredAt < RETRY_MS) return;
    l.lastRetryHonouredAt = now;
    this.#demand(l);
  }

  onIncomingSession(s: PeerSessionLike): boolean {
    const l = this.#link(s.contactId);
    if (!l || this.phase === 'over' || this.phase === 'challenging' || l.expected === null || hexOf(s.sessionId) !== l.expected) return false;
    l.expected = null;
    this.#attach(l, s);
    return true;
  }

  // ---- sessions ----

  #attach(l: MLink, s: PeerSessionLike): void {
    this.#detachSession(l, false);
    l.session = s;
    l.sessionPhase = 'before-hello';
    // a new session starts with a fresh state: nothing was accepted or received yet (`Fresh` of Node.dfy)
    l.hiAck = 0;
    l.peerSync = null;
    l.mergedLen = 0;
    l.helpSent = null;
    l.helpSentAt = null;
    l.helpWin = new ArrivalWindow(FLOOD_MAX, FLOOD_WINDOW_MS);
    l.copyWin = new ArrivalWindow(FLOOD_MAX, FLOOD_WINDOW_MS);
    l.graceUntil = 0;
    l.interrupted = false;
    l.queued = 0;
    l.linkedSent = false;
    l.linkedGot = false;
    l.offs.push(
      s.onState((st) => this.#onSessionState(l, s, st)),
      s.onMessage((body) => this.#onMessage(l, s, body)),
    );
    this.#onSessionState(l, s, s.state());
  }

  #detachSession(l: MLink, close: boolean): void {
    for (const off of l.offs) off();
    l.offs = [];
    const s = l.session;
    l.session = null;
    l.peerFresh = false; // the peer's level is the last one that it reported, until the HELLO of the next session
    this.#untimer(`sync:${l.seat}`);
    this.#untimer(`help:${l.seat}`);
    if (s && close) void s.close('normal').catch(() => undefined);
  }

  #closeSession(l: MLink, s: PeerSessionLike, reason: 'normal' | 'player-left'): void {
    if (l.session === s) this.#detachSession(l, false);
    void s.close(reason).catch(() => undefined);
  }

  #onSessionState(l: MLink, s: PeerSessionLike, st: SessionState): void {
    if (this.phase === 'over' || l.session !== s) return;
    l.sessionState = st;
    switch (st.kind) {
      case 'open':
        l.path = st.path;
        if (!this.#opened.has(s)) {
          this.#opened.add(s);
          this.#beginSync(l, s);
        } else if (l.interrupted) {
          l.interrupted = false;
          // an ICE restart ends: what it held comes in one burst, so arrivals do not count for a while (spec, open question 17, delegated: 5,000 ms)
          l.graceUntil = this.#env.clock.now() + FLOOD_GRACE_MS;
          this.#env.emit();
        }
        return;
      case 'interrupted':
        l.interrupted = true;
        this.#env.emit();
        return;
      case 'closed':
      case 'failed':
        // messages that arrived before the end are handled first
        void this.#serial(async () => {
          if (this.phase !== 'over' && l.session === s) this.#sessionEnded(l, st);
        });
        return;
      default:
        if (this.phase === 'starting') this.#env.emit();
    }
  }

  #beginSync(l: MLink, s: PeerSessionLike): void {
    l.syncSent = false;
    this.#timer(`sync:${l.seat}`, SYNC_WINDOW_MS, () => {
      if (l.session !== s || l.sessionPhase === 'playing') return;
      this.#closeSession(l, s, 'normal');
      this.#linkDown(l, 'lost', true, null);
    });
    this.#env.emit();
    // In the chain of the game: HELLO and SYNC are handed over back to back, and no answer to the peer's HELLO or SYNC goes before the own SYNC (P4 orders the
    // records by call order, and `send` resolves only after the record is sealed).
    void this.#serial(async () => {
      if (this.phase === 'over' || l.session !== s) return;
      const h = this.#hist();
      l.syncSent = true;
      const help = this.#levelInForce();
      l.helpSent = help;
      l.helpSentAt = this.#env.clock.now(); // the HELLO carries the level and counts as the first HELP of the session
      void this.#send(l, s, { type: 'hello', gameId: this.gameId, players: 3, seat: this.localSeat, hostSeat: this.hostSeat, aiSeat: NO_SEAT, variant: this.variant, help });
      void this.#send(l, s, { type: 'sync', moves: [...h.moves], levels: [...h.levels] });
    }).catch(() => undefined);
  }

  /** How a session ends decides what follows. */
  #sessionEnded(l: MLink, st: Extract<SessionState, { kind: 'closed' | 'failed' }>): void {
    this.#detachSession(l, false);
    l.interrupted = false;
    if (st.kind === 'closed' && st.reason === 'player-left') {
      // the co-player left: a LEAVE and an END are on their way, and the end of the session says the same
      this.#coPlayerEnded(l, 'left');
      return;
    }
    let cause: 'lost' | 'relay-limit' | 'traffic' | 'hidden' = 'lost';
    let auto = true;
    let relayBusy: RelayLine | null = null;
    if (st.kind === 'failed') {
      if (st.cause === 'relay-limit' || st.cause === 'traffic') {
        cause = st.cause;
        auto = false;
      } else if (st.cause === 'relay-unavailable') {
        relayBusy = st.relayLine ?? 'D';
        auto = false;
      } else if (st.cause === 'hidden') {
        cause = 'hidden';
        auto = false;
      }
    }
    this.#linkDown(l, cause, auto, relayBusy);
  }

  /** The link has no session. Its automatic attempts go on for 600,000 ms (the initiator), unless the cause says that they would not help. */
  #linkDown(l: MLink, cause: 'lost' | 'relay-limit' | 'traffic' | 'hidden', auto: boolean, relayBusy: RelayLine | null): void {
    if (this.phase === 'over' || this.phase === 'challenging') return;
    l.cause = cause;
    l.relayBusy = relayBusy;
    const since = (l.since ??= this.#env.clock.now());
    l.auto = auto && this.#env.clock.now() - since < AUTO_WINDOW_MS;
    if (l.auto && !this.#cancels.has(`cutoff:${l.seat}`)) {
      this.#timer(`cutoff:${l.seat}`, AUTO_WINDOW_MS - (this.#env.clock.now() - since), () => {
        l.auto = false;
        this.#untimer('auto');
        this.#kickAuto();
        this.#env.emit();
      });
    }
    if (!l.auto) this.#untimer(`cutoff:${l.seat}`);
    this.#env.emit();
    this.#kickAuto();
  }

  /** The link plays: no waiting any more. */
  #linkUp(l: MLink): void {
    l.since = null;
    l.cause = 'lost';
    l.auto = true;
    l.relayBusy = null;
    this.#untimer(`cutoff:${l.seat}`);
  }

  // ---- attempts (the initiator of a link) ----

  /**
   * The automatic attempt: at once when a link first goes down, then at most one per 20,000 ms for the host over both links and one per 30,000 ms for the lead guest,
   * the broken links in turn (spec, "Automatic attempts in a game of three people"). Over the `room.open` budget of this side it waits for a free slot.
   */
  #kickAuto(): void {
    if (!this.#links.some((l) => l.initiator)) return;
    this.#untimer('auto');
    if (this.phase === 'over' || this.phase === 'challenging') return;
    const candidates = (): MLink[] => this.#links.filter((l) => l.initiator && l.session === null && l.auto && !l.attempting && l.lastAttemptAt !== null);
    if (candidates().length === 0) return;
    const every = this.role === 'host' ? MESH_HOST_AUTO_MS : MESH_GUEST_AUTO_MS;
    const now = this.#env.clock.now();
    const wait = this.#lastAutoAt === null ? 0 : Math.max(0, this.#lastAutoAt + every - now);
    const run = (): void => {
      if (this.phase === 'over') return;
      const cand = candidates();
      if (cand.length === 0) return;
      const at = this.#env.clock.now();
      const slot = this.#env.budget.slotAt(at);
      if (slot > at) {
        if (cand.some((l) => l.rebuildWanted)) {
          for (const l of cand) if (l.rebuildWanted) l.rebuildAt = slot;
          this.#env.emit();
        }
        this.#timer('auto', slot - at, run);
        return;
      }
      const seat = pickAutoLink(cand.map((l) => ({ seat: l.seat, lastAutoAt: l.lastAutoAt })))!;
      const l = this.#linkOfSeat(seat);
      this.#lastAutoAt = at;
      l.lastAutoAt = at;
      void this.#attempt(l, 'auto');
      this.#timer('auto', every, () => this.#kickAuto());
    };
    if (wait === 0) run();
    else this.#timer('auto', wait, run);
  }

  /** An attempt on demand: "Reconnect" or a RETRY; at most one in 2,000 ms per link. */
  #demand(l: MLink): void {
    if (this.phase === 'over' || this.phase === 'challenging') return;
    if (!l.initiator) return this.#sendRetry(l);
    const now = this.#env.clock.now();
    if (l.lastAttemptAt !== null && now - l.lastAttemptAt < DEMAND_ATTEMPT_MS) return;
    void this.#attempt(l, 'demand');
  }

  #sendRetry(l: MLink): void {
    const now = this.#env.clock.now();
    if (l.lastRetrySentAt !== null && now - l.lastRetrySentAt < RETRY_MS) return;
    l.lastRetrySentAt = now;
    void this.#env.sendSignal(l.contactId, { type: 'retry', gameId: this.gameId });
  }

  async #attempt(l: MLink, kind: 'first' | 'auto' | 'demand'): Promise<void> {
    if (l.attempting || !l.initiator || this.phase === 'over' || this.phase === 'challenging') return;
    if (l.session && l.session.state().kind !== 'closed' && l.session.state().kind !== 'failed') {
      if (kind !== 'demand') return;
      this.#closeSession(l, l.session, 'normal');
      this.#linkDown(l, 'lost', true, null);
      if (l.attempting) return;
    }
    // the budget of this side: at most 4 `room.open` in 60,000 ms over all links; an attempt over it waits for a free slot instead of failing the session
    const now = this.#env.clock.now();
    const slot = this.#env.budget.slotAt(now);
    if (slot > now) {
      if (l.rebuildWanted) {
        l.rebuildAt = slot;
        this.#env.emit();
      }
      if (!this.#cancels.has(`budget:${l.seat}`)) {
        this.#timer(`budget:${l.seat}`, slot - now, () => {
          // another attempt may have opened a session while this one waited: that session is the one wanted, not one to close again
          const k = l.session?.state().kind;
          if (l.session && k !== 'closed' && k !== 'failed') return;
          void this.#attempt(l, kind);
        });
      }
      return;
    }
    l.attempting = true;
    l.lastAttemptAt = now;
    if (kind === 'first') {
      // the first attempt of a link counts as the automatic one of its game: the next follows by the cadence
      this.#lastAutoAt = now;
      l.lastAutoAt = now;
    }
    try {
      const probe = await this.#env.online.probe(l.contactId);
      if (this.#gone() || probe !== 'online') return;
      const sessionId = this.#env.ids.newSessionId();
      const out = await this.#env.sendSignal(l.contactId, { type: 'start', gameId: this.gameId, sessionId });
      if (this.#gone() || out !== 'sent') return;
      this.#env.budget.spend(this.#env.clock.now());
      l.rebuildWanted = false;
      l.rebuildAt = null;
      const s = await this.#env.online.connect(l.contactId, sessionId, { directOnce: l.directOnce });
      if (this.#gone()) {
        void s.close('normal').catch(() => undefined);
        return;
      }
      this.#attach(l, s);
    } catch {
      /* the attempt failed; the next one follows by the rules */
    } finally {
      l.attempting = false;
      // a first attempt that failed leaves the link to the automatic ones
      if (!this.#gone() && l.session === null) {
        l.since ??= this.#env.clock.now();
        this.#kickAuto();
      }
    }
  }

  #attemptRunning(l: MLink): boolean {
    if (l.attempting) return true;
    const k = l.session?.state().kind;
    return k === 'signalling' || k === 'connecting' || k === 'handshake';
  }

  // ---- messages of the sessions ----

  async #send(l: MLink, s: PeerSessionLike, m: GameMessage): Promise<boolean> {
    if (l.session !== s) return false;
    try {
      await s.send(encodeMessage(m));
      return true;
    } catch {
      return false;
    }
  }

  #inGrace(l: MLink): boolean {
    return l.interrupted || this.#env.clock.now() < l.graceUntil;
  }

  #onMessage(l: MLink, s: PeerSessionLike, body: Uint8Array): void {
    if (l.session !== s || this.phase === 'over') return;
    // right after an interruption the bound is wider: an ICE restart delivers what it held in one burst (open question 17)
    const bound = this.#inGrace(l) ? MAX_QUEUED_MESSAGES * 8 : MAX_QUEUED_MESSAGES;
    if (l.queued >= bound) {
      void this.#violation(l, 'protocol', 'protocol');
      return;
    }
    l.queued++;
    const run = this.#chain.then(() => this.#handle(l, s, body));
    this.#chain = run.then(() => undefined, () => undefined).then(() => {
      l.queued--;
    });
  }

  async #handle(l: MLink, s: PeerSessionLike, body: Uint8Array): Promise<void> {
    if (l.session !== s || this.phase === 'over') return;
    const m = parseMessage(body, moveLimit(meshVariant(this.variant)), this.#start.length);
    if (m === null) return this.#violation(l, 'protocol', 'protocol');
    if (!allowedInPhase(l.sessionPhase, m.type, true)) return this.#violation(l, 'protocol', 'protocol');
    switch (m.type) {
      case 'hello':
        return this.#onHello(l, m);
      case 'sync':
        return this.#onSync(l, s, m);
      case 'ack':
        return this.#onAck(l, m.n);
      case 'help':
        return this.#onHelp(l, m.help);
      case 'linked':
        return this.#onLinked(l);
      case 'move':
        return this.#violation(l, 'protocol', 'protocol'); // no move is played in this build
      case 'resign':
      case 'leave':
        if (!meshAcceptedPly(m.ply, this.#start.length)) return this.#violation(l, 'protocol', 'protocol');
        return this.#coPlayerEnded(l, m.type === 'resign' ? 'resigned' : 'left');
      case 'reject':
        return this.#endGame({ reason: 'desync', detail: 'peer-reported', by: l.seat, cause: m.code, controller: { kind: 'stopped' } });
    }
  }

  async #onHello(l: MLink, m: Extract<GameMessage, { type: 'hello' }>): Promise<void> {
    const v = this.variant;
    // the sender's seat is the seat that this side binds to the link; the player count, the host seat and the AI seat (none) are the game's
    const ok =
      hexOf(m.gameId) === hexOf(this.gameId) && m.players === 3 && m.seat === l.seat && m.hostSeat === this.hostSeat && m.aiSeat === NO_SEAT &&
      m.variant.jump === v.jump && m.variant.rows === v.rows && m.variant.camps === v.camps;
    if (!ok) return this.#violation(l, 'mismatch', 'mismatch');
    if (l.sessionPhase !== 'before-hello') {
      // a copy of the HELLO: no change but its help byte, which counts as a HELP (spec, "Retries without double processing")
      if (this.#copyFlood(l) || this.#helpFlood(l)) return this.#violation(l, 'protocol', 'protocol');
      l.peerHelp = m.help;
      this.#env.emit();
      return;
    }
    l.peerHelp = m.help;
    l.peerFresh = true;
    l.sessionPhase = 'after-hello';
    this.#node = withHello(this.#node, l.seat); // the first HELLO of this link has passed (the flag stays for the game)
    this.#queueHelp(l);
    this.#env.emit();
    this.#sendLinkedWhereDue();
    await this.#maybeStart();
  }

  /** "When the first HELLO of each of its two links has passed, a side sends LINKED once on each open session, and on each later session after the peer's HELLO." */
  #sendLinkedWhereDue(): void {
    if (!canSendLinked(this.#node, this.localSeat)) return;
    for (const l of this.#links) {
      if (!l.session || !l.syncSent || l.sessionPhase === 'before-hello' || l.linkedSent) continue;
      l.linkedSent = true;
      this.#node = withSent(this.#node, l.seat);
      void this.#send(l, l.session, { type: 'linked' });
    }
  }

  async #onLinked(l: MLink): Promise<void> {
    if (l.linkedGot) {
      // a second LINKED on one session is a copy that changes nothing, and counts as one
      if (this.#copyFlood(l)) return this.#violation(l, 'protocol', 'protocol');
      return;
    }
    l.linkedGot = true;
    this.#node = onLinked(this.#node, l.seat);
    await this.#maybeStart();
  }

  /** Rule 9: a side starts when both links have passed a first HELLO and a LINKED has arrived on each. */
  async #maybeStart(): Promise<void> {
    if (this.phase !== 'starting' || !canStart(this.#node, this.localSeat)) return;
    try {
      // a new game starts empty; a continued one starts from exactly the moves of its CHALLENGE, on all three sides
      const options = { seats: this.#seats(), variant: meshVariant(this.variant) };
      if (this.#start.length === 0) await this.#env.controller.newGame(options);
      else await this.#env.controller.loadGame(this.#start, options);
    } catch {
      return this.#localError();
    }
    if (this.#gone()) return;
    if (this.#env.controller.state.error) return this.#localError();
    // the game starts here. Its record belongs to the store step (spec, criterion 32); nothing is written yet.
    this.#held = true;
    this.#node = { ...this.#node, phase: 'started' };
    this.phase = 'started';
    this.#untimer('start');
    for (const l of this.#links) this.#queueHelp(l);
    this.#env.emit();
  }

  async #onSync(l: MLink, s: PeerSessionLike, m: Extract<GameMessage, { type: 'sync' }>): Promise<void> {
    const peer: History = { moves: m.moves, levels: m.levels };
    const local = this.#hist();
    if (l.sessionPhase !== 'after-hello') {
      // a SYNC after the peer's first one on this session: the first one again gets its ACK again; anything else is compared with the history
      if (this.#copyFlood(l)) return this.#violation(l, 'protocol', 'protocol');
      const v = syncCopyVerdict({ first: l.peerSync ?? local, local, incoming: peer, mergedLen: l.mergedLen });
      if (v.kind === 'violation') return this.#violation(l, v.code, v.code);
      if (v.kind === 'ack') await this.#send(l, s, { type: 'ack', n: v.n });
      return;
    }
    // this build holds no move beyond the start position, so an honest SYNC holds exactly the start position
    const rel = relateHistories(local, peer, moveLimit(meshVariant(this.variant)));
    if (rel.kind === 'conflict') return this.#violation(l, 'conflict', 'conflict');
    if (rel.kind !== 'equal') return this.#violation(l, 'protocol', 'protocol');
    l.sessionPhase = 'after-sync';
    l.peerSync = peer;
    l.mergedLen = local.moves.length;
    await this.#send(l, s, { type: 'ack', n: l.mergedLen });
  }

  async #onAck(l: MLink, n: number): Promise<void> {
    const v = ackVerdict({ phase: l.sessionPhase === 'after-sync' ? 'after-sync' : 'playing', n, mergedLen: l.mergedLen, hiAck: l.hiAck, queue: [] });
    switch (v.kind) {
      case 'violation':
      case 'confirmed':
        return this.#violation(l, 'protocol', 'protocol'); // no move of this side waits for an ACK in this build
      case 'copy':
        if (this.#copyFlood(l)) return this.#violation(l, 'protocol', 'protocol');
        return;
      case 'settled':
        l.sessionPhase = 'playing';
        l.hiAck = n;
        this.#untimer(`sync:${l.seat}`);
        this.#linkUp(l);
        this.#queueHelp(l);
        this.#env.emit();
    }
  }

  #copyFlood(l: MLink): boolean {
    return l.copyWin.arrive(this.#env.clock.now(), this.#inGrace(l));
  }

  #helpFlood(l: MLink): boolean {
    return l.helpWin.arrive(this.#env.clock.now(), this.#inGrace(l));
  }

  async #onHelp(l: MLink, help: LevelCode): Promise<void> {
    if (this.#helpFlood(l)) return this.#violation(l, 'protocol', 'protocol');
    l.peerHelp = help;
    this.#env.emit();
  }

  // ---- the help level ----

  #levelInForce(): LevelCode {
    return this.#forcedAi ? 2 : this.#env.guide();
  }

  /** The level in force changed: it goes to every link whose session has passed the peer's HELLO (at most one HELP per link in 1,000 ms; the latest level only). */
  levelChanged(): void {
    if (this.phase === 'over' || this.phase === 'challenging') {
      this.#env.emit();
      return;
    }
    for (const l of this.#links) this.#queueHelp(l);
    this.#env.emit();
  }

  continueFromHere(): void {
    if (this.phase === 'over' || this.phase === 'challenging') return;
    this.#forcedAi = true;
    this.levelChanged();
  }

  #queueHelp(l: MLink): void {
    const s = l.session;
    if (!s || !l.syncSent || l.sessionPhase === 'before-hello' || this.phase === 'over') return;
    if (this.#levelInForce() === l.helpSent) {
      this.#untimer(`help:${l.seat}`);
      return;
    }
    const now = this.#env.clock.now();
    const at = l.helpSentAt === null ? now : l.helpSentAt + HELP_SEND_MS;
    if (at <= now) return this.#sendHelp(l, s);
    this.#timer(`help:${l.seat}`, at - now, () => {
      if (l.session === s && this.phase !== 'over') this.#queueHelp(l);
    });
  }

  #sendHelp(l: MLink, s: PeerSessionLike): void {
    this.#untimer(`help:${l.seat}`);
    const level = this.#levelInForce();
    l.helpSent = level;
    l.helpSentAt = this.#env.clock.now();
    void this.#send(l, s, { type: 'help', help: level });
  }

  // ---- the controller ----

  #seats(): ('human' | 'remote')[] {
    return Array.from({ length: 3 }, (_, i) => (i === this.localSeat ? 'human' : 'remote'));
  }

  /** The history of the game: the start position (this build plays no move), with the level "not recorded" for each move of it. */
  #hist(): History {
    return { moves: [...this.#start], levels: this.#start.map((): StoredLevel => 3) };
  }

  /** The app put another game on the controller: this game ends, and the co-players learn it. */
  onController(): void {
    if (!this.#held || this.phase === 'over') return;
    const s = this.#env.controller.state;
    const seats = this.#seats();
    const holds = s.seats.length === 3 && s.seats.every((x, i) => x === seats[i]) && variantKey(s.variant) === variantKey(meshVariant(this.variant));
    if (!holds) void this.leave();
  }

  // ---- ending ----

  #localError(): Promise<void> {
    return this.#endGame(this.#leaveSpec('local-error'));
  }

  /** The co-player broke a rule: REJECT with the code on its session, END `desync` to both, and the game is over. */
  #violation(l: MLink, code: RejectCode, detail: OverDetail): Promise<void> {
    return this.#endGame({
      reason: 'desync', detail, by: this.localSeat, cause: code, message: { m: { type: 'reject', ply: this.#start.length, code }, only: l },
      end: { kind: 'desync', by: this.localSeat, to: this.#links.map((x) => x.seat) }, controller: { kind: 'stopped' },
    });
  }

  #leaveSpec(reason: 'left' | 'local-error'): MEndSpec {
    return {
      reason, by: this.localSeat, message: { m: { type: 'leave', ply: this.#start.length } }, end: { kind: 'left', by: this.localSeat, to: this.#links.map((x) => x.seat) },
      closeReason: 'player-left', controller: { kind: 'stopped' },
    };
  }

  /** "End game", "Go offline": before the start CANCEL `withdrawn` to both co-players; later LEAVE on every open session and END `left` to both. */
  async leave(): Promise<void> {
    if (this.phase === 'over') return;
    if (this.phase === 'challenging' || this.phase === 'starting') {
      await this.#endGame({ reason: 'not-started', detail: 'cancelled', cancel: [{ reason: 'withdrawn', to: this.contactIds }], controller: null });
      return;
    }
    await this.#endGame(this.#leaveSpec('left'));
  }

  async resign(): Promise<void> {
    if (this.phase !== 'started') throw new Error('no game to resign');
    await this.#endGame({
      reason: 'resigned', by: this.localSeat, message: { m: { type: 'resign', ply: this.#start.length } },
      end: { kind: 'resigned', by: this.localSeat, to: this.#links.map((x) => x.seat) }, controller: { kind: 'resigned', side: this.localSeat },
    });
  }

  /** The start deadline (rule 9): only a side that has sent LINKED on no link gives up; one that has sent on a link waits, and "End game" stays. */
  #deadline(): void {
    if (this.phase !== 'starting' || !canDeadline(this.#node, this.localSeat)) return;
    void this.#endGame({ reason: 'not-started', detail: 'start-failed', cancel: [{ reason: 'start-failed', to: this.contactIds }], controller: null });
  }

  /** Every end of the game passes here. Returns when the messages are handed over. */
  async #endGame(spec: MEndSpec): Promise<void> {
    if (this.phase === 'over') return;
    const c = this.#env.controller;
    const wasStarted = this.#held;
    const sessions = this.#links.map((l) => ({ l, s: l.session, sent: l.syncSent }));
    this.phase = 'over';
    this.#node = { ...this.#node, phase: this.#node.phase === 'starting' ? 'not-started' : 'over' };
    this.#over = { reason: spec.reason, detail: spec.detail ?? null, by: spec.by ?? null, cause: spec.cause ?? null };
    this.#clearTimers();
    for (const l of this.#links) this.#detachSession(l, false);
    this.#releaseNeed?.();
    this.#releaseNeed = null;
    if (spec.controller && wasStarted && !c.state.outcome) {
      try {
        c.end(spec.controller);
      } catch {
        /* the board has an outcome already */
      }
    }
    this.#env.emit();
    const work: Promise<unknown>[] = [];
    for (const { l, s, sent } of sessions) {
      if (!s) continue;
      work.push(
        (async () => {
          if (spec.message && (spec.message.only === undefined || spec.message.only === l) && sent) { // a message before the own HELLO and SYNC would break the order of the session
            try {
              await s.send(encodeMessage(spec.message.m));
            } catch {
              /* the session is gone */
            }
          }
          void s.close(spec.closeReason ?? 'normal').catch(() => undefined);
        })(),
      );
    }
    if (spec.end) {
      const h = this.#hist();
      for (const seat of spec.end.to) {
        work.push(this.#env.sendSignal(this.#linkOfSeat(seat).contactId, {
          type: 'end', gameId: this.gameId, kind: spec.end.kind, by: spec.end.by, moves: [...h.moves], levels: [...h.levels],
        }));
      }
    }
    for (const c of spec.cancel ?? []) for (const to of c.to) work.push(this.#env.sendSignal(to, { type: 'cancel', gameId: this.gameId, reason: c.reason }));
    await Promise.all(work);
    this.#env.emit();
  }

  /** The game stops without an end: nothing is sent. Used when this tab stops running games. */
  silence(): void {
    if (this.phase === 'over') return;
    this.phase = 'over';
    this.#over = { reason: 'left', detail: null, by: this.localSeat, cause: null };
    this.#clearTimers();
    for (const l of this.#links) this.#detachSession(l, true);
    this.#releaseNeed?.();
    this.#releaseNeed = null;
    if (this.#held && !this.#env.controller.state.outcome) {
      try {
        this.#env.controller.end({ kind: 'stopped' });
      } catch {
        /* over already */
      }
    }
  }

  // ---- "Reconnect" and "Rebuild connection" ----

  /** "Reconnect" of the link to a contact, or of every link without a session. */
  reconnect(contactId?: string): void {
    if (this.phase === 'over' || this.phase === 'challenging') return;
    for (const l of this.#links) {
      if (contactId !== undefined && l.contactId !== contactId) continue;
      if (l.session && l.sessionPhase !== 'before-hello' && contactId === undefined) continue;
      this.#demand(l);
    }
  }

  /**
   * "Rebuild connection" (R13) of one link, or of every link: it closes the session; the initiator starts a new attempt at once (over the budget it waits, and
   * `rebuildAt` says when), the other end sends RETRY. The SYNC of the new session settles the state; nothing stored changes.
   */
  rebuild(contactId?: string): void {
    if (this.phase === 'over' || this.phase === 'challenging') return;
    for (const l of this.#links) {
      if (contactId !== undefined && l.contactId !== contactId) continue;
      if (this.phase === 'starting' && !l.initiator && l.lastStartHonouredAt === null && l.session === null) continue; // no START has come yet
      if (l.rebuildAt !== null) continue;
      if (l.initiator) l.rebuildWanted = true;
      if (l.session) {
        this.#closeSession(l, l.session, 'normal');
        this.#linkDown(l, 'lost', true, null);
      }
      if (this.#attemptRunning(l)) continue;
      this.#demand(l);
    }
  }

  relayChoice(choice: 'try-later' | 'direct-once'): void {
    if (this.phase !== 'starting' && this.phase !== 'started') return;
    for (const l of this.#links) l.relayBusy = null;
    if (choice === 'try-later') {
      if (this.phase === 'starting') void this.#endGame({ reason: 'not-started', detail: 'cancelled', cancel: [{ reason: 'start-failed', to: this.contactIds }], controller: null });
      else for (const l of this.#links) l.auto = false;
      this.#env.emit();
      return;
    }
    for (const l of this.#links) {
      l.directOnce = true;
      this.#demand(l);
    }
    this.#env.emit();
  }

  /** The runner's wrapper for a store change that removed one of the contacts: the game cannot go on. */
  contactGone(): Promise<void> {
    return this.leave();
  }

  // ---- the view ----

  #linkStatus(l: MLink): LinkStatus {
    if (!l.session) return 'down';
    return l.sessionPhase === 'playing' ? 'playing' : 'syncing';
  }

  #linkViews(): LinkView[] {
    return this.#links.map((l): LinkView => {
      const status = this.#linkStatus(l);
      return {
        seat: l.seat, contactId: l.contactId, phase: status, session: l.sessionState && l.session ? l.sessionState : null,
        cause: status === 'down' && this.phase === 'started' ? l.cause : null, since: status === 'down' ? l.since : null, auto: l.auto, relayBusy: l.relayBusy,
        path: l.session ? l.path : null, interrupted: l.interrupted, rebuildAt: l.rebuildAt,
      };
    });
  }

  #seatViews(): SeatView[] {
    return Array.from({ length: 3 }, (_, i): SeatView => {
      const seat = i as Seat;
      if (seat === this.localSeat) return { seat, who: 'local', contactId: null, strength: null, help: HELP_NAMES[this.#levelInForce()]!, lastKnown: false };
      const l = this.#linkOfSeat(seat);
      return { seat, who: 'contact', contactId: l.contactId, strength: null, help: l.peerHelp === null ? null : HELP_NAMES[l.peerHelp]!, lastKnown: !l.peerFresh };
    });
  }

  view(): GameView {
    const first = this.#links[0]!;
    const base = {
      contactId: this.role === 'guest' ? this.#linkOfSeat(this.hostSeat).contactId : first.contactId, gameId: this.idText, role: this.role, variant: { ...this.variant }, players: 3 as const,
      localSeat: this.localSeat, hostSeat: this.hostSeat, kind: this.#start.length === 0 ? ('new' as const) : ('continued' as const), startPly: this.#start.length,
      seats: this.#seatViews(), levels: this.#start.map((): StoredLevel => 3), rebuildAt: this.#links.reduce<number | null>((m, l) => (l.rebuildAt === null ? m : m === null ? l.rebuildAt : Math.min(m, l.rebuildAt)), null),
      links: this.#linkViews(),
    };
    switch (this.phase) {
      case 'challenging':
        return { ...base, phase: 'challenging', answerBy: Math.max(...this.#sentAt.values()) + ANSWER_WINDOW_MS };
      case 'over':
        return { ...base, phase: 'over', reason: this.#over!.reason, detail: this.#over!.detail, saved: false, by: this.#over!.by, commonPly: null, cause: this.#over!.cause };
      default: {
        const phase = meshPhase(this.phase === 'started', this.#links.map((l) => this.#linkStatus(l)));
        if (phase === 'starting') return { ...base, phase: 'starting', session: null, relayBusy: this.#links.find((l) => l.relayBusy !== null)?.relayBusy ?? null };
        if (phase === 'syncing') return { ...base, phase: 'syncing' };
        if (phase === 'waiting') {
          const down = this.#links.filter((l) => !l.session).sort((a, b) => (a.since ?? 0) - (b.since ?? 0))[0]!;
          return { ...base, phase: 'waiting-for-opponent', cause: down.cause, since: down.since ?? this.#env.clock.now(), auto: this.#links.some((l) => !l.session && l.auto), relayBusy: down.relayBusy };
        }
        const c = this.#env.controller;
        const path = this.#links[0]!.path;
        return { ...base, phase: 'playing', turn: c.isHumanTurn() ? 'local' : (c.state.sideToMove as Seat), path, interrupted: this.#links.some((l) => l.interrupted), unconfirmed: false };
      }
    }
  }

  /**
   * The offer of rule 6 after a guest declined or did not answer: the same game with the AI on that guest's seat, for `challenge` (a new game ID follows from it, and the
   * guest that accepted must accept again). `null` unless this host's game ended as not-started because of one missing guest.
   */
  aiOffer(strength: number): { variant: OnlineVariant; seats: SeatChoice[]; start: number[] } | null {
    if (this.phase !== 'over' || this.role !== 'host' || this.#over?.reason !== 'not-started' || this.#over.by === null) return null;
    const missing = this.#over.by;
    if (!this.#links.some((l) => l.seat === missing)) return null;
    const seats = Array.from({ length: 3 }, (_, i): SeatChoice => (
      i === this.localSeat ? { kind: 'me' } : i === missing ? { kind: 'ai', strength } : { kind: 'contact', contactId: this.#linkOfSeat(i as Seat).contactId }
    ));
    return { variant: { ...this.variant }, seats, start: [...this.#start] };
  }

  /** The seat of a contact's link, for the runner's dispatch. */
  seatOf(contactId: string): Seat | null {
    return this.#link(contactId)?.seat ?? null;
  }
}
