/**
 * One online game of three people: the invitation of two guests, the sessions of the mesh, and the start by the LINKED rule. The runner holds at most one of
 * these beside its games of two players and with an AI seat; this class takes the signals, sessions and clock that concern the game.
 *
 * Origin: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Invitation with two guests" (rules 1 to 9), "The mesh: links, sessions and attempts",
 * "Phases and the view for three", "A player drops" (the attempts), "Ending a three-player game" (the ends that need no move) and "Rate limits for retries"
 * (the budget of `room.open`); the decisions of the start sit in `mesh-start.ts` (the model's tables) and those of the topology in `mesh.ts`.
 * Rationale: the runner of one link keeps one session, one ACK queue and one peer in every function. A game of three people has two of each, so its state
 * is kept per link here, and all of its work goes through one chain, as the runner's does: signals and messages of all links are handled one at a time.
 * Limits (steps 3a to 3c of the spec, "Stages"): the game starts, plays its moves (the ACK queue per link, the held move, the duplicate rows, the sync window, the merge
 * with two peers, RESIGN and LEAVE from L - 2 to L + 2, the relayed END, the common position after a desync) and ends. Its record (spec, "Storage for three players") is
 * written when the game starts, before each move is sent or acknowledged, after each merge, when `pendingHelp` rises and when the game ends; a game that stops without an end
 * stays `running` and resumes (`resume`): only the links of this side start again (spec, Part E). A tab that is not the leader stops the game without an end (`silence`).
 */
import { base64urlEncode, encodeMoves } from '../../app/game-url';
import { IllegalMoveError } from '../../game/game';
import type { GameController } from '../../game/game';
import type { HelpLevel } from '../../game/hints-policy';
import { moveLimit, variantKey, withCamps, withRows } from '../../game/variant';
import type { Variant } from '../../game/variant';
import type { Bytes, Clock } from '../contract.ts';
import { contactIdsOf } from '../contacts/records.ts';
import type { OnlineGameRecord, StoredEndReason, StoredSeat } from '../contacts/records.ts';
import { encodeLevels } from './levels.ts';
import { encodeMessage, parseMessage } from './codec.ts';
import type { Ids } from './ids.ts';
import {
  ANSWER_WINDOW_MS, AUTO_WINDOW_MS, DEMAND_ATTEMPT_MS, FLOOD_GRACE_MS, FLOOD_MAX, FLOOD_WINDOW_MS, HELP_SEND_MS, HOST_ANSWER_WAIT_MS, MAX_QUEUED_MESSAGES,
  RETRY_MS, START_HONOUR_MS, START_WINDOW_MS, SYNC_WINDOW_MS, UNCONFIRMED_MS, ArrivalWindow, answerCounts,
} from './invitation.ts';
import type { RateStamps, RoomBudget } from './invitation.ts';
import { MESH_GUEST_AUTO_MS, MESH_HOST_AUTO_MS, honoursRetryFrom, honoursStartFrom, linkPlan, meshAcceptedPly, meshPhase, pickAutoLink } from './mesh.ts';
import type { LinkStatus } from './mesh.ts';
import { allowedInPhase, commonPly, commonPrefix, entryVerdict, heldVerdict, meshAckVerdict, meshConfirmedPly, meshMoveVerdict, relateHistories, syncCopyVerdict } from './match.ts';
import type { History, SeatOwners, SessionPhase } from './match.ts';
import { canDeadline, canSendLinked, canStart, freshNode, onCancel, onEnd, onLinked, withHello, withSent } from './mesh-start.ts';
import type { StartNode } from './mesh-start.ts';
import { undoPoint } from './undo.ts';
import { NO_SEAT } from './types.ts';
import type {
  AppSignal, CancelReason, DeclineReason, DesyncCause, EndKind, GameMessage, GameStorePort, GameView, LevelCode, LinkView, OnlineLike, OnlineVariant, OverDetail, OverReason, PeerSessionLike,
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
  /** The store of the games: the record of this game is written here. */
  store: GameStorePort;
  /** The list of the suspended games may have changed (a game ended or stopped). */
  refreshSuspended(): void;
  /** Retention after the write that ended a stored game. */
  sweep(): void;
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
  /** A suspended game that resumes: what its record holds (spec, "Storage for three players"); the game is `started` from its first moment. */
  stored?: { moves: number[]; levels: StoredLevel[]; pendingHelp: LevelCode; createdAt: number };
}

type MPhase = 'challenging' | 'starting' | 'started' | 'over';
type Queueable = Extract<GameMessage, { type: 'move' | 'sync' | 'ack' | 'resign' | 'leave' }>;
/**
 * The messages that an honest peer sends after a SYNC that this side still holds: its copies, its ACK of this side's SYNC, RESIGN and LEAVE. They need the session phase that the SYNC brings,
 * so they wait behind it. A MOVE does not: the peer moves only after this side's ACK of its SYNC, so a MOVE behind a held SYNC meets the phase table and is a violation. HELLO, HELP, LINKED
 * and REJECT never wait.
 */
const isQueueable = (m: GameMessage): m is Queueable => m.type === 'sync' || m.type === 'ack' || m.type === 'resign' || m.type === 'leave';

interface MLink {
  seat: Seat;
  contactId: string;
  label: string;
  /** This side starts the link's sessions (sends START and calls `connect`). */
  initiator: boolean;
  session: PeerSessionLike | null;
  /**
   * The messages of this session that arrived before this side started: they wait in the queue of P5 (at most 8 with the other messages) until the start (rule 9), in the order
   * of their arrival. A MOVE waits; so does a SYNC that holds moves this side lacks, and every later message that depends on the phase that SYNC brings.
   */
  waiting: Queueable[];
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
  /** The plies of the MOVEs sent on this session that wait for an ACK, oldest first ("ACK per link"). */
  ackQ: number[];
  /** The one MOVE of this session that arrived one ply early ("A held move waits"). */
  held: { ply: number; move: number; level: StoredLevel } | null;
  /** Source 3 of the confirmed ply of this co-player: the longest common prefix of a SYNC or END history of it with this side's, in this game. */
  compared: number;
  /** The oldest entry of the ACK queue has waited 10,000 ms. */
  unconfirmed: boolean;
  /** LINKED went out on, and arrived on, this session. */
  linkedSent: boolean;
  linkedGot: boolean;
  /** The time at which the sync window of this session ends, while it runs (15,000 ms from the open session). */
  syncDue: number;
  /** The number of moves in the SYNC that this side handed to this session. */
  sentLen: number;
  /** The sync window is paused (owner decision of 2026-12-15) because this side holds the peer's SYNC until its start: the ms of the window that remain. */
  syncLeft: number | null;
  /** The sync window is paused because this side's SYNC carries moves that the peer's SYNC lacks, so the peer may hold it; a window of 300,000 ms, the longest that a side holds a SYNC, takes its place. */
  syncPeerWait: boolean;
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
  /** END to these co-players, with this kind and seat `by`, and the history of this side, or `history` when the END carries another (`undone`: the position after the take-back). */
  end?: { kind: EndKind; by: number; to: readonly Seat[]; history?: History };
  /** CANCEL to these contacts, each with its reason. */
  cancel?: { reason: CancelReason; to: readonly string[] }[];
  closeReason?: 'normal' | 'player-left';
  controller?: { kind: 'resigned'; side: Seat } | { kind: 'stopped' } | null;
  /** A take-back (`undone`, `opponent-undid`): the length of the history after it (help spec, Part G). */
  undoPly?: number;
}

const HELP_NAMES: readonly HelpLevel[] = ['none', 'targets', 'ai'];
/** Every seat of a game of three people belongs to its own side: the model's `Mesh` with the seats [0, 1, 2]. */
const OWNERS: SeatOwners = [0, 1, 2];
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
  #over: { reason: OverReason; detail: OverDetail | null; by: number | null; cause: DesyncCause | null; undoPly: number | null } | null = null;
  /** The host's challenge: when the later CHALLENGE was handed to the service (the time that the answer window counts from), and who has accepted. */
  #sentAt = 0;
  readonly #accepted = new Set<string>();
  #lastAutoAt: number | null = null;
  #forcedAi = false;
  /** The level of each move of the history, 3 for the moves of the start position. */
  readonly #levels: StoredLevel[];
  /** The highest help level since the last local move (spec, "The level of a move"); stored with the game. */
  #pendingHelp: LevelCode = 0;
  // the store: the record exists from the start of the game; `#confirmed` is what the store holds, for a controller that holds another game
  #stored = false;
  #createdAt = 0;
  #confirmed: { moves: number[]; levels: StoredLevel[] } | null = null;
  /** False when the write that ended the game hit the quota: the game is over and not saved. */
  #saved = true;
  /** The history at the end, for the common position after a desync. */
  #finalMoves: number[] | null = null;
  /** The seat of the link on which this side found the violation that ended the game, or `null`. */
  #faulty: Seat | null = null;
  /** The merge in progress is the merge of the history of an END. */
  #fromEnd = false;
  readonly #opened = new WeakSet<PeerSessionLike>();
  /** Whether every session attached to any link was relay-only; null before the first one. */
  #relayOnly: boolean | null = null;

  constructor(env: MeshEnv, p: MeshParams, phase: 'challenging' | 'starting' | 'started') {
    this.#env = env;
    this.gameId = p.gameId;
    this.idText = base64urlEncode(p.gameId);
    this.role = p.role;
    this.variant = { ...p.variant };
    this.hostSeat = p.hostSeat;
    this.localSeat = p.localSeat;
    this.#start = [...p.start];
    this.#levels = p.stored ? [...p.stored.levels] : this.#start.map((): StoredLevel => 3);
    if (p.stored) {
      // a game that resumes: it has started, and its record holds the history; the window of the next local move starts now, with the stored value (spec, "The level of a move")
      this.#stored = true;
      this.#relayOnly = false; // kept in memory only: a session before the reload may have sent an address (`GameView.relayOnly`)
      this.#createdAt = p.stored.createdAt;
      this.#confirmed = { moves: [...p.stored.moves], levels: [...p.stored.levels] };
      this.#pendingHelp = Math.max(p.stored.pendingHelp, this.#levelInForce()) as LevelCode;
      this.#node = { phase: 'started', hello: [true, true, true], sent: [false, false, false], got: [true, true, true] };
    }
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
      peerSync: null, mergedLen: 0, hiAck: 0, ackQ: [], held: null, waiting: [], compared: 0, unconfirmed: false, linkedSent: false, linkedGot: false, syncDue: 0, sentLen: 0, syncLeft: null, syncPeerWait: false, cause: 'lost', since: null, auto: true, relayBusy: null, directOnce: false,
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
    this.#sentAt = now; // provisional, until the service has handed the CHALLENGE over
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
      this.#sentAt = at;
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
    this.#over = { reason: 'not-started', detail: 'cancelled', by: null, cause: null, undoPly: null };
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
      if (!answerCounts(this.#sentAt, now)) return;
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
    if (!answerCounts(this.#sentAt, this.#env.clock.now())) return;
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

  /**
   * Applies the effect of a CANCEL, END, LEAVE or RESIGN of co-player `l` on a game that is `starting` or `started` (the model's `OnRecv`). The other co-player gets an END
   * with the same kind and the seat `by` of whoever ended the game: `l` itself for a message of its session, the `by` of a received END for a relayed one.
   */
  #coPlayerEnded(l: MLink, kind: 'cancel' | 'left' | 'resigned' | 'desync' | 'undone', by: number = l.seat, undone?: History): void {
    const after = kind === 'cancel' ? onCancel(this.#node) : onEnd(this.#node);
    this.#node = after;
    if (after.phase === 'not-started') {
      void this.#endGame({ reason: 'not-started', detail: 'opponent-cancelled', by: l.seat, controller: null });
      return;
    }
    if (after.phase !== 'over') return;
    const other = this.#links.find((x) => x !== l)!;
    const end = { by, to: [other.seat] as readonly Seat[] };
    if (kind === 'resigned') void this.#endGame({ reason: 'opponent-resigned', by, end: { kind: 'resigned', ...end }, controller: { kind: 'resigned', side: by as Seat } });
    else if (kind === 'desync') void this.#endGame({ reason: 'desync', detail: 'peer-reported', by, cause: null, end: { kind: 'desync', ...end }, controller: { kind: 'stopped' } });
    // the relay of a take-back keeps the END's own history: it names the position after the take-back (help spec, Part G, "What a receiver does", rule 4)
    else if (kind === 'undone') void this.#endGame({ reason: 'opponent-undid', by, undoPly: undone!.moves.length, end: { kind: 'undone', ...end, history: undone! }, controller: { kind: 'stopped' } });
    else void this.#endGame({ reason: 'opponent-left', by, end: { kind: 'left', ...end }, controller: { kind: 'stopped' } });
  }

  /**
   * An END of a co-player (app signal). A live game merges its history, then ends for all three with the kind and `by` of the END, and relays it to the other co-player
   * unchanged ("END to all"). After a `desync`, the history of a later END still raises that co-player's confirmed ply and changes nothing else.
   */
  async onEnd(contactId: string, e: Extract<AppSignal, { type: 'end' }>): Promise<void> {
    const l = this.#link(contactId);
    if (!l || this.phase === 'challenging') return;
    if (e.moves.length > moveLimit(meshVariant(this.variant)) || e.levels.some((x, i) => x === 3 && i >= this.#start.length)) return;
    if (e.by !== NO_SEAT && e.by >= 3) return; // defensive: `parseSignal` drops such an END before it gets here (a mutant of this line survives by that)
    // help spec, Part G, "What a receiver does", rule 1: an END `undone` names a co-player that took back after a move of its own: not this side, a point at or after the start position, and
    // the seat on turn there is `by` (`parseSignal` drops `by` 0xFF with this kind)
    if (e.kind === 'undone' && (e.by === this.localSeat || e.moves.length < this.#start.length || e.moves.length % 3 !== e.by)) return;
    if (this.phase === 'over') {
      // spec, "Confirmed ply and common position": the END after the end only raises the sender's confirmed ply
      if (this.#over?.reason === 'desync' && this.#finalMoves !== null) {
        const local: History = { moves: this.#finalMoves, levels: this.#levels.slice(0, this.#finalMoves.length) };
        const common = commonPrefix(local, { moves: e.moves, levels: e.levels });
        if (common > l.compared) {
          l.compared = common;
          this.#env.emit();
        }
      }
      return;
    }
    if (this.phase === 'starting') {
      this.#coPlayerEnded(l, 'cancel');
      return;
    }
    await this.#serial(async () => {
      if (this.phase === 'over') return;
      this.#fromEnd = true;
      const merged = await this.#merge(l, { moves: e.moves, levels: e.levels });
      this.#fromEnd = false;
      if (merged !== 'ok' || this.#gone()) return;
      if (e.kind === 'finished') {
        // "END to all": the END goes on to the other co-player with the kind and the `by` that it came with, so that every side reaches `over` without a session to the sender
        if (this.#boardOver()) return this.#endGame({ reason: 'board', end: { kind: 'finished', by: e.by, to: this.#links.filter((x) => x !== l).map((x) => x.seat) }, controller: null });
        return this.#endGame({ reason: 'desync', detail: 'rules', cause: 'rules', by: null, controller: { kind: 'stopped' } });
      }
      this.#coPlayerEnded(l, e.kind, e.by, { moves: e.moves, levels: e.levels });
    });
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
    this.#honourWhenFree(l, sessionId);
  }

  /**
   * The `room.open` of the new session counts against the budget of this side: a START over it is honoured when a slot is free, not dropped. The slot is checked again when the
   * timer fires, because another link may have taken it meanwhile; a START that waits again is still the latest one of its link.
   */
  #honourWhenFree(l: MLink, sessionId: Bytes): void {
    const now = this.#env.clock.now();
    const slot = this.#env.budget.slotAt(now);
    if (slot > now) {
      l.pendingStartSession = sessionId; // the latest START that waits is the one that counts
      this.#timer(`start-budget:${l.seat}`, slot - now, () => {
        const sid = l.pendingStartSession;
        l.pendingStartSession = null;
        if (sid && this.phase !== 'over') this.#honourWhenFree(l, sid);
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

  /**
   * A responder session of a co-player. The expected one (the session ID of a START that this side honoured) is attached. Any other session of a co-player is the winner of a
   * glare on a link that this side starts (P4 hands over a session that this side did not announce only then, "Glare on the guest link"): a link without a live session adopts
   * it, and any other one closes it. P4 allows one session per contact, so a session that nothing uses would block every later attempt on the link.
   */
  onIncomingSession(s: PeerSessionLike): boolean {
    const l = this.#link(s.contactId);
    if (!l || this.phase === 'over' || this.phase === 'challenging') return false;
    if (hexOf(s.sessionId) === l.expected) {
      l.expected = null;
      this.#attach(l, s);
      return true;
    }
    const kind = l.session?.state().kind;
    if (l.initiator && (l.session === null || kind === 'closed' || kind === 'failed')) this.#attach(l, s);
    else void s.close('normal').catch(() => undefined);
    return true;
  }

  // ---- sessions ----

  #attach(l: MLink, s: PeerSessionLike): void {
    this.#detachSession(l, false);
    l.session = s;
    this.#relayOnly = s.relayOnly && this.#relayOnly !== false;
    l.sessionPhase = 'before-hello';
    // a new session starts with a fresh state: nothing was accepted or received yet (`Fresh` of Node.dfy)
    l.hiAck = 0;
    l.peerSync = null;
    l.mergedLen = 0;
    l.ackQ = [];
    l.held = null;
    l.unconfirmed = false;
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
    l.ackQ = []; // a MOVE that waited for an ACK is settled by the SYNC of the next session
    l.held = null; // a held MOVE waits at most until the end of its session
    l.waiting = []; // so does a MOVE that waits for the start: the SYNC of the next session brings it again
    l.unconfirmed = false;
    l.syncLeft = null;
    l.syncPeerWait = false;
    this.#untimer(`unconfirmed:${l.seat}`);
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
    l.syncDue = this.#env.clock.now() + SYNC_WINDOW_MS;
    this.#timer(`sync:${l.seat}`, SYNC_WINDOW_MS, () => this.#syncExpired(l, s));
    this.#env.emit();
    // In the chain of the game: HELLO and SYNC are handed over back to back, and no answer to the peer's HELLO or SYNC goes before the own SYNC (P4 orders the
    // records by call order, and `send` resolves only after the record is sealed).
    void this.#serial(async () => {
      if (this.phase === 'over' || l.session !== s) return;
      const h = this.#hist();
      l.syncSent = true;
      l.sentLen = h.moves.length;
      const help = this.#levelInForce();
      l.helpSent = help;
      l.helpSentAt = this.#env.clock.now(); // the HELLO carries the level and counts as the first HELP of the session
      void this.#send(l, s, { type: 'hello', gameId: this.gameId, players: 3, seat: this.localSeat, hostSeat: this.hostSeat, aiSeat: NO_SEAT, variant: this.variant, help });
      void this.#send(l, s, { type: 'sync', moves: [...h.moves], levels: [...h.levels] });
    }).catch(() => undefined);
  }

  /** The sync window of a session ran out before the peer's ACK: the session ends, the link waits. */
  #syncExpired(l: MLink, s: PeerSessionLike): void {
    if (l.session !== s || l.sessionPhase === 'playing') return;
    this.#closeSession(l, s, 'normal');
    this.#linkDown(l, 'lost', true, null);
  }

  /** This side holds the peer's SYNC until its start (rule 9): the sync window of the link stands still, with what is left of it. */
  #holdSync(l: MLink): void {
    l.syncLeft = l.syncDue - this.#env.clock.now();
    this.#untimer(`sync:${l.seat}`);
    this.#env.emit();
  }

  /**
   * The peer's SYNC is merged and this side's SYNC carries moves that it lacks: a peer that has not started holds it until its start (rule 9) and cannot say so. The window of 15,000 ms
   * gives way to the start window, the longest that a side holds a SYNC.
   */
  #waitForPeerStart(l: MLink, s: PeerSessionLike): void {
    l.syncPeerWait = true;
    this.#timer(`sync:${l.seat}`, START_WINDOW_MS, () => this.#syncExpired(l, s));
    this.#env.emit();
  }

  /** This side started and handled the SYNC that it held: the window runs on with the time that was left. A link that plays by now has no pause to end: `syncLeft` is only set while the held SYNC waits. */
  #resumeSync(l: MLink, s: PeerSessionLike): void {
    const left = l.syncLeft;
    if (left === null) return;
    l.syncLeft = null;
    this.#timer(`sync:${l.seat}`, left, () => this.#syncExpired(l, s));
    this.#env.emit();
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
    // the budget of this side: at most 4 `room.open` in 60,000 ms over all links; an attempt over it waits for a free slot instead of failing the session. The slot is taken
    // here, before the first `await`: another link that checks in the same turn must see it gone.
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
    this.#env.budget.spend(now);
    let opened = false;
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
      opened = true;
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
      if (!opened) this.#env.budget.refund(now); // no START went out, so no `room.open` follows: the slot is free again
      // an attempt that got no session leaves the link waiting: it keeps its cause, and the automatic attempts and their 600,000 ms count from the first failure
      if (!this.#gone() && l.session === null) this.#linkDown(l, l.cause, l.auto, l.relayBusy);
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
    if (l.queued + l.waiting.length >= bound) {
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
    // rule 9: while a SYNC with moves waits for the start (`waiting` holds messages only while this side is `starting`), the messages that follow it wait behind it, so that the session goes through its phases in the order of the messages
    if (l.waiting.some((w) => w.type === 'sync') && isQueueable(m)) {
      l.waiting.push(m);
      return;
    }
    return this.#dispatch(l, s, m);
  }

  /** One message of a session by its phase; the same path for a message that arrives and for one that waited for the start. */
  async #dispatch(l: MLink, s: PeerSessionLike, m: GameMessage): Promise<void> {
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
        // rule 9: until this side has started, a MOVE of a session that plays waits in the queue; it is neither applied nor acknowledged early
        if (this.phase === 'starting') {
          l.waiting.push(m);
          return;
        }
        return this.#onMove(l, s, m);
      case 'resign':
      case 'leave':
        if (!meshAcceptedPly(m.ply, this.#levels.length)) return this.#violation(l, 'protocol', 'protocol');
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
    // the game starts here (rule 9), and its record is written before anything of it is played: a game that did not start leaves none. The window of the first local move starts now.
    this.#held = true;
    this.#createdAt = this.#env.clock.now();
    this.#pendingHelp = Math.max(this.#pendingHelp, this.#levelInForce()) as LevelCode;
    this.#stored = true;
    const w = await this.#persist('running');
    if (this.#gone()) return;
    if (w !== 'ok') return this.#localError();
    this.#node = { ...this.#node, phase: 'started' };
    this.phase = 'started';
    this.#untimer('start');
    for (const l of this.#links) this.#queueHelp(l);
    this.#env.emit();
    await this.#releaseWaiting();
  }

  /** The messages that waited for the start (rule 9), link by link and in the order of their arrival; a session that ended meanwhile took its MOVEs with it. */
  async #releaseWaiting(): Promise<void> {
    for (const l of this.#links) {
      const s = l.session;
      for (const m of l.waiting.splice(0)) {
        // defensive: the game ends or the session changes only in the chain or by a START, and a message that is handled on such a session changes nothing (a mutant of either operand survives by that)
        if (!s || l.session !== s || this.phase !== 'started') break;
        await this.#dispatch(l, s, m);
      }
      if (s) this.#resumeSync(l, s);
    }
  }

  async #onSync(l: MLink, s: PeerSessionLike, m: Extract<GameMessage, { type: 'sync' }>): Promise<void> {
    const peer: History = { moves: m.moves, levels: m.levels };
    const local = this.#hist();
    if (l.sessionPhase !== 'after-hello') {
      // a SYNC after the peer's first one on this session: the first one again gets its ACK again; anything else is compared with the history
      if (this.#copyFlood(l)) return this.#violation(l, 'protocol', 'protocol');
      l.compared = Math.max(l.compared, commonPrefix(local, peer));
      const v = syncCopyVerdict({ first: l.peerSync ?? local, local, incoming: peer, mergedLen: l.mergedLen });
      if (v.kind === 'violation') return this.#violation(l, v.code, v.code);
      if (v.kind === 'ack') await this.#send(l, s, { type: 'ack', n: v.n });
      return;
    }
    // rule 9: nothing is applied before this side has started (the controller holds no game yet); a SYNC with moves that this side lacks waits like a MOVE
    if (this.phase === 'starting' && relateHistories(local, peer, moveLimit(meshVariant(this.variant))).kind === 'peer-ahead') {
      l.waiting.push(m);
      this.#holdSync(l);
      return;
    }
    if ((await this.#merge(l, peer)) !== 'ok' || l.session !== s || this.phase === 'over') return;
    l.sessionPhase = 'after-sync';
    l.peerSync = peer;
    if (l.sentLen > peer.moves.length) this.#waitForPeerStart(l, s);
    l.mergedLen = this.#levels.length; // counted before a held MOVE that the merge releases (finding F9)
    await this.#send(l, s, { type: 'ack', n: l.mergedLen });
    await this.#releaseHeld();
    if (this.#boardOver() && this.phase === 'started') await this.#finishBoard();
  }

  /**
   * Merges the history of a SYNC or END of the co-player on `l` into the controller (spec, "Merge with two peers"). Each added move names its seat, and the owner's own
   * seat, a level of the AI seat that is not `ai` and an illegal move are conflicts. A conflict, or a history over the move limit, ends the game here.
   */
  async #merge(l: MLink, peer: History): Promise<'ok' | 'ended'> {
    const c = this.#env.controller;
    const rel = relateHistories(this.#hist(), peer, moveLimit(meshVariant(this.variant)));
    // defensive: the codec refuses a SYNC over the move limit and `onEnd` drops an END over it, so no caller reaches this row (a mutant of it survives by that)
    if (rel.kind === 'too-long') {
      await this.#violation(l, 'protocol', 'protocol');
      return 'ended';
    }
    l.compared = Math.max(l.compared, rel.common); // source 3 of the confirmed ply: what this comparison showed the co-player to hold
    if (rel.kind === 'conflict') {
      await this.#violation(l, 'conflict', 'conflict');
      return 'ended';
    }
    if (rel.kind === 'peer-ahead') {
      for (const [i, move] of rel.extension.moves.entries()) {
        const ply = c.state.history.length;
        const verdict = entryVerdict({ ply, level: rel.extension.levels[i]!, owner: OWNERS, me: this.localSeat, aiSeat: NO_SEAT });
        if (verdict !== 'ok') {
          await this.#violation(l, verdict, verdict);
          return 'ended';
        }
        try {
          await c.play(move, { remote: (ply % 3) as Seat });
        } catch (e) {
          if (e instanceof IllegalMoveError) await this.#violation(l, 'conflict', 'conflict');
          else await this.#localError();
          return 'ended';
        }
        if (c.state.error) {
          await this.#localError();
          return 'ended';
        }
        if (this.phase === 'over') return 'ended';
        this.#levels.push(rel.extension.levels[i]!);
      }
      // what the merge added is stored before the SYNC is acknowledged
      if ((await this.#store()) !== 'ok') return 'ended';
    }
    return 'ok';
  }

  async #onAck(l: MLink, n: number): Promise<void> {
    const v = meshAckVerdict({
      phase: l.sessionPhase === 'after-sync' ? 'after-sync' : 'playing', n, mergedLen: l.mergedLen, hiAck: l.hiAck, queue: l.ackQ, owner: OWNERS, me: this.localSeat, peer: l.seat,
    });
    switch (v.kind) {
      case 'violation':
        return this.#violation(l, 'protocol', 'protocol');
      case 'close': {
        // a wrong ACK in the sync window ends the session, not the game; the SYNC of the next session compares the histories (finding F7)
        const s = l.session;
        if (s) this.#closeSession(l, s, 'normal');
        this.#linkDown(l, 'lost', true, null);
        return;
      }
      case 'copy':
        if (this.#copyFlood(l)) return this.#violation(l, 'protocol', 'protocol');
        return;
      case 'confirmed':
        l.ackQ.shift();
        l.hiAck = Math.max(l.hiAck, n);
        if (l.ackQ.length === 0) {
          l.unconfirmed = false;
          this.#untimer(`unconfirmed:${l.seat}`);
        } else this.#armUnconfirmed(l);
        this.#env.emit();
        return;
      case 'settled':
        l.sessionPhase = 'playing';
        l.hiAck = n;
        l.ackQ = []; // the peer's ACK of this side's SYNC settles every move before n
        this.#untimer(`sync:${l.seat}`);
        this.#linkUp(l);
        this.#queueHelp(l);
        this.#env.emit();
    }
  }

  /** The oldest entry of the ACK queue of a link has waited 10,000 ms: that co-player's ACK is late ("unconfirmed" per co-player). */
  #armUnconfirmed(l: MLink): void {
    this.#timer(`unconfirmed:${l.seat}`, UNCONFIRMED_MS, () => {
      if (l.ackQ.length > 0 && l.session) {
        l.unconfirmed = true;
        this.#env.emit();
      }
    });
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
  levelChanged(): Promise<void> {
    if (this.phase === 'over' || this.phase === 'challenging') {
      this.#env.emit();
      return Promise.resolve();
    }
    // the window of the next local move: the highest level in force since the previous one, so a switch back before the move does not hide it (spec, "The level of a move")
    const before = this.#pendingHelp;
    this.#pendingHelp = Math.max(this.#pendingHelp, this.#levelInForce()) as LevelCode;
    for (const l of this.#links) this.#queueHelp(l);
    this.#env.emit();
    // a raise is stored before the caller goes on: engine output may appear only after it
    if (this.#pendingHelp === before || !this.#stored) return Promise.resolve();
    return this.#serial(async () => {
      if (this.phase !== 'over') await this.#store();
    });
  }

  continueFromHere(): Promise<void> {
    if (this.phase === 'over' || this.phase === 'challenging') return Promise.resolve();
    this.#forcedAi = true;
    return this.levelChanged();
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

  // ---- moves ----

  /** The phase that follows from the link phases ("Phases and the view for three"). */
  #gamePhase(): ReturnType<typeof meshPhase> {
    return meshPhase(this.phase === 'started', this.#links.map((l) => this.#linkStatus(l)));
  }

  /**
   * The local player's move. It goes to every link whose session is `playing` as one MOVE with the ply and the level of the move, and waits in the ACK queue of that link;
   * a link without a session gets it with the SYNC of its next session. Allowed while the game plays or waits and the local seat is on turn, never between this side's
   * SYNC and the peer's ACK.
   */
  async playLocal(move: number): Promise<void> {
    const ok = (): boolean => this.phase === 'started' && this.#held && (this.#gamePhase() === 'playing' || this.#gamePhase() === 'waiting');
    if (!ok()) throw new Error('no game to move in');
    return this.#serial(async () => {
      if (!ok()) throw new Error('no game to move in');
      const c = this.#env.controller;
      // the level of the move: the highest level in force since the previous local move (spec, "The level of a move")
      const level = Math.max(this.#pendingHelp, this.#levelInForce()) as LevelCode;
      await c.play(move); // IllegalMoveError and a wrong turn reject here and change nothing
      if (c.state.error) return this.#localError();
      if (this.phase === 'over') return;
      const ply = c.state.history.length - 1;
      this.#levels.push(level);
      // the window of the next move starts with the level in force right after this one, not with `none`; "Continue from here" ends with the move
      this.#forcedAi = false;
      this.#pendingHelp = this.#levelInForce();
      if ((await this.#store()) !== 'ok') return; // the move is stored before it is sent
      for (const l of this.#links) await this.#sendOwnMove(l, ply, move, level);
      for (const l of this.#links) this.#queueHelp(l); // the level in force may have fallen back with the move
      // no held MOVE can wait here: a MOVE is held only while the seat of the next ply is the third side's, and this side's seat was on turn
      if (this.#boardOver() && this.phase === 'started') await this.#finishBoard();
      this.#env.emit();
    });
  }

  /** One MOVE on a link whose session plays; it waits in the ACK queue unless the move ended the board. */
  async #sendOwnMove(l: MLink, ply: number, move: number, level: LevelCode): Promise<void> {
    const s = l.session;
    if (!s || this.#linkStatus(l) !== 'playing') return; // a link that waits gets the move with the SYNC of its next session; every link with an open session plays, because the game plays or waits
    await this.#send(l, s, { type: 'move', ply, move, help: level });
    if (this.#boardOver()) return;
    l.ackQ.push(ply);
    if (l.ackQ.length === 1) this.#armUnconfirmed(l);
  }

  /** A MOVE of a co-player: the first matching row of the table of "Moves and ACKs with two peers" (`meshMoveVerdict`) decides. */
  async #onMove(l: MLink, s: PeerSessionLike, m: Extract<GameMessage, { type: 'move' }>): Promise<void> {
    const v = meshMoveVerdict({ ply: m.ply, move: m.move, level: m.help, local: this.#hist(), owner: OWNERS, me: this.localSeat, peer: l.seat, held: l.held });
    switch (v.kind) {
      case 'reject':
        return this.#violation(l, v.code, v.detail);
      case 'copy':
        // a ply that this side has, from its owner: the same ACK again, nothing else changes (R13)
        if (this.#copyFlood(l)) return this.#violation(l, 'protocol', 'protocol');
        await this.#send(l, s, { type: 'ack', n: v.ack });
        return;
      case 'held-copy':
        if (this.#copyFlood(l)) return this.#violation(l, 'protocol', 'protocol');
        return;
      case 'hold':
        l.held = { ply: m.ply, move: m.move, level: m.help };
        return;
      case 'apply':
        if ((await this.#applyRemote(l, s, m.move, m.help)) === 'ok') {
          await this.#releaseHeld();
          if (this.#boardOver() && this.phase === 'started') await this.#finishBoard();
          this.#env.emit();
        }
    }
  }

  /** Plays the move of the seat bound to `l` on the controller, stores its level and acknowledges it with the new length. */
  async #applyRemote(l: MLink, s: PeerSessionLike, move: number, level: StoredLevel): Promise<'ok' | 'ended'> {
    const c = this.#env.controller;
    try {
      await c.play(move, { remote: l.seat });
    } catch (e) {
      await (e instanceof IllegalMoveError ? this.#violation(l, 'illegal-move', 'illegal-move') : this.#localError());
      return 'ended';
    }
    if (c.state.error) {
      await this.#localError();
      return 'ended';
    }
    if (this.phase === 'over') return 'ended';
    this.#levels.push(level);
    if ((await this.#store()) !== 'ok') return 'ended'; // the move is stored before it is acknowledged
    await this.#send(l, s, { type: 'ack', n: c.state.history.length });
    return 'ok';
  }

  /**
   * The held MOVE, after this side's history grew by a MOVE, a local move or a merge (`heldVerdict`, `Release` of Node.dfy): a ply below the length is compared like a
   * duplicate, the ply at the length is applied, and one ahead stays held. Each release sends its one ACK on the link that held it.
   */
  async #releaseHeld(): Promise<void> {
    for (let again = true; again && this.phase === 'started'; ) {
      again = false;
      for (const l of this.#links) {
        const held = l.held;
        const s = l.session;
        if (!held || !s) continue;
        const v = heldVerdict({ held, local: this.#hist(), owner: OWNERS, peer: l.seat });
        // defensive: a MOVE is held only while the next ply is the third side's, and the merge or MOVE that brings that ply makes the held ply equal to the length at once
        if (v.kind === 'keep') continue;
        l.held = null;
        if (v.kind === 'reject') return this.#violation(l, v.code, v.detail);
        if (v.kind === 'ack') await this.#send(l, s, { type: 'ack', n: v.n });
        else if ((await this.#applyRemote(l, s, held.move, held.level)) !== 'ok') return;
        again = true;
      }
    }
  }

  /** The board reports an outcome after a MOVE of this side or a co-player's MOVE: END `finished` to both co-players (also after a final MOVE or its ACK). */
  #finishBoard(): Promise<void> {
    return this.#endGame({ reason: 'board', end: { kind: 'finished', by: NO_SEAT, to: this.#links.map((x) => x.seat) }, controller: null });
  }

  // ---- the controller ----

  #seats(): ('human' | 'remote')[] {
    return Array.from({ length: 3 }, (_, i) => (i === this.localSeat ? 'human' : 'remote'));
  }

  /** The history of the game with one level per move: "not recorded" (3) for the moves of the start position. */
  #hist(): History {
    // a controller that holds another game never gives the moves of this one: the store's copy does
    const moves = this.#holds() ? [...this.#env.controller.state.history] : [...(this.#confirmed?.moves ?? this.#start)];
    return { moves, levels: this.#levels.slice(0, moves.length) };
  }

  /** The controller holds this game: it was put there at the start or the resume, and its seats and variant are still those of the game. */
  #holds(): boolean {
    if (!this.#held) return false;
    const s = this.#env.controller.state;
    const seats = this.#seats();
    return s.seats.length === 3 && s.seats.every((x, i) => x === seats[i]) && variantKey(s.variant) === variantKey(meshVariant(this.variant));
  }

  // ---- the store ----

  /** The history that the record holds: the controller's while it holds this game, else what the store has. `null` when there is none, or when the levels do not match the moves. */
  #snapshot(): { moves: number[]; levels: StoredLevel[] } | null {
    if (this.#holds()) {
      const moves = [...this.#env.controller.state.history];
      // one level per move: a history and its levels that differ in length are a bug of this side, never written
      return this.#levels.length === moves.length ? { moves, levels: [...this.#levels] } : null;
    }
    return this.#confirmed === null ? null : { moves: [...this.#confirmed.moves], levels: [...this.#confirmed.levels] };
  }

  /**
   * Writes the record of this game as it stands: every seat, the history with its levels, `pendingHelp`. `failed`: the store threw or hit the quota while the game runs;
   * `refused`: it holds another running game or a changed one. A quota on the ending write leaves the game over and unsaved.
   */
  async #persist(status: 'running' | 'over', end: OnlineGameRecord['end'] = null): Promise<'ok' | 'refused' | 'failed'> {
    const h = this.#snapshot();
    if (h === null) return 'refused';
    const seats = Array.from({ length: 3 }, (_, i): StoredSeat => {
      if (i === this.localSeat) return { kind: 'local' };
      const l = this.#linkOfSeat(i as Seat);
      return { kind: 'contact', contactId: l.contactId, label: l.label };
    });
    const record: OnlineGameRecord = {
      id: this.idText, role: this.role, players: 3, hostSeat: this.hostSeat, seats, contactIds: contactIdsOf(seats), variant: { ...this.variant },
      kind: this.#start.length === 0 ? 'new' : 'continued', startPly: this.#start.length, moves: encodeMoves(h.moves), help: encodeLevels(h.levels),
      pendingHelp: this.#pendingHelp, status, end, createdAt: this.#createdAt, updatedAt: this.#env.clock.now(),
    };
    try {
      const r = await this.#env.store.putGame(record);
      if (r === 'quota') {
        if (status === 'over') {
          this.#saved = false;
          return 'ok';
        }
        return 'failed';
      }
      if (r !== 'stored') return 'refused';
      this.#confirmed = h;
      return 'ok';
    } catch {
      return 'failed';
    }
  }

  /** Writes the running record after a change and acts on the answer: a store that fails ends the game as `local-error`, one that refuses stops it (the record stays `running`). */
  async #store(): Promise<'ok' | 'ended'> {
    if (!this.#stored) return 'ok';
    const w = await this.#persist('running');
    if (this.phase === 'over') return 'ended';
    if (w === 'failed') {
      await this.#localError();
      return 'ended';
    }
    if (w === 'refused') {
      this.#stop();
      return 'ended';
    }
    return 'ok';
  }

  /** The game stops and stays `running` in the store: a suspended game. */
  #stop(): void {
    if (this.phase === 'over') return;
    this.silence();
    this.#env.refreshSuspended();
    this.#env.emit();
  }

  #boardOver(): boolean {
    const o = this.#env.controller.state.outcome;
    return o !== null && o.kind !== 'resigned' && o.kind !== 'stopped';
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
    // the seat of the link on which this side found the violation is the one that the restart offer preselects for the AI; a conflict found in the history of an END
    // is learned from that END and preselects none (spec, "Restarting a desynced game")
    if (this.phase !== 'over' && !this.#fromEnd) this.#faulty = l.seat;
    return this.#endGame({
      reason: 'desync', detail, by: this.localSeat, cause: code, message: { m: { type: 'reject', ply: this.#levels.length, code }, only: l },
      end: { kind: 'desync', by: this.localSeat, to: this.#links.map((x) => x.seat) }, controller: { kind: 'stopped' },
    });
  }

  #leaveSpec(reason: 'left' | 'local-error'): MEndSpec {
    return {
      reason, by: this.localSeat, message: { m: { type: 'leave', ply: this.#levels.length } }, end: { kind: 'left', by: this.localSeat, to: this.#links.map((x) => x.seat) },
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

  /**
   * The take-back (R15; help spec, Part G): END `undone` with the first k moves goes to both co-players, no RESIGN and no LEAVE, the record is stored as `undone` with its whole history, and the
   * board shows the position after the take-back. Resolves when the ENDs are handed over (the runner races it with 1,000 ms, as for `leave()`).
   */
  async undo(): Promise<'ended' | 'not-allowed'> {
    if (this.#undoPoint() === null) return 'not-allowed';
    return this.#serial(async () => {
      const k = this.#undoPoint(); // the game may have changed while this call waited
      if (k === null) return 'not-allowed' as const;
      const h = this.#hist();
      await this.#endGame({
        reason: 'undone', by: this.localSeat, undoPly: k,
        end: { kind: 'undone', by: this.localSeat, to: this.#links.map((x) => x.seat), history: { moves: h.moves.slice(0, k), levels: h.levels.slice(0, k) } }, controller: null,
      });
      await this.#showPosition(h.moves.slice(0, k));
      return 'ended' as const;
    });
  }

  /** Where Undo takes the game back to: `null` before the game has started, after it, and before the first own move at or after the start ply. */
  #undoPoint(): number | null {
    if (this.phase !== 'started') return null;
    return undoPoint({ players: 3, localSeat: this.localSeat, startPly: this.#start.length, length: this.#hist().moves.length });
  }

  /** The board of a game that a take-back ended shows the position after it and takes no move; the stored record keeps the whole history. */
  async #showPosition(moves: readonly number[]): Promise<void> {
    const c = this.#env.controller;
    if (!this.#holds()) return;
    try {
      await c.loadGame([...moves], { seats: this.#seats(), variant: meshVariant(this.variant) });
      if (!c.state.outcome) c.end({ kind: 'stopped' });
    } catch {
      /* the controller keeps the position that it had; the game is over and takes no move anyway */
    }
  }

  async resign(): Promise<void> {
    if (this.phase !== 'started') throw new Error('no game to resign');
    await this.#endGame({
      reason: 'resigned', by: this.localSeat, message: { m: { type: 'resign', ply: this.#levels.length } },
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
    const wasStored = this.#stored;
    const sessions = this.#links.map((l) => ({ l, s: l.session, sent: l.syncSent }));
    this.#finalMoves = [...this.#hist().moves]; // the common position of a desync is a prefix of it
    this.phase = 'over';
    this.#node = { ...this.#node, phase: this.#node.phase === 'starting' ? 'not-started' : 'over' };
    this.#over = { reason: spec.reason, detail: spec.detail ?? null, by: spec.by ?? null, cause: spec.cause ?? null, undoPly: spec.undoPly ?? null };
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
      const h = spec.end.history ?? this.#hist();
      for (const seat of spec.end.to) {
        work.push(this.#env.sendSignal(this.#linkOfSeat(seat).contactId, {
          type: 'end', gameId: this.gameId, kind: spec.end.kind, by: spec.end.by, moves: [...h.moves], levels: [...h.levels],
        }));
      }
    }
    for (const c of spec.cancel ?? []) for (const to of c.to) work.push(this.#env.sendSignal(to, { type: 'cancel', gameId: this.gameId, reason: c.reason }));
    // the record of a game that started ends with the reason of the end (a game that started never ends as `not-started`); a game that never started has none
    if (wasStored) {
      const kept = spec.reason === 'opponent-resigned' || spec.reason === 'opponent-left' || spec.reason === 'opponent-undid'; // the seat that ended the game stays with the record: a later START or RETRY gets it in the END
      work.push(this.#persist('over', { reason: spec.reason as StoredEndReason, at: this.#env.clock.now(), ...(kept ? { by: spec.by as 0 | 1 | 2 } : {}), ...(spec.undoPly === undefined ? {} : { undoPly: spec.undoPly }) }));
    }
    await Promise.all(work);
    this.#env.refreshSuspended();
    if (wasStored) this.#env.sweep();
    this.#env.emit();
  }

  /** The game stops without an end: nothing is sent. Used when this tab stops running games. */
  silence(): void {
    if (this.phase === 'over') return;
    this.phase = 'over';
    this.#over = { reason: 'left', detail: null, by: this.localSeat, cause: null, undoPly: null };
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

  // ---- resume ----

  /**
   * "Resume" of a suspended game (spec, Part E): the stored history goes on the controller, every link waits, and only the links that this side starts begin again. The host and
   * the lead guest attempt their links at once; any other link sends RETRY, as a guest does to its host. The SYNC of each new session settles the histories.
   */
  async resume(): Promise<void> {
    const c = this.#env.controller;
    try {
      await c.loadGame([...this.#confirmed!.moves], { seats: this.#seats(), variant: meshVariant(this.variant) });
    } catch {
      return this.#localError(); // the controller keeps the game it had; the record and END carry the stored moves
    }
    if (this.#gone()) return;
    this.#held = true;
    if (c.state.error) return this.#localError();
    for (const l of this.#links) this.#linkDown(l, 'lost', true, null);
    this.#env.emit();
    for (const l of this.#links) {
      if (l.initiator) void this.#attempt(l, 'first');
      else this.#sendRetry(l);
    }
  }

  /** The names of the contacts changed: the next write holds the current name of each seat (spec, "Storage for three players", forward only: a label may change). */
  contactsChanged(contacts: readonly { id: string; name: string }[]): void {
    for (const l of this.#links) l.label = contacts.find((c) => c.id === l.contactId)?.name ?? l.label;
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
    // The text W-RELAY-BUSY names one contact: the link that the view shows. The choice acts on that link only (spec, "Every P5 session rule holds per link"; ADR 0007,
    // W-RELAY-BUSY). `directOnce` stays on it for every later session of the game (P5 spec, "Sessions and reconnect"), and it never reaches another link, whose contact may be
    // one that the player hid the IP address from.
    const named = this.#busyLink();
    if (choice === 'try-later') {
      for (const l of this.#links) l.relayBusy = null;
      if (this.phase === 'starting') void this.#endGame({ reason: 'not-started', detail: 'cancelled', cancel: [{ reason: 'start-failed', to: this.contactIds }], controller: null });
      else for (const l of this.#links) l.auto = false;
      this.#env.emit();
      return;
    }
    if (named === null) return;
    named.relayBusy = null;
    named.directOnce = true;
    this.#demand(named);
    this.#env.emit();
  }

  /** The link that W-RELAY-BUSY is about, the one whose cause the view shows: the first busy link while starting, the link that has waited longest while waiting. */
  #busyLink(): MLink | null {
    const phase = this.#gamePhase();
    if (phase === 'starting') return this.#links.find((l) => l.relayBusy !== null) ?? null;
    if (phase === 'waiting') {
      const down = this.#oldestDown();
      return down.relayBusy !== null ? down : null;
    }
    return null;
  }

  #oldestDown(): MLink {
    const waiting = this.#links.filter((l) => this.#linkStatus(l) === 'down');
    return [...waiting].sort((a, b) => (a.since ?? 0) - (b.since ?? 0))[0]!;
  }

  /** The runner's wrapper for a store change that removed one of the contacts: the game cannot go on. */
  contactGone(): Promise<void> {
    return this.leave();
  }

  // ---- the view ----

  /** A link waits (`down`) until its session is open: a session in its handshake, and one that has ended, give no SYNC and no MOVE. From the open session on, it is `syncing` until the peer's ACK. */
  #linkStatus(l: MLink): LinkStatus {
    const kind = l.session?.state().kind;
    if (kind !== 'open' && kind !== 'interrupted') return 'down';
    return l.sessionPhase === 'playing' ? 'playing' : 'syncing';
  }

  #linkViews(): LinkView[] {
    return this.#links.map((l): LinkView => {
      const status = this.#linkStatus(l);
      return {
        seat: l.seat, contactId: l.contactId, phase: status, session: l.sessionState && l.session ? l.sessionState : null,
        cause: status === 'down' && this.phase === 'started' ? l.cause : null, since: status === 'down' ? l.since : null, auto: l.auto, relayBusy: l.relayBusy,
        path: l.session ? l.path : null, interrupted: l.interrupted, unconfirmed: l.unconfirmed, rebuildAt: l.rebuildAt, syncPaused: status === 'syncing' && (l.syncLeft !== null || l.syncPeerWait),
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
      seats: this.#seatViews(), levels: [...this.#levels], rebuildAt: this.#links.reduce<number | null>((m, l) => (l.rebuildAt === null ? m : m === null ? l.rebuildAt : Math.min(m, l.rebuildAt)), null),
      links: this.#linkViews(), relayOnly: this.#relayOnly === true,
    };
    switch (this.phase) {
      case 'challenging':
        return { ...base, phase: 'challenging', answerBy: this.#sentAt + ANSWER_WINDOW_MS };
      case 'over':
        return { ...base, phase: 'over', reason: this.#over!.reason, detail: this.#over!.detail, saved: this.#saved, by: this.#over!.by, commonPly: this.#commonPly(), cause: this.#over!.cause, undoPly: this.#over!.undoPly };
      default: {
        const phase = meshPhase(this.phase === 'started', this.#links.map((l) => this.#linkStatus(l)));
        if (phase === 'starting') return { ...base, phase: 'starting', session: null, relayBusy: this.#busyLink()?.relayBusy ?? null, relayRestartAt: null }; // the restart time of line F in a game of three is slice 7's (UI spec, G4)
        if (phase === 'syncing') return { ...base, phase: 'syncing' };
        if (phase === 'waiting') {
          const waiting = this.#links.filter((l) => this.#linkStatus(l) === 'down');
          const down = this.#oldestDown();
          return { ...base, phase: 'waiting-for-opponent', cause: down.cause, since: down.since ?? this.#env.clock.now(), auto: waiting.some((l) => l.auto), relayBusy: down.relayBusy, relayRestartAt: null };
        }
        const c = this.#env.controller;
        const path = this.#links[0]!.path;
        return { ...base, phase: 'playing', turn: c.isHumanTurn() ? 'local' : (c.state.sideToMove as Seat), path, interrupted: this.#links.some((l) => l.interrupted), unconfirmed: this.#links.some((l) => l.unconfirmed) };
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

  /**
   * The common ply c of a game that ended with `desync` (spec, "Confirmed ply and common position"): the smallest confirmed ply over both co-players, each from source 3 only,
   * the histories that this side compared in this game. `null` for every other end.
   */
  #commonPly(): number | null {
    if (this.#over?.reason !== 'desync' || this.#finalMoves === null) return null;
    const length = this.#finalMoves.length;
    return commonPly(this.#links.map((l) => meshConfirmedPly({ start: this.#start.length, length, compared: l.compared })));
  }

  /**
   * After a desync: the position of a new game, from the common ply or from this side's own history, with the AI on the seat of the link on which this side found the
   * violation (spec, "Restarting a desynced game"; none preselected when it learned the desync from a REJECT or an END). The caller challenges with it.
   */
  restartOffer(from: 'common' | 'mine', strength = 2): { contactId: string; variant: OnlineVariant; hostSeat: Seat; seats: SeatChoice[]; start: number[]; ply: number } | null {
    // after a desync the common ply, after a take-back the position after it (help spec, Part G, "Reasons, view and storage"); the original position is this side's whole history in both
    const c = this.#over?.undoPly ?? this.#commonPly();
    if (this.phase !== 'over' || c === null || this.#finalMoves === null) return null;
    const ply = from === 'common' ? c : this.#finalMoves.length;
    const seats = Array.from({ length: 3 }, (_, i): SeatChoice => (
      i === this.localSeat ? { kind: 'me' } : i === this.#faulty ? { kind: 'ai', strength } : { kind: 'contact', contactId: this.#linkOfSeat(i as Seat).contactId }
    ));
    const kept = this.#links.find((l) => l.seat !== this.#faulty)!;
    return { contactId: kept.contactId, variant: { ...this.variant }, hostSeat: this.localSeat, seats, start: this.#finalMoves.slice(0, ply), ply };
  }

  /** The seat of a contact's link, for the runner's dispatch. */
  seatOf(contactId: string): Seat | null {
    return this.#link(contactId)?.seat ?? null;
  }
}
