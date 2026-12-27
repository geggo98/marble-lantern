/**
 * The runner of one P5 instance: it drives the invitation, the session protocol and the reconnect logic of an online game against
 * the P4 instance, the store, the app's `GameController` and the clock.
 *
 * Origin: docs/plans/2026-12-10-online-game.spec.md, every section; the decisions themselves sit in `match.ts` and `invitation.ts`.
 * Rationale: one class holds the loaded game and its timers, so that every end of a game passes one function (`endGame`) and every
 * wait has one timer that `endGame` cancels. All received signals and all received game messages are handled one at a time.
 * Limits: no `console`, no network call except through the P4 instance, no random value except through `Ids`. The view carries
 * no key, token, session ID, channel ID, SDP text or address.
 */
import { base64urlEncode, decodeMoves, encodeMoves } from '../../app/game-url';
import type { Side } from '../../game/board-state';
import { GameController, IllegalMoveError } from '../../game/game';
import type { ControllerSeat } from '../../game/game';
import { helpLevelOf } from '../../game/hints-policy';
import type { HelpLevel } from '../../game/hints-policy';
import { moveLimit, variantKey, withCamps, withRows } from '../../game/variant';
import type { Variant } from '../../game/variant';
import type { Bytes, Clock } from '../contract.ts';
import { encodeMessage, encodeSignal, parseMessage, parseSignal } from './codec.ts';
import { decodeLevels, encodeLevels } from './levels.ts';
import type { Ids } from './ids.ts';
import {
  ANSWER_WINDOW_MS, HOST_ANSWER_WAIT_MS, AUTO_ATTEMPT_MS, AUTO_WINDOW_MS, DEMAND_ATTEMPT_MS, FLOOD_GRACE_MS, FLOOD_MAX, FLOOD_WINDOW_MS,
  HELP_SEND_MS, LEAVE_WAIT_MS, MAX_INCOMING, MAX_QUEUED_MESSAGES, RATE_MS, RETRY_MS, ROOM_OPEN_MAX, ROOM_OPEN_WINDOW_MS, ArrivalWindow, RateStamps,
  RoomBudget, START_HONOUR_MS, START_WINDOW_MS, SYNC_WINDOW_MS, UNCONFIRMED_MS, answerCounts, keepsOwnChallenge,
} from './invitation.ts';
import { undoPoint } from './undo.ts';
import { acceptedPly, ackVerdict, allowedInPhase, commonPly, commonPrefix, confirmedPly, entryVerdict, moveVerdict, relateHistories, syncCopyVerdict } from './match.ts';
import { MeshGame } from './mesh-game.ts';
import type { MeshEnv } from './mesh-game.ts';
import { contactIdOfFingerprint, planMeshSeats } from './mesh.ts';
import type { History, SeatOwners, SessionPhase } from './match.ts';
import { aiOfRecord, localSeatOfRecord } from '../contacts/records.ts';
import type { StoredSeat } from '../contacts/records.ts';
import { NO_SEAT } from './types.ts';
import type {
  AppSignal, CancelReason, DesyncCause, EndKind, GameMessage, GameStorePort, GameView, LevelCode, OnlineGameRecord, OnlineGamesView, OnlineLike, OnlineVariant,
  OverDetail, OverReason, PeerSessionLike, RejectCode, RelayLine, Seat, SeatChoice, SeatView, SessionState, StoredEndReason, StoredLevel,
} from './types.ts';

/** The store of P2 with the games extension; only the calls that P5 makes. */
export interface RunnerStore extends GameStorePort {
  identity(): Promise<{ fp: Bytes }>;
  /** `hidePresence`: "Hide my presence from this contact" (a game of three people cannot connect to a co-guest that this side hides from). */
  contacts(): Promise<{ id: string; fp: Bytes; name: string; hidePresence?: boolean }[]>;
  onChange(listener: (what: 'consent' | 'settings' | 'identity' | 'contacts' | 'pairings' | 'deleted') => void): () => void;
}

export interface RunnerDeps {
  online: OnlineLike;
  store: RunnerStore;
  controller: GameController;
  ensureVariant(variant: Variant): Promise<boolean>;
  /** Replays the moves with the engine under the variant (rule 13); never touches the controller's game. */
  checkPosition(variant: Variant, moves: readonly number[]): Promise<'playable' | 'illegal' | 'finished'>;
  /** The move of the AI seat: the engine of the session, at the strength 0 to 4, for the position after `history` (spec, Part C). Never touches the controller's game. */
  chooseMove(variant: Variant, history: readonly number[], strength: number): Promise<number>;
  clock: Clock;
  ids: Ids;
  /** `navigator.storage.estimate` where the browser has it, else null (retention under storage pressure). */
  estimate: (() => Promise<{ usage?: number; quota?: number }>) | null;
  /**
   * The screens of this build can show a game of three people: the co-guest, the IP choice for the co-guest and a prompt that is `blocked` (ADR 0007, "The IP address in a game of
   * three people", step 2). When `false`, a CHALLENGE that names a co-guest is declined `unsupported` and never listed, so no guest can accept a game it cannot see.
   */
  threePeople: boolean;
}

type Phase = 'challenging' | 'starting' | 'syncing' | 'playing' | 'waiting' | 'over';

interface Loaded {
  contactId: string;
  gameId: Bytes;
  idText: string;
  role: 'host' | 'guest';
  variant: OnlineVariant;
  /** Who sits where (spec, "Seat binding and validation"). The seat owner of the AI seat is the host; `owner` maps each seat to a side (0 host, 1 guest). */
  players: 2 | 3;
  hostSeat: Seat;
  guestSeat: Seat;
  localSeat: Seat;
  /** The seat of the person on the other end of the link: the guest's for the host, the host's for the guest. The AI seat is the host's too. */
  peerSeat: Seat;
  /** The AI seat, or `NO_SEAT`; its strength 0 to 4 (0 without one). */
  aiSeat: number;
  aiStrength: number;
  owner: SeatOwners;
  /** This side: 0 for the host, 1 for the guest; and the side of the link's peer. */
  me: 0 | 1;
  peer: 0 | 1;
  /** The start position: no move for a new game, the first `startPly` moves for a continued one (owner decision R5). */
  start: number[];
  /** The contact's name at the last write; the label of the record. */
  label: string;
  /** False when the write that ended the game hit the quota: the game is over and not saved. */
  saved: boolean;
  phase: Phase;
  // challenging
  sentAt: number;
  // starting, waiting
  since: number;
  cause: 'lost' | 'relay-limit' | 'traffic' | 'hidden';
  auto: boolean;
  relayBusy: RelayLine | null;
  /** Line F only: when the relay limits restart (epoch ms), from the failed session. */
  relayRestartAt: number | null;
  // the store
  stored: boolean;
  helloPassed: boolean;
  /** The controller holds this game: set when `newGame` (first HELLO) or `loadGame` (resume) went through. */
  held: boolean;
  /** The history that the store holds for this game, as the last write or the loaded record has it; what a controller that holds another game cannot give. */
  confirmed: { text: string; help: string; moves: number[] } | null;
  createdAt: number;
  // the session
  session: PeerSessionLike | null;
  sessionState: SessionState | null;
  sessionPhase: SessionPhase;
  /** HELLO and SYNC of this session were handed to the session; no other game message goes before them. */
  syncSent: boolean;
  /** `waiting`: the game has been waiting since `since` and no sync of a session reached the ACK; a session that ends in between does not start a new phase. */
  episode: boolean;
  offs: (() => void)[];
  path: 'direct' | 'relay' | 'ws';
  interrupted: boolean;
  expected: string | null; // the hex of the session ID that the guest expects
  // handling
  chain: Promise<void>;
  queued: number;
  /** The length of the history that the peer knows of: what the last SYNC, MOVE or ACK of this side carried. RESIGN, LEAVE and REJECT name it. */
  knownLen: number;
  /** The plies of the local MOVEs of this session that wait for an ACK, oldest first: the ACK queue of the link (spec, "Moves and ACKs"). */
  ackQ: number[];
  /** The highest n of an ACK that this side accepted on this session. */
  hiAck: number;
  unconfirmed: boolean;
  directOnce: boolean;
  /** Whether every session attached to this game was relay-only; null before the first one. */
  relayOnly: boolean | null;
  attempting: boolean;
  /** The host's engine is choosing the move of the AI seat (`chooseMove` has not answered yet). */
  aiBusy: boolean;
  // levels (spec, "The level of a move"): one per move of the history; 3 "not recorded" for the moves of the start position
  levels: StoredLevel[];
  /** The highest help level since the last local move: the window of the next local move. Stored with the game. */
  pendingHelp: LevelCode;
  /** `Continue from here` of this game: `ai` is in force until its next local move. It belongs to the game and ends with it; a new game starts without it. */
  forcedAi: boolean;
  /** The peer's level in force, or null before its first HELLO; `peerFresh` is false from the end of a session until the next HELLO. */
  peerHelp: LevelCode | null;
  peerFresh: boolean;
  /** The level that this side sent last on this session (HELLO or HELP) and when. */
  helpSent: LevelCode | null;
  helpSentAt: number | null;
  /** The peer's first SYNC of this session, and this side's length right after the merge (the n of its ACK). */
  peerSync: History | null;
  mergedLen: number;
  // the arrivals on this session: HELP, and copies of game messages
  helpWin: ArrivalWindow;
  copyWin: ArrivalWindow;
  /** Arrivals do not count before this time: an ICE restart delivers what it held in one burst. */
  graceUntil: number;
  // the confirmed ply of the peer (spec, "Confirmed ply and common position"): sources 2 and 3; source 1 is the history itself
  maxAck: number;
  compared: number;
  /** The moves of the history at the end of the game, for the common position. */
  finalMoves: number[] | null;
  /** The time at which a "Rebuild connection" that waits for a free `room.open` slot may start; `rebuildWanted`: the host has clicked and its attempt has not started yet. */
  rebuildAt: number | null;
  rebuildWanted: boolean;
  // rate stamps of this game
  lastAutoAt: number | null;
  lastAttemptAt: number | null;
  lastStartHonouredAt: number | null;
  lastRetrySentAt: number | null;
  lastRetryHonouredAt: number | null;
  /** The START that waits for a free `room.open` slot: its session ID. */
  pendingStartSession: Bytes | null;
  // timers and needs
  cancels: Map<string, () => void>;
  releaseNeed: (() => void) | null;
  over: { reason: OverReason; detail: OverDetail | null; by: number | null; cause: DesyncCause | null; undoPly: number | null } | null;
}

/** Who sits where in a game: the host's seat, the guest's, and the AI seat of a game of three (`NO_SEAT` for none). */
interface Seating { players: 2 | 3; hostSeat: Seat; guestSeat: Seat; aiSeat: number; aiStrength: number }

interface Incoming {
  contactId: string; gameId: Bytes; idText: string; variant: OnlineVariant; seating: Seating; start: number[]; arrivedAt: number; cancel: () => void;
  /** The co-guest of a game of three people, or null: the contact ID is the base64url of the fingerprint that the CHALLENGE names; `name` is that contact's name when it is one. */
  co: { contactId: string; name: string | null } | null;
  /** Why the player cannot accept (spec, "Invitation with two guests", rule 3). */
  blocked: 'not-a-contact' | 'hidden' | null;
}

interface EndSpec {
  reason: OverReason;
  detail?: OverDetail | null;
  /** A game message for the open session, sent before it closes. */
  message?: GameMessage;
  /** The END app signal to send. */
  end?: EndKind;
  /** A CANCEL app signal instead (a game that did not start). */
  cancel?: CancelReason;
  closeReason?: 'normal' | 'player-left';
  /** The seat that resigned, left or found the desync; for a game that this side's player or the peer's END ended without one, null. */
  by?: number | null;
  /** The cause of a desync (a REJECT code, or `rules`), when it is known. */
  cause?: DesyncCause | null;
  /** What the controller shows: `resigned` side, `stopped`, or nothing (a board outcome stands already). */
  controller?: { kind: 'resigned'; side: Seat } | { kind: 'stopped' } | null;
  /** A take-back (`undone`, `opponent-undid`): the length of the history after it. The END `undone` carries the first `undoPly` moves, not the whole history (help spec, Part G). */
  undoPly?: number;
}

const HELP_NAMES: readonly HelpLevel[] = ['none', 'targets', 'ai'];
const hexOf = (b: Bytes): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const STORED_REASONS: ReadonlySet<string> = new Set(['board', 'resigned', 'opponent-resigned', 'left', 'opponent-left', 'desync', 'local-error', 'undone', 'opponent-undid']);

/** The variant of the rules engine for an online variant: two or three players, ranking `first`. */
export function toVariant(v: OnlineVariant, players: 2 | 3 = 2): Variant {
  return withCamps(withRows({ jump: v.jump, players }, v.rows), v.camps);
}

export class Runner {
  readonly #d: RunnerDeps;
  #active: boolean;
  #dead = false;
  #game: Loaded | null = null;
  #incoming = new Map<string, Incoming>();
  #suspended: { contactId: string; gameId: string; updatedAt: number }[] = [];
  #listeners = new Set<(v: OnlineGamesView) => void>();
  #last = '';
  #offs: (() => void)[] = [];
  #channels = new Map<string, Bytes>();
  #sendChains = new Map<string, Promise<unknown>>();
  #signalChain: Promise<void> = Promise.resolve();
  #rates = new RateStamps(RATE_MS);
  /** The help level that the guide level of the play screen shows, as P6 reports it (`setHelpLevel`); `continueFromHere` puts `ai` in force until the next local move of that game (`Loaded.forcedAi`). */
  #guide: LevelCode = 0;
  /** The `room.open` calls of this side: at most 4 in 60,000 ms over all links (spec, "Rate limits for retries"). */
  #budget = new RoomBudget(ROOM_OPEN_MAX, ROOM_OPEN_WINDOW_MS);
  /** The loaded game of three people (step 3), or null; it and `#game` are never both live (`#busy` counts both). */
  #mesh: MeshGame | null = null;
  readonly #meshEnv: MeshEnv;

  constructor(deps: RunnerDeps) {
    this.#d = deps;
    this.#active = deps.online.state().connection.kind !== 'follower';
    this.#meshEnv = {
      online: deps.online, controller: deps.controller, clock: deps.clock, ids: deps.ids, budget: this.#budget, rates: this.#rates, store: deps.store,
      refreshSuspended: () => void this.#refreshSuspended(), sweep: () => void this.#sweep(),
      sendSignal: (contactId, signal) => this.#sendSignal(contactId, signal), guide: () => this.#guide, emit: () => this.#emit(), alive: () => this.#active && !this.#dead,
    };
  }

  /** Starts listening and lists the suspended games; called once. */
  async start(): Promise<void> {
    const d = this.#d;
    this.#offs.push(
      d.online.subscribe((s) => this.#onConnection(s.connection.kind)),
      d.online.onAppSignal((contactId, m) => {
        if (!this.#active || this.#dead) return;
        const arrivedAt = d.clock.now(); // the arrival counts, not the time the chain gets to it (owner decision R3)
        this.#signalChain = this.#signalChain.then(() => this.#onSignal(contactId, m.type, m.payload, arrivedAt)).catch(() => undefined);
      }),
      d.online.onIncomingSession((s) => this.#onIncomingSession(s)),
      d.store.onChange((what) => void this.#onStoreChange(what)),
      d.controller.subscribe(() => this.#onController()),
    );
    if (this.#active) {
      await this.#refreshSuspended();
      await this.#sweep(); // awaited: the first list shows no record past its retention
    }
  }

  /** Retention of the saved games (P5 spec, "Retention of saved games"): at the start in a leader tab and after each write that ends a game. */
  async #sweep(): Promise<void> {
    try {
      await this.#d.store.sweepGames(this.#d.clock.now(), this.#d.estimate);
    } catch {
      /* the next sweep tries again; a failed sweep never ends a game */
    }
  }

  // ---- view ----

  view(): OnlineGamesView {
    const g = this.#game;
    return {
      active: this.#active && !this.#dead,
      connection: this.#d.online.state().connection,
      incoming: [...this.#incoming.values()].map((i) => ({
        contactId: i.contactId, gameId: i.idText, variant: i.variant, players: i.seating.players, hostSeat: i.seating.hostSeat, seat: i.seating.guestSeat,
        third: i.co ? ({ kind: 'person', contactId: i.co.contactId, name: i.co.name } as const) : i.seating.aiSeat === NO_SEAT ? ({ kind: 'none' } as const) : ({ kind: 'ai', strength: i.seating.aiStrength } as const),
        blocked: i.blocked,
        kind: i.start.length === 0 ? ('new' as const) : ('continued' as const), start: [...i.start], arrivedAt: i.arrivedAt, answerBy: i.arrivedAt + ANSWER_WINDOW_MS,
      })),
      game: this.#mesh ? this.#mesh.view() : g ? this.#viewOf(g) : null,
      suspended: this.#suspended.map((s) => ({ ...s })),
    };
  }

  subscribe(listener: (v: OnlineGamesView) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #viewOf(g: Loaded): GameView {
    const base = {
      contactId: g.contactId, gameId: g.idText, role: g.role, variant: { ...g.variant }, players: g.players, localSeat: g.localSeat, hostSeat: g.hostSeat,
      kind: g.start.length === 0 ? ('new' as const) : ('continued' as const), startPly: g.start.length,
      seats: this.#seatViews(g), levels: [...g.levels], rebuildAt: g.rebuildAt, relayOnly: g.relayOnly === true,
    };
    switch (g.phase) {
      case 'challenging':
        return { ...base, phase: 'challenging', answerBy: g.sentAt + ANSWER_WINDOW_MS };
      case 'starting':
        return { ...base, phase: 'starting', session: g.sessionState, relayBusy: g.relayBusy, relayRestartAt: g.relayRestartAt };
      case 'syncing':
        return { ...base, phase: 'syncing' };
      case 'playing':
        return { ...base, phase: 'playing', turn: this.#d.controller.isHumanTurn() ? 'local' : (this.#d.controller.state.sideToMove as Seat), path: g.path, interrupted: g.interrupted, unconfirmed: g.unconfirmed };
      case 'waiting':
        return { ...base, phase: 'waiting-for-opponent', cause: g.cause, since: g.since, auto: g.auto, relayBusy: g.relayBusy, relayRestartAt: g.relayRestartAt };
      case 'over':
        return { ...base, phase: 'over', reason: g.over!.reason, detail: g.over!.detail, saved: g.saved, by: g.over!.by, commonPly: this.#commonPlyOf(g), cause: g.over!.cause, undoPly: g.over!.undoPly };
    }
  }

  /** The seats with their help levels: this side's own level in force, the last level that the peer reported (R12), and the AI seat, which has no level. */
  #seatViews(g: Loaded): SeatView[] {
    return Array.from({ length: g.players }, (_, i): SeatView => {
      const seat = i as Seat;
      if (seat === g.localSeat) return { seat, who: 'local', contactId: null, strength: null, help: HELP_NAMES[this.#levelInForce(g)]!, lastKnown: false };
      if (seat === g.aiSeat) return { seat, who: 'ai', contactId: null, strength: g.aiStrength, help: null, lastKnown: false };
      return { seat, who: 'contact', contactId: g.contactId, strength: null, help: g.peerHelp === null ? null : HELP_NAMES[g.peerHelp]!, lastKnown: !g.peerFresh };
    });
  }

  #emit(): void {
    if (this.#dead) return;
    const v = this.view();
    const json = JSON.stringify(v);
    if (json === this.#last) return;
    this.#last = json;
    for (const l of [...this.#listeners]) l(v);
  }

  // ---- public operations ----

  async challenge(offer: { variant: OnlineVariant; seats: readonly SeatChoice[]; start: readonly number[] }): Promise<'sent' | 'offline' | 'hidden' | 'busy' | 'not-connected' | 'unsupported' | 'not-contacts'> {
    this.#requireActive();
    if (offer.seats.length === 3 && offer.seats.filter((x) => x.kind === 'contact').length === 2) return this.#challengeMesh(offer);
    const plan = this.#planSeats(offer.seats);
    if (plan === 'unsupported') return 'unsupported';
    const { contactId, seating } = plan;
    if (this.#busy() || this.#outgoing()) return 'busy';
    const variant = toVariant(offer.variant, seating.players);
    const start = [...offer.start];
    if (start.length > moveLimit(variant) - 1) return 'unsupported'; // a start position of 1 to moveLimit - 1 moves, or none
    if (!(await this.#d.ensureVariant(variant))) return 'unsupported';
    // rule 13: only a position that the engine replays and that is not over goes out
    if (start.length > 0 && (await this.#d.checkPosition(variant, start)) !== 'playable') return 'unsupported';
    this.#requireActive();
    if (this.#busy() || this.#outgoing()) return 'busy';
    const probe = await this.#d.online.probe(contactId);
    if (probe === 'offline') return 'offline';
    if (this.#dead || this.#busy() || this.#outgoing()) return 'busy';
    await this.#endSuspendedGames();
    const label = await this.#labelOf(contactId);
    // the awaits since the checks above may have let another operation load a game or send a challenge (spec, "Invitation", rule 2: one loaded game): check again, right before the game is loaded
    if (this.#dead || this.#busy() || this.#outgoing()) return 'busy';
    const now = this.#d.clock.now();
    const gameId = this.#d.ids.newGameId();
    const g = this.#newLoaded(contactId, gameId, 'host', offer.variant, seating, 'challenging', start, label);
    g.sentAt = now; // provisional, until the service has handed the CHALLENGE over
    this.#mesh = null;
    this.#game = g;
    g.releaseNeed = this.#d.online.need('game');
    this.#emit();
    const out = await this.#sendSignal(contactId, {
      type: 'challenge', gameId, variant: offer.variant, players: seating.players, hostSeat: seating.hostSeat, yourSeat: seating.guestSeat,
      third: seating.aiSeat === NO_SEAT ? { kind: 'none' } : { kind: 'ai', strength: seating.aiStrength }, start,
    });
    if (out !== 'sent') {
      if (this.#game === g && g.phase === 'challenging') this.#drop(g);
      return out;
    }
    // rule 5: the host's clock starts when `sendAppSignal` resolves `sent`; it waits 130,000 ms, the guest's player has 120,000 ms from the arrival
    if (this.#game === g && g.phase === 'challenging') {
      g.sentAt = this.#d.clock.now();
      this.#timer(g, 'answer', HOST_ANSWER_WAIT_MS, () => {
        if (this.#game !== g || g.phase !== 'challenging') return;
        void this.#endGame(g, { reason: 'not-started', detail: 'no-answer', cancel: 'no-answer', controller: null });
      });
      this.#emit();
    }
    return 'sent';
  }

  /**
   * A game of three people (spec, "Invitation with two guests", rules 1 and 2): both guests must be contacts, both are probed before anything is sent, and each gets
   * a CHALLENGE with its seat and the other guest's fingerprint. `not-contacts` when a guest is no contact of this side.
   */
  async #challengeMesh(offer: { variant: OnlineVariant; seats: readonly SeatChoice[]; start: readonly number[] }): Promise<'sent' | 'offline' | 'hidden' | 'busy' | 'not-connected' | 'unsupported' | 'not-contacts'> {
    const plan = planMeshSeats(offer.seats);
    if (this.#busy() || this.#outgoing()) return 'busy';
    const variant = toVariant(offer.variant, 3);
    const start = [...offer.start];
    if (start.length > moveLimit(variant) - 1) return 'unsupported';
    const contacts = await this.#d.store.contacts();
    const guests = plan.guests.map((g) => ({ ...g, contact: contacts.find((c) => c.id === g.contactId) }));
    if (guests.some((g) => !g.contact)) return 'not-contacts';
    if (!(await this.#d.ensureVariant(variant))) return 'unsupported';
    // rule 13: only a position that the engine replays and that is not over goes out
    if (start.length > 0 && (await this.#d.checkPosition(variant, start)) !== 'playable') return 'unsupported';
    this.#requireActive();
    if (this.#busy() || this.#outgoing()) return 'busy';
    // rule 1: both guests are probed; if one is offline, nothing is sent
    const probes = await Promise.all(guests.map((g) => this.#d.online.probe(g.contactId)));
    if (probes.includes('offline')) return 'offline';
    if (this.#dead || this.#busy() || this.#outgoing()) return 'busy';
    await this.#endSuspendedGames();
    if (this.#dead || this.#busy() || this.#outgoing()) return 'busy'; // rule 2 again: another operation may have loaded a game during the await
    const mesh = new MeshGame(
      this.#meshEnv,
      { gameId: this.#d.ids.newGameId(), variant: offer.variant, role: 'host', hostSeat: plan.hostSeat, localSeat: plan.hostSeat, peers: guests.map((g) => ({ seat: g.seat, contactId: g.contactId, label: g.contact!.name })), start },
      'challenging',
    );
    this.#game = null;
    this.#mesh = mesh;
    this.#emit();
    const out = await mesh.sendChallenges(offer.variant, new Map(guests.map((g) => [g.contactId, g.contact!.fp])));
    if (out !== 'sent' && this.#mesh === mesh) {
      this.#mesh = null;
      this.#emit();
    }
    return out;
  }

  /**
   * The seats of an offer (spec, "Seats and what the host decides"): exactly one `me`, one contact, and in a game of three the AI on the third seat. A game with two
   * contacts is a game of three people and goes to `#challengeMesh` before. Any other shape is a call of the app that cannot be right and throws.
   */
  #planSeats(seats: readonly SeatChoice[]): { contactId: string; seating: Seating } | 'unsupported' {
    const players = seats.length;
    const me = seats.flatMap((s, i) => (s.kind === 'me' ? [i] : []));
    const contacts = seats.flatMap((s, i) => (s.kind === 'contact' ? [i] : []));
    const ais = seats.flatMap((s, i) => (s.kind === 'ai' ? [i] : []));
    if ((players !== 2 && players !== 3) || me.length !== 1) throw new RangeError('an offer has two or three seats and exactly one is `me`');
    if (contacts.length !== 1 || ais.length !== players - 2) throw new RangeError('an offer has one contact, and in a game of three the AI on the third seat');
    const contact = seats[contacts[0]!] as Extract<SeatChoice, { kind: 'contact' }>;
    const ai = ais.length === 1 ? (seats[ais[0]!] as Extract<SeatChoice, { kind: 'ai' }>) : null;
    if (ai && (!Number.isInteger(ai.strength) || ai.strength < 0 || ai.strength > 4)) throw new RangeError('the AI strength is 0 to 4');
    return {
      contactId: contact.contactId,
      seating: { players: players as 2 | 3, hostSeat: me[0] as Seat, guestSeat: contacts[0] as Seat, aiSeat: ai ? ais[0]! : NO_SEAT, aiStrength: ai ? ai.strength : 0 },
    };
  }

  cancelChallenge(): void {
    if (this.#mesh?.phase === 'challenging' && this.#active) return this.#mesh.cancelChallenge();
    const g = this.#game;
    if (!this.#active || !g || g.phase !== 'challenging') return;
    void this.#endGame(g, { reason: 'not-started', detail: 'cancelled', cancel: 'withdrawn', controller: null });
  }

  async answer(contactId: string, accept: boolean): Promise<void> {
    this.#requireActive();
    const inc = this.#incoming.get(contactId);
    if (!inc) return;
    if (accept && inc.blocked !== null) return; // "Accept" is disabled: the prompt stays until the player declines or the window ends (rule 3)
    this.#removeIncoming(contactId);
    this.#emit();
    if (!accept) {
      await this.#sendSignal(contactId, { type: 'decline', gameId: inc.gameId, reason: 'declined' });
      return;
    }
    if (inc.co) return this.#answerMesh(contactId, inc);
    if (this.#busy()) {
      await this.#sendSignal(contactId, { type: 'decline', gameId: inc.gameId, reason: 'busy' });
      return;
    }
    if (!(await this.#d.ensureVariant(toVariant(inc.variant, inc.seating.players)))) {
      await this.#sendSignal(contactId, { type: 'decline', gameId: inc.gameId, reason: 'unsupported' });
      return;
    }
    this.#requireActive();
    await this.#endSuspendedGames();
    const label = await this.#labelOf(contactId);
    for (let slot = this.#slot(); slot !== 'free'; slot = this.#slot()) {
      if (slot === 'busy') {
        await this.#sendSignal(contactId, { type: 'decline', gameId: inc.gameId, reason: 'busy' });
        return;
      }
      await this.#endGame(slot, { reason: 'not-started', detail: 'cancelled', cancel: 'withdrawn', controller: null });
    }
    const g = this.#newLoaded(contactId, inc.gameId, 'guest', inc.variant, inc.seating, 'starting', inc.start, label);
    this.#mesh = null;
    this.#game = g;
    g.releaseNeed = this.#d.online.need('game');
    this.#timer(g, 'start', START_WINDOW_MS, () => this.#startFailed(g));
    this.#emit();
    await this.#sendSignal(contactId, { type: 'accept', gameId: inc.gameId });
  }

  /**
   * The last step before a guest loads its game, after its last await: no other operation may have loaded a game since the first check (spec, "Invitation", rule 2: one loaded game),
   * and an outgoing challenge of this side is withdrawn first (rule 7). Synchronous, so that nothing can load a game between the answer of `'free'` and the caller's assignment:
   * `'busy'` when a game is loaded (the caller answers DECLINE busy); the own challenging game, which the caller ends with `await` and asks again; else `'free'` (an outgoing
   * challenge of three people is withdrawn at once).
   */
  #slot(): 'busy' | 'free' | Loaded {
    if (this.#busy()) return 'busy';
    const own = this.#game;
    if (own && own.phase === 'challenging') return own;
    if (this.#mesh?.phase === 'challenging') this.#mesh.cancelChallenge();
    return 'free';
  }

  /** The guest's player accepted a game of three people: the game starts its two links; the host's START and the lead guest's follow (spec, "The mesh"). */
  async #answerMesh(contactId: string, inc: Incoming): Promise<void> {
    if (this.#busy()) {
      await this.#sendSignal(contactId, { type: 'decline', gameId: inc.gameId, reason: 'busy' });
      return;
    }
    if (!(await this.#d.ensureVariant(toVariant(inc.variant, 3)))) {
      await this.#sendSignal(contactId, { type: 'decline', gameId: inc.gameId, reason: 'unsupported' });
      return;
    }
    this.#requireActive();
    await this.#endSuspendedGames();
    const label = await this.#labelOf(contactId);
    for (let slot = this.#slot(); slot !== 'free'; slot = this.#slot()) {
      if (slot === 'busy') {
        await this.#sendSignal(contactId, { type: 'decline', gameId: inc.gameId, reason: 'busy' });
        return;
      }
      await this.#endGame(slot, { reason: 'not-started', detail: 'cancelled', cancel: 'withdrawn', controller: null });
    }
    const coLabel = inc.co!.name ?? '?';
    const g = new MeshGame(
      this.#meshEnv,
      {
        gameId: inc.gameId, variant: inc.variant, role: 'guest', hostSeat: inc.seating.hostSeat, localSeat: inc.seating.guestSeat,
        peers: [{ seat: inc.seating.hostSeat, contactId, label }, { seat: (3 - inc.seating.hostSeat - inc.seating.guestSeat) as Seat, contactId: inc.co!.contactId, label: coLabel }],
        start: inc.start,
      },
      'starting',
    );
    this.#game = null;
    this.#mesh = g;
    g.beginAsGuest();
    this.#emit();
    await this.#sendSignal(contactId, { type: 'accept', gameId: inc.gameId });
  }

  async playLocal(move: number): Promise<void> {
    this.#requireActive();
    if (this.#mesh?.live) return this.#mesh.playLocal(move);
    const g = this.#game;
    if (!g || (g.phase !== 'playing' && g.phase !== 'waiting')) throw new Error('no game to move in');
    return this.#serial(g, async () => {
      if (this.#game !== g || (g.phase !== 'playing' && g.phase !== 'waiting')) throw new Error('no game to move in');
      const c = this.#d.controller;
      // the level of the move: the highest level in force since the previous local move (spec, "The level of a move")
      const level = Math.max(g.pendingHelp, this.#levelInForce(g)) as LevelCode;
      await c.play(move); // IllegalMoveError and a wrong turn reject here and change nothing
      if (c.state.error) return this.#localError(g);
      if (this.#gone(g)) return;
      const ply = c.state.history.length - 1;
      g.levels.push(level);
      // the window of the next move starts with the level in force right after this one, not with `none`; `Continue from here` ends with the move
      g.forcedAi = false;
      g.pendingHelp = this.#levelInForce(g);
      const w = await this.#persist(g, 'running');
      if (w === 'failed') return this.#localError(g);
      if (w === 'refused') return this.#stopGame(g);
      if (this.#gone(g)) return;
      await this.#sendOwnMove(g, ply, move, level);
      this.#queueHelp(g); // the level in force may have fallen back with the move
      if (this.#boardOver()) await this.#finishBoard(g);
      this.#emit();
      this.#kickAi(g); // the AI seat may be on turn now
    });
  }

  /** The MOVE of a move that this side owns and has stored: the local player's, or the AI's on the host. It waits in the ACK queue of the link until the peer acknowledges it. */
  async #sendOwnMove(g: Loaded, ply: number, move: number, level: LevelCode): Promise<void> {
    if (g.phase !== 'playing' || !g.session) return;
    await this.#send(g, g.session, { type: 'move', ply, move, help: level });
    g.knownLen = ply + 1;
    if (this.#boardOver()) return;
    g.ackQ.push(ply);
    this.#timer(g, 'unconfirmed', UNCONFIRMED_MS, () => {
      if (g.ackQ.length > 0 && g.phase === 'playing') {
        g.unconfirmed = true;
        this.#emit();
      }
    });
  }

  // ---- the AI seat (spec, Part C) ----

  /**
   * The host asks the app shell for the move of the AI seat when the AI seat is on turn, no message of the peer waits for handling and the link is `playing` or waits;
   * never between this side's SYNC and the peer's ACK (phase `syncing`). The check runs in the chain of the game, so every message that arrived before it has been
   * handled. The engine thinks outside the chain: the peer's messages are handled meanwhile.
   */
  #kickAi(g: Loaded): void {
    if (g.role !== 'host' || g.aiSeat === NO_SEAT || g.aiBusy) return;
    void this.#serial(g, async () => {
      if (!this.#aiReady(g) || g.queued > 0) return;
      g.aiBusy = true;
      const history = [...this.#d.controller.state.history];
      let move = -1;
      let failed = false;
      void (async () => {
        try {
          move = await this.#d.chooseMove(toVariant(g.variant, g.players), history, g.aiStrength);
        } catch {
          failed = true;
        }
        await this.#serial(g, () => this.#applyAi(g, history.length, move, failed));
      })();
    }).catch(() => undefined);
  }

  #aiReady(g: Loaded): boolean {
    return (
      !g.aiBusy && !this.#dead && this.#active && this.#game === g && (g.phase === 'playing' || g.phase === 'waiting') && g.held && this.#holds(g) &&
      this.#d.controller.isRemoteSeatOnTurn(g.aiSeat as Seat)
    );
  }

  /** The answer of the engine. If the history or the phase changed while it thought, the answer is dropped and the host asks again. */
  async #applyAi(g: Loaded, length: number, move: number, failed: boolean): Promise<void> {
    g.aiBusy = false;
    if (this.#gone(g)) return;
    if (failed) return this.#localError(g); // a failure of the host's engine ends the game: LEAVE and END
    const c = this.#d.controller;
    // the history cannot change while the AI seat is on turn (no other seat may move), so the length check is defensive; the phase can: a new session may be syncing
    if (!this.#aiReady(g) || c.state.history.length !== length) return this.#kickAi(g);
    try {
      await c.play(move, { remote: g.aiSeat as Seat });
    } catch {
      return this.#localError(g); // an illegal move of its own engine is a failure of the host's engine too
    }
    if (c.state.error) return this.#localError(g);
    if (this.#gone(g)) return;
    g.levels.push(2); // every move of the AI seat has the level ai; `pendingHelp` stays as it is
    const w = await this.#persist(g, 'running');
    if (w === 'failed') return this.#localError(g);
    if (w === 'refused') return this.#stopGame(g);
    if (this.#gone(g)) return;
    await this.#sendOwnMove(g, c.state.history.length - 1, move, 2);
    if (this.#boardOver()) await this.#finishBoard(g); // the AI's move may end the game
    this.#emit();
    this.#kickAi(g);
  }

  /**
   * The play screen reports the help level that its guide level shows (`helpLevelOf`). The level in force is the guide level, or `ai` after
   * `continueFromHere`. A raise is stored in `pendingHelp` before the promise resolves, so the engine output may appear only after it; the new
   * level goes to the peer as HELP (spec, "When HELP and the levels travel").
   */
  async setHelpLevel(level: HelpLevel): Promise<void> {
    this.#guide = HELP_NAMES.indexOf(level) as LevelCode;
    return this.#levelChanged();
  }

  /** "Continue from here" during a live game: `ai` is in force until the player's next local move. */
  async continueFromHere(): Promise<void> {
    if (this.#mesh?.live) return this.#mesh.continueFromHere();
    const g = this.#game;
    if (g && g.phase !== 'over' && g.phase !== 'challenging') g.forcedAi = true; // a live game only (a follower tab holds none); no other game inherits it
    return this.#levelChanged();
  }

  /** The level in force for the game `g`: its guide level, or `ai` after its `Continue from here`; `null` for a game that is not loaded yet. */
  #levelInForce(g: Loaded | null): LevelCode {
    return g?.forcedAi ? 2 : this.#guide;
  }

  async #levelChanged(): Promise<void> {
    if (this.#active && this.#mesh?.live) return this.#mesh.levelChanged();
    const g = this.#game;
    if (!this.#active || !g || g.phase === 'over' || g.phase === 'challenging') {
      this.#emit();
      return;
    }
    await this.#serial(g, async () => {
      if (this.#gone(g)) return;
      const level = this.#levelInForce(g);
      if (level > g.pendingHelp) {
        g.pendingHelp = level;
        if (g.stored) {
          const w = await this.#persist(g, 'running');
          if (w === 'failed') return this.#localError(g);
          if (w === 'refused') return this.#stopGame(g);
          if (this.#gone(g)) return;
        }
      }
      this.#queueHelp(g);
      this.#emit();
    });
  }

  async resign(): Promise<void> {
    this.#requireActive();
    if (this.#mesh?.live) return this.#mesh.resign();
    const g = this.#game;
    if (!g || (g.phase !== 'syncing' && g.phase !== 'playing' && g.phase !== 'waiting')) throw new Error('no game to resign');
    await this.#endGame(g, {
      reason: 'resigned',
      by: g.localSeat,
      message: { type: 'resign', ply: g.knownLen },
      end: 'resigned',
      controller: { kind: 'resigned', side: g.localSeat },
    });
  }

  /**
   * The take-back (R15; help spec, Part G): the record is stored as `over` with `undone` and the point k, END `undone` carries the first k moves, no RESIGN and no LEAVE goes on the session, and
   * the board shows the position after the take-back. The stored history stays whole, so the forward-only rule of the store holds. Resolves like `leave()`: when the END is handed over, or after 1,000 ms.
   */
  async undo(): Promise<'ended' | 'not-allowed'> {
    this.#requireActive();
    if (this.#mesh?.live) return this.#mesh.undo();
    const g = this.#game;
    if (!g || this.#undoPointOf(g) === null) return 'not-allowed';
    let outcome: 'ended' | 'not-allowed' = 'ended';
    const work = this.#serial(g, async () => {
      const k = this.#undoPointOf(g); // the game may have changed while this call waited
      if (this.#game !== g || k === null) {
        outcome = 'not-allowed';
        return;
      }
      await this.#endGame(g, { reason: 'undone', by: g.localSeat, undoPly: k, end: 'undone', controller: null });
      await this.#showPosition(g, k);
    });
    await Promise.race([work, this.#sleep(LEAVE_WAIT_MS)]);
    return outcome;
  }

  /** Where Undo takes the loaded game back to: `null` outside `playing` and `waiting`, and before the first own move at or after the start ply. */
  #undoPointOf(g: Loaded): number | null {
    if (g.phase !== 'playing' && g.phase !== 'waiting') return null;
    return undoPoint({ players: g.players, localSeat: g.localSeat, startPly: g.start.length, length: this.#history(g).length });
  }

  /** The board of a game that a take-back ended shows its first `k` moves and takes no move; the stored record keeps all of them. */
  async #showPosition(g: Loaded, k: number): Promise<void> {
    const c = this.#d.controller;
    if (!this.#holds(g)) return;
    try {
      await c.loadGame(this.#history(g).slice(0, k), { seats: this.#seats(g), variant: toVariant(g.variant, g.players) });
      if (!c.state.outcome) c.end({ kind: 'stopped' });
    } catch {
      /* the controller keeps the position that it had; the game is over and takes no move anyway */
    }
  }

  async leave(gameId?: string): Promise<void> {
    if (!this.#active) return;
    const g = this.#game;
    const mesh = this.#mesh;
    const work = (async (): Promise<void> => {
      if (mesh?.live && (gameId === undefined || gameId === mesh.idText)) return mesh.leave();
      if (gameId !== undefined && (!g || g.idText !== gameId)) return this.#leaveSuspended(gameId);
      if (!g) return;
      if (g.phase === 'over') return;
      if (g.phase === 'challenging' || g.phase === 'starting') {
        await this.#endGame(g, { reason: 'not-started', detail: 'cancelled', cancel: 'withdrawn', controller: null });
        return;
      }
      await this.#endGame(g, {
        reason: 'left',
        by: g.localSeat,
        message: { type: 'leave', ply: g.knownLen },
        end: 'left',
        closeReason: 'player-left',
        controller: { kind: 'stopped' },
      });
    })();
    await Promise.race([work, this.#sleep(LEAVE_WAIT_MS)]);
  }

  reconnect(contactId?: string): void {
    if (this.#active && this.#mesh?.live) {
      if (['waiting', 'unreachable', 'ended'].includes(this.#d.online.state().connection.kind)) this.#d.online.retryNow();
      return this.#mesh.reconnect(contactId);
    }
    const g = this.#game;
    if (!this.#active || !g || g.phase === 'over' || g.phase === 'challenging') return;
    if (['waiting', 'unreachable', 'ended'].includes(this.#d.online.state().connection.kind)) this.#d.online.retryNow();
    if (g.phase === 'playing' || g.phase === 'syncing') return;
    this.#demand(g);
  }

  /**
   * "Rebuild connection" (R13): in `starting` after the first START, `syncing`, `playing` and `waiting-for-opponent`, also while a move is
   * unconfirmed and the path is interrupted. It closes the session; the host starts a new attempt (probe, START with a new session ID,
   * `connect`), the guest sends RETRY. The new session's SYNC settles the state; nothing is sent again, and nothing stored changes. Over the
   * `room.open` budget the attempt waits (`rebuildAt` in the view); a further click while it waits adds nothing.
   */
  rebuild(contactId?: string): void {
    if (this.#active && this.#mesh?.live) {
      if (['waiting', 'unreachable', 'ended'].includes(this.#d.online.state().connection.kind)) this.#d.online.retryNow();
      return this.#mesh.rebuild(contactId);
    }
    const g = this.#game;
    if (!this.#active || !g || g.phase === 'over' || g.phase === 'challenging') return;
    if (g.phase === 'starting' && !this.#hasStarted(g)) return;
    if (['waiting', 'unreachable', 'ended'].includes(this.#d.online.state().connection.kind)) this.#d.online.retryNow();
    if (g.rebuildAt !== null) return;
    if (g.role === 'host') g.rebuildWanted = true;
    if (g.session) {
      this.#closeSession(g, g.session, 'normal');
      this.#toWaitingIfPlaying(g);
    }
    // the 2,000 ms between two attempts hold; a click inside them waits for the end of that time instead of being lost
    if (this.#attemptRunning(g)) return; // closing the session started the automatic attempt: that one is the rebuild
    const floor = g.lastAttemptAt === null ? 0 : g.lastAttemptAt + DEMAND_ATTEMPT_MS - this.#d.clock.now();
    if (g.role === 'host' && floor > 0) {
      this.#timer(g, 'demand', floor, () => {
        const k = g.session?.state().kind;
        if (this.#game === g && !(g.session && k !== 'closed' && k !== 'failed')) this.#demand(g);
      });
    } else {
      this.#demand(g);
    }
  }

  /**
   * After a desync: the position of a new game, from the common ply c or from this side's own history (spec, "Restarting a desynced game"). The caller
   * challenges with it; `challenge` draws a new game ID, and this game stays stored as it ended.
   */
  restartOffer(from: 'common' | 'mine'): { contactId: string; variant: OnlineVariant; hostSeat: Seat; seats: SeatChoice[]; start: number[]; ply: number } | null {
    if (this.#mesh?.phase === 'over') return this.#mesh.restartOffer(from);
    const g = this.#game;
    // after a desync the common ply, after a take-back the position after it (help spec, Part G, "Reasons, view and storage"): the original position is this side's whole history in both
    const c = g ? (g.over?.undoPly ?? this.#commonPlyOf(g)) : null;
    if (!g || g.phase !== 'over' || c === null || g.finalMoves === null) return null;
    const ply = from === 'common' ? c : g.finalMoves.length;
    // the side that restarts is the host of the new game and keeps its seat; the contact keeps its seat, and the AI seat stays where it was
    const seats = Array.from({ length: g.players }, (_, i): SeatChoice => (
      i === g.localSeat ? { kind: 'me' } : i === g.aiSeat ? { kind: 'ai', strength: g.aiStrength } : { kind: 'contact', contactId: g.contactId }
    ));
    return { contactId: g.contactId, variant: { ...g.variant }, hostSeat: g.localSeat, seats, start: g.finalMoves.slice(0, ply), ply };
  }

  /**
   * After a game of three people ended because one guest declined or did not answer (spec, "Invitation with two guests", rule 6): the offer of the same game with the
   * AI on that guest's seat, as the arguments of `challenge`. `null` unless the loaded game is such a game.
   */
  aiOffer(strength = 2): { variant: OnlineVariant; seats: SeatChoice[]; start: number[] } | null {
    return this.#mesh?.aiOffer(strength) ?? null;
  }

  /** The first START of the game was sent (host) or honoured (guest). */
  #hasStarted(g: Loaded): boolean {
    return g.role === 'host' ? g.lastAttemptAt !== null || g.session !== null : g.lastStartHonouredAt !== null || g.session !== null || g.expected !== null;
  }

  async resume(gameId: string): Promise<void> {
    this.#requireActive();
    const rec = await this.#d.store.getGame(gameId);
    if (rec && isMeshRecord(rec)) return this.#resumeMesh(rec);
    const own = rec ? contactOfRecord(rec) : null;
    if (!rec || rec.status !== 'running' || own === null || own.contactId === null) throw new Error('no suspended game');
    if (this.#busy()) throw new Error('another game is loaded');
    this.#mesh = null; // a game of three people that is over makes room
    const variant = toVariant(rec.variant, rec.players);
    if (!(await this.#d.ensureVariant(variant))) throw new Error('the engine cannot play this variant');
    this.#requireActive();
    if (this.#busy()) throw new Error('another game is loaded'); // another operation may have loaded a game during the await
    const gameBytes = base64urlDecodeBytes(rec.id);
    let stored: number[] | null = null;
    try {
      stored = decodeMoves(rec.moves, moveLimit(variant));
    } catch {
      /* a damaged text: the game ends as `local-error` below */
    }
    const g = this.#newLoaded(own.contactId, gameBytes, rec.role, rec.variant, seatingOf(rec), 'waiting', stored?.slice(0, rec.startPly) ?? [], own.label);
    // the levels and the window of the next local move come back with the record (spec, "The level of a move": the window starts at `resume()`)
    g.levels = (stored !== null ? decodeLevels(rec.help, stored.length) : null) ?? [];
    g.pendingHelp = Math.max(rec.pendingHelp, g.pendingHelp) as LevelCode;
    g.stored = true;
    g.helloPassed = true;
    g.relayOnly = false; // kept in memory only: a session before the reload may have sent an address (`GameView.relayOnly`)
    g.createdAt = rec.createdAt;
    g.since = this.#d.clock.now();
    g.episode = true;
    g.auto = true;
    g.confirmed = { text: rec.moves, help: rec.help, moves: [] };
    this.#game = g;
    this.#suspended = this.#suspended.filter((s) => s.gameId !== gameId);
    g.releaseNeed = this.#d.online.need('game');
    const c = this.#d.controller;
    try {
      const moves = stored;
      if (moves === null) throw new RangeError('the stored moves are damaged');
      g.confirmed = { text: rec.moves, help: rec.help, moves };
      await c.loadGame(moves, { seats: this.#seats(g), variant });
    } catch {
      // the controller keeps the game it had; the record and END carry the stored moves
      this.#emit();
      await this.#endGame(g, { reason: 'local-error', end: 'left', controller: null });
      return;
    }
    if (this.#gone(g)) return;
    g.held = true;
    if (c.state.error) {
      this.#emit();
      await this.#endGame(g, { reason: 'local-error', end: 'left', controller: { kind: 'stopped' } });
      return;
    }
    this.#emit();
    this.#enterWaitingTimers(g);
    if (g.role === 'guest') this.#sendRetry(g);
    this.#kickAi(g); // the AI seat may be on turn: the host moves for it while the link waits
  }

  /**
   * "Resume" of a suspended game of three people (spec, Part E): the game starts at once, with every link waiting, and only the links of this side start again. The moves and
   * the levels come from the record, and so does the window of the next local move.
   */
  async #resumeMesh(rec: OnlineGameRecord): Promise<void> {
    if (rec.status !== 'running' || rec.seats.some((x) => x.kind === 'contact' && x.contactId === null)) throw new Error('no suspended game');
    if (this.#busy()) throw new Error('another game is loaded');
    const variant = toVariant(rec.variant, 3);
    if (!(await this.#d.ensureVariant(variant))) throw new Error('the engine cannot play this variant');
    this.#requireActive();
    if (this.#busy()) throw new Error('another game is loaded'); // another operation may have loaded a game during the await
    let moves: number[];
    try {
      moves = decodeMoves(rec.moves, moveLimit(variant));
    } catch {
      throw new Error('no suspended game'); // a record that does not decode is no game to resume
    }
    const levels = decodeLevels(rec.help, moves.length);
    if (levels === null) throw new Error('no suspended game');
    const local = localSeatOfRecord(rec);
    const peers = rec.seats.flatMap((x, i) => (x.kind === 'contact' ? [{ seat: i as Seat, contactId: x.contactId!, label: x.label }] : []));
    const mesh = new MeshGame(
      this.#meshEnv,
      {
        gameId: base64urlDecodeBytes(rec.id), variant: rec.variant, role: rec.role, hostSeat: rec.hostSeat, localSeat: local, peers, start: moves.slice(0, rec.startPly),
        stored: { moves, levels, pendingHelp: rec.pendingHelp, createdAt: rec.createdAt },
      },
      'started',
    );
    this.#game = null;
    this.#mesh = mesh;
    this.#suspended = this.#suspended.filter((x) => x.gameId !== rec.id);
    this.#emit();
    await mesh.resume();
  }

  relayChoice(choice: 'try-later' | 'direct-once'): void {
    if (this.#active && this.#mesh?.live) return this.#mesh.relayChoice(choice);
    const g = this.#game;
    if (!this.#active || !g || (g.phase !== 'starting' && g.phase !== 'waiting')) return;
    g.relayBusy = null;
    g.relayRestartAt = null;
    if (choice === 'try-later') {
      if (g.phase === 'starting') void this.#endGame(g, { reason: 'not-started', detail: 'cancelled', cancel: 'start-failed', controller: null });
      else g.auto = false;
      this.#emit();
      return;
    }
    g.directOnce = true;
    this.#emit();
    this.#demand(g);
  }

  listGames(): Promise<OnlineGameRecord[]> {
    return this.#d.store.listGames();
  }

  /** Deletes every saved game; a running game stays (spec, "Retention of saved games", "By the player"). */
  async deleteAllGames(): Promise<void> {
    if (!this.#active) return;
    await this.#d.store.deleteAllGames();
  }

  async deleteGame(gameId: string): Promise<void> {
    if (!this.#active) return;
    const rec = await this.#d.store.getGame(gameId);
    if (rec?.status !== 'over') return;
    await this.#d.store.deleteGame(gameId);
  }

  shutdown(): void {
    if (this.#dead) return;
    this.#dead = true;
    for (const off of this.#offs) off();
    this.#offs = [];
    this.#teardown();
    this.#listeners.clear();
  }

  // ---- state helpers ----

  #requireActive(): void {
    if (!this.#active || this.#dead) throw new Error('this tab does not run online games');
  }

  /** The game left the stage: replaced, stopped or over. A method, so that the compiler does not carry a narrowed phase across an await. */
  #gone(g: Loaded): boolean {
    return this.#game !== g || g.phase === 'over';
  }

  #outgoing(): boolean {
    return this.#game?.phase === 'challenging' || this.#mesh?.phase === 'challenging';
  }

  #busy(): boolean {
    const g = this.#game;
    return (g !== null && g.phase !== 'over' && g.phase !== 'challenging') || (this.#mesh?.busy ?? false);
  }

  /** The name of the contact for the label of a record; a placeholder only if the contact is gone from the store already. */
  async #labelOf(contactId: string): Promise<string> {
    try {
      return (await this.#d.store.contacts()).find((c) => c.id === contactId)?.name ?? '?';
    } catch {
      return '?';
    }
  }

  #newLoaded(contactId: string, gameId: Bytes, role: 'host' | 'guest', variant: OnlineVariant, seating: Seating, phase: Phase, start: number[], label: string): Loaded {
    const now = this.#d.clock.now();
    // the window of the first local move starts when the game starts, with the level in force then (spec, "The level of a move")
    const pending = this.#levelInForce(null);
    return {
      contactId, gameId, idText: base64urlEncode(gameId), role, variant: { ...variant }, start: [...start], label, saved: true,
      players: seating.players, hostSeat: seating.hostSeat, guestSeat: seating.guestSeat, aiSeat: seating.aiSeat, aiStrength: seating.aiStrength,
      localSeat: role === 'host' ? seating.hostSeat : seating.guestSeat, peerSeat: role === 'host' ? seating.guestSeat : seating.hostSeat,
      owner: Array.from({ length: seating.players }, (_, i): 0 | 1 => (i === seating.hostSeat || i === seating.aiSeat ? 0 : 1)),
      me: role === 'host' ? 0 : 1, peer: role === 'host' ? 1 : 0, phase, sentAt: now, since: now, cause: 'lost', auto: true, relayBusy: null, relayRestartAt: null,
      stored: false, helloPassed: false, held: false, confirmed: null, createdAt: now, session: null, sessionState: null, sessionPhase: 'before-hello', syncSent: false, episode: false, offs: [], path: 'direct',
      interrupted: false, expected: null, chain: Promise.resolve(), queued: 0, knownLen: 0, ackQ: [], hiAck: 0, unconfirmed: false, directOnce: false, relayOnly: null, attempting: false, aiBusy: false,
      levels: start.map((): StoredLevel => 3), pendingHelp: pending, forcedAi: false, peerHelp: null, peerFresh: false, helpSent: null, helpSentAt: null, peerSync: null, mergedLen: 0,
      helpWin: new ArrivalWindow(FLOOD_MAX, FLOOD_WINDOW_MS), copyWin: new ArrivalWindow(FLOOD_MAX, FLOOD_WINDOW_MS), graceUntil: 0, maxAck: 0,
      compared: 0, finalMoves: null, rebuildAt: null, rebuildWanted: false,
      lastAutoAt: null, lastAttemptAt: null, lastStartHonouredAt: null, lastRetrySentAt: null, lastRetryHonouredAt: null, pendingStartSession: null,
      cancels: new Map(), releaseNeed: null, over: null,
    };
  }

  /** The person on this device plays `localSeat`; every other seat, the AI seat included, is a remote seat whose moves arrive over the link (spec, "Seat binding and validation"). */
  #seats(g: Loaded): ControllerSeat[] {
    return Array.from({ length: g.players }, (_, i): ControllerSeat => (i === g.localSeat ? 'human' : 'remote'));
  }

  /** The history of this game: empty until the game is on the controller (the first HELLO passed); the stored one if the controller holds another game. */
  #history(g: Loaded): number[] {
    if (this.#holds(g)) return [...this.#d.controller.state.history];
    return g.confirmed ? [...g.confirmed.moves] : [...g.start]; // before the first HELLO the game stands at its start position
  }

  /** The controller holds this game: it was loaded by this runner, and the seats and the variant are still those of the game. */
  #holds(g: Loaded): boolean {
    if (!g.held) return false;
    const s = this.#d.controller.state;
    const seats = this.#seats(g);
    return s.seats.length === seats.length && s.seats.every((x, i) => x === seats[i]) && variantKey(s.variant) === variantKey(toVariant(g.variant, g.players));
  }

  /** The app put another game on the controller: this game stops as a suspended game and leaves the controller alone (spec "Interplay", rule 4). */
  #onController(): void {
    this.#mesh?.onController();
    const g = this.#game;
    if (this.#dead || !g || !g.held || g.phase === 'over') return;
    if (!this.#holds(g)) this.#stopGame(g);
  }

  #boardOver(): boolean {
    const o = this.#d.controller.state.outcome;
    return o !== null && o.kind !== 'resigned' && o.kind !== 'stopped';
  }

  /** A loaded game that never was stored goes away without a trace. */
  #drop(g: Loaded): void {
    this.#clearTimers(g);
    g.releaseNeed?.();
    g.releaseNeed = null;
    if (this.#game === g) this.#game = null;
    this.#emit();
  }

  #teardown(): void {
    const g = this.#game;
    this.#mesh?.silence();
    for (const i of this.#incoming.values()) i.cancel();
    this.#incoming.clear();
    if (!g) return;
    this.#clearTimers(g);
    this.#detachSession(g, true);
    g.releaseNeed?.();
    g.releaseNeed = null;
  }

  #timer(g: Loaded, name: string, ms: number, run: () => void): void {
    g.cancels.get(name)?.();
    g.cancels.set(name, this.#d.clock.setTimer(ms, () => {
      g.cancels.delete(name);
      if (!this.#dead) run();
    }));
  }

  #untimer(g: Loaded, name: string): void {
    g.cancels.get(name)?.();
    g.cancels.delete(name);
  }

  #clearTimers(g: Loaded): void {
    for (const c of g.cancels.values()) c();
    g.cancels.clear();
  }

  #sleep(ms: number): Promise<void> {
    return new Promise((resolve) => this.#d.clock.setTimer(ms, resolve));
  }

  /** The loaded game's work, one at a time. */
  #serial<T>(g: Loaded, work: () => Promise<T>): Promise<T> {
    const run = g.chain.then(work);
    g.chain = run.then(() => undefined, () => undefined);
    return run;
  }

  // ---- connection, tabs, store ----

  #onConnection(kind: string): void {
    const follower = kind === 'follower';
    if (follower && this.#active) {
      this.#active = false;
      this.#mesh?.silence(); // the record stays `running`: the game is suspended for the new leader
      const g = this.#game;
      if (g) {
        // the game stops here and is a suspended game for the new leader: it stays `running` in the store
        this.#stopGame(g, false);
      }
      for (const i of this.#incoming.values()) i.cancel();
      this.#incoming.clear();
    } else if (!follower && !this.#active) {
      this.#active = true;
      void this.#refreshSuspended();
    }
    this.#emit();
  }

  async #refreshSuspended(): Promise<void> {
    const list = await this.#d.store.listGames();
    if (this.#dead) return;
    const loaded = this.#mesh?.live ? this.#mesh.idText : this.#game?.idText;
    // the contact that the list names: the only one of a game of two or with an AI seat; in a game of three people the host for a guest, and the first contact for the host
    this.#suspended = list.flatMap((r) => {
      const contacts = r.seats.flatMap((x, i) => (x.kind === 'contact' ? [{ id: x.contactId, seat: i }] : []));
      const named = (r.role === 'guest' ? contacts.find((c) => c.seat === r.hostSeat) : contacts[0]) ?? null;
      return r.status === 'running' && r.id !== loaded && named !== null && contacts.every((c) => c.id !== null) ? [{ contactId: named.id!, gameId: r.id, updatedAt: r.updatedAt }] : [];
    });
    this.#emit();
  }

  async #onStoreChange(what: string): Promise<void> {
    const g = this.#game;
    if (this.#dead || !this.#active) return;
    const mesh = this.#mesh;
    if (what === 'identity' || what === 'deleted') {
      if (g && g.phase !== 'over' && g.phase !== 'challenging') await this.#endLeft(g);
      if (mesh?.live) await mesh.leave();
      return;
    }
    if (what === 'contacts') {
      const contacts = await this.#d.store.contacts();
      // a game of three people cannot go on without one of its contacts
      if (mesh?.live && !mesh.contactIds.every((id) => contacts.some((c) => c.id === id))) await mesh.contactGone();
      else if (mesh?.live) mesh.contactsChanged(contacts);
      await this.#refreshBlocked(contacts);
    }
    if (what === 'contacts' && g && g.phase !== 'over') {
      const contacts = await this.#d.store.contacts();
      if (!this.#gone(g) && !contacts.some((c) => c.id === g.contactId)) {
        if (g.phase === 'challenging' || g.phase === 'starting') await this.#endGame(g, { reason: 'not-started', detail: 'cancelled', controller: null });
        else await this.#endLeft(g);
      }
    }
  }

  #endLeft(g: Loaded): Promise<void> {
    return this.#endGame(g, { reason: 'left', by: g.localSeat, message: { type: 'leave', ply: g.knownLen }, end: 'left', closeReason: 'player-left', controller: { kind: 'stopped' } });
  }

  async #endSuspendedGames(): Promise<void> {
    for (const s of [...this.#suspended]) await this.#leaveSuspended(s.gameId);
  }

  async #leaveSuspended(gameId: string): Promise<void> {
    const rec = await this.#d.store.getGame(gameId);
    if (!rec || rec.status !== 'running') return;
    const now = this.#d.clock.now();
    if (rec.contactIds.length === 0) return;
    try {
      await this.#d.store.putGame({ ...rec, status: 'over', end: { reason: 'left', at: now }, updatedAt: now });
    } catch {
      /* the record stays running; the END below still tells the peer */
    }
    this.#suspended = this.#suspended.filter((s) => s.gameId !== gameId);
    this.#emit();
    const moves = decodeMoves(rec.moves, moveLimit(toVariant(rec.variant, rec.players)));
    // every contact of the game learns that it ended: the one of a game of two, both of a game of three people
    for (const contactId of rec.contactIds) {
      await this.#sendSignal(contactId, {
        type: 'end', gameId: base64urlDecodeBytes(rec.id), kind: 'left', by: localSeatOfRecord(rec), moves, levels: decodeLevels(rec.help, moves.length) ?? moves.map((): StoredLevel => 0),
      });
    }
  }

  // ---- sending ----

  #channelOf(contactId: string): Bytes {
    let c = this.#channels.get(contactId);
    if (!c) {
      c = this.#d.ids.newChannelId();
      this.#channels.set(contactId, c);
    }
    return c;
  }

  /** One app signal to a contact; the sends to one contact go one after the other, so that P4's sequence numbers arrive in order. */
  #sendSignal(contactId: string, signal: AppSignal): Promise<'sent' | 'offline' | 'hidden' | 'not-connected'> {
    const { type, payload } = encodeSignal(signal);
    const sessionId = this.#channelOf(contactId);
    const prev = this.#sendChains.get(contactId) ?? Promise.resolve();
    const run = prev.then(() => this.#d.online.sendAppSignal(contactId, type, sessionId, payload)).catch(() => 'not-connected' as const);
    this.#sendChains.set(contactId, run);
    return run;
  }

  async #send(g: Loaded, s: PeerSessionLike, m: GameMessage): Promise<boolean> {
    if (g.session !== s) return false;
    try {
      await s.send(encodeMessage(m));
      return true;
    } catch {
      return false;
    }
  }

  // ---- incoming app signals ----

  async #onSignal(contactId: string, type: number, payload: string, arrivedAt: number): Promise<void> {
    if (!this.#active || this.#dead) return;
    const parsed = parseSignal(type, payload);
    if (parsed.kind === 'drop') return;
    if (parsed.kind === 'unsupported-challenge') {
      if (this.#rates.take(contactId, 'decline-version', this.#d.clock.now())) await this.#sendSignal(contactId, { type: 'decline', gameId: parsed.gameId, reason: 'unsupported' });
      return;
    }
    const s = parsed.signal;
    // the signals of a game of three people go to its game; a contact that is no co-player never reaches it
    const mesh = this.#mesh;
    if (mesh && s.type !== 'challenge' && mesh.involves(contactId, s.gameId)) {
      switch (s.type) {
        case 'accept':
          return mesh.onAccept(contactId);
        case 'decline':
          return mesh.onDecline(contactId, s.reason);
        case 'cancel':
          return mesh.onCancel(contactId);
        case 'start':
          if (mesh.phase === 'over') return this.#replyEnd(contactId, s.gameId); // a game that is over answers a START or RETRY with its END, loaded or not
          return mesh.onStart(contactId, s.sessionId);
        case 'retry':
          if (mesh.phase === 'over') return this.#replyEnd(contactId, s.gameId);
          return mesh.onRetry(contactId);
        case 'end':
          return mesh.onEnd(contactId, s);
      }
    }
    switch (s.type) {
      case 'challenge':
        return this.#onChallenge(contactId, s, arrivedAt);
      case 'accept':
        return this.#onAccept(contactId, s.gameId);
      case 'decline':
        return this.#onDecline(contactId, s);
      case 'cancel':
        return this.#onCancel(contactId, s.gameId);
      case 'start':
        return this.#onStart(contactId, s);
      case 'retry':
        return this.#onRetry(contactId, s.gameId);
      case 'end':
        return this.#onEnd(contactId, s);
    }
  }

  #own(contactId: string, gameId: Bytes): Loaded | null {
    const g = this.#game;
    return g && g.contactId === contactId && hexOf(g.gameId) === hexOf(gameId) ? g : null;
  }

  async #onChallenge(contactId: string, c: Extract<AppSignal, { type: 'challenge' }>, arrivedAt: number): Promise<void> {
    const now = this.#d.clock.now();
    const idText = base64urlEncode(c.gameId);
    if (this.#game?.idText === idText || this.#mesh?.idText === idText || (await this.#d.store.getGame(idText))) return; // a game of that ID exists: a replay
    // this build cannot show a co-guest: the answer is the same for every co-guest, so it reveals nothing of this side's contacts (ADR 0006, "Who learns what")
    if (c.third.kind === 'person' && !this.#d.threePeople) {
      if (this.#rates.take(contactId, 'decline-unsupported', now)) await this.#sendSignal(contactId, { type: 'decline', gameId: c.gameId, reason: 'unsupported' });
      return;
    }
    // a game of three people: the co-guest is named by its fingerprint, which is neither this side's nor the host's (spec, "The CHALLENGE": the receiver drops the signal otherwise)
    let co: Incoming['co'] = null;
    let blocked: Incoming['blocked'] = null;
    if (c.third.kind === 'person') {
      const [identity, contacts] = await Promise.all([this.#d.store.identity(), this.#d.store.contacts()]);
      const same = (a: Bytes, b: Bytes): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
      const host = contacts.find((x) => x.id === contactId);
      if (same(c.third.fingerprint, identity.fp) || (host && same(c.third.fingerprint, host.fp))) return;
      const coId = contactIdOfFingerprint(c.third.fingerprint);
      const known = contacts.find((x) => x.id === coId);
      co = { contactId: coId, name: known?.name ?? null };
      blocked = known === undefined ? 'not-a-contact' : known.hidePresence === true ? 'hidden' : null;
    }
    // a copy of a CHALLENGE that is listed already: the first one stays, and its answer window counts from its own arrival (spec, "Retries without double processing")
    if (this.#incoming.get(contactId)?.idText === idText) return;
    if (this.#busy()) {
      if (this.#rates.take(contactId, 'decline-busy', now)) await this.#sendSignal(contactId, { type: 'decline', gameId: c.gameId, reason: 'busy' });
      return;
    }
    // glare, for every pair of kinds: the side with the smaller fingerprint keeps its own challenge; the other yields, but only once it
    // knows that it will list the peer's challenge (spec rule 9), so the checks below run before the own challenge is withdrawn
    const own = this.#game;
    const ownMesh = this.#mesh;
    let yields: Loaded | MeshGame | null = null;
    if ((own && own.phase === 'challenging' && own.contactId === contactId) || (ownMesh && ownMesh.phase === 'challenging' && ownMesh.hasContact(contactId))) {
      const [identity, contacts] = await Promise.all([this.#d.store.identity(), this.#d.store.contacts()]);
      const peer = contacts.find((x) => x.id === contactId);
      if (!peer || keepsOwnChallenge(identity.fp, peer.fp)) return;
      yields = own && own.phase === 'challenging' && own.contactId === contactId ? own : ownMesh;
      if (yields === own ? this.#game !== own || own!.phase !== 'challenging' : this.#mesh !== ownMesh || ownMesh!.phase !== 'challenging') return;
    }
    if (this.#busy()) return;
    const existing = this.#incoming.get(contactId);
    if (!existing && this.#incoming.size >= MAX_INCOMING) return;
    // rule 3: the rate stamp comes first; the replay of a start position (rule 13) is bounded by it, one per contact in 10,000 ms
    if (!this.#rates.take(contactId, 'prompt', this.#d.clock.now())) return;
    const variant = toVariant(c.variant, c.players);
    const unsupported = async (): Promise<void> => {
      if (this.#rates.take(contactId, 'decline-unsupported', this.#d.clock.now())) await this.#sendSignal(contactId, { type: 'decline', gameId: c.gameId, reason: 'unsupported' });
    };
    if (!(await this.#d.ensureVariant(variant))) return unsupported();
    // rule 13: a start position from a peer is input that may be hostile; only a playable one reaches the view
    if (c.start.length > 0 && (await this.#d.checkPosition(variant, c.start)) !== 'playable') return unsupported();
    if (!this.#active || this.#dead || this.#busy()) return;
    if (yields) {
      const stillOut = yields instanceof MeshGame ? this.#mesh === yields && yields.phase === 'challenging' : this.#game === yields && yields.phase === 'challenging';
      if (!stillOut) return; // the own challenge was answered or ended while the checks ran
      if (arrivedAt + ANSWER_WINDOW_MS - this.#d.clock.now() <= 0) return;
      // the host that yields withdraws its whole game (rule 7): CANCEL to both guests
      if (yields instanceof MeshGame) yields.cancelChallenge('crossed');
      else await this.#endGame(yields, { reason: 'not-started', detail: 'crossed', cancel: 'withdrawn', controller: null });
      if (this.#busy()) return;
    }
    // rule 5 and owner decision R3: the window counts from the ARRIVAL; what the checks took is gone from it
    const left = arrivedAt + ANSWER_WINDOW_MS - this.#d.clock.now();
    if (left <= 0) return;
    this.#incoming.get(contactId)?.cancel();
    const cancel = this.#d.clock.setTimer(left, () => {
      const inc = this.#incoming.get(contactId);
      if (inc?.idText === idText) {
        this.#incoming.delete(contactId);
        this.#emit();
        // a prompt that could not be accepted ends like a refusal, so the host cannot tell a missing contact from a decline (rule 3)
        if (inc.blocked !== null) void this.#sendSignal(contactId, { type: 'decline', gameId: inc.gameId, reason: 'declined' });
      }
    });
    const seating: Seating = {
      players: c.players, hostSeat: c.hostSeat, guestSeat: c.yourSeat,
      aiSeat: c.third.kind === 'ai' ? 3 - c.hostSeat - c.yourSeat : NO_SEAT, aiStrength: c.third.kind === 'ai' ? c.third.strength : 0,
    };
    this.#incoming.set(contactId, { contactId, gameId: c.gameId, idText, variant: c.variant, seating, start: c.start, arrivedAt, cancel, co, blocked });
    this.#emit();
  }

  #removeIncoming(contactId: string): void {
    this.#incoming.get(contactId)?.cancel();
    this.#incoming.delete(contactId);
  }

  /** The contacts changed: a prompt of three people may be acceptable now (the player turned off the hiding, or paired with the co-guest), or no longer. */
  async #refreshBlocked(contacts: { id: string; name: string; hidePresence?: boolean }[]): Promise<void> {
    let changed = false;
    for (const inc of this.#incoming.values()) {
      if (!inc.co) continue;
      const known = contacts.find((x) => x.id === inc.co!.contactId);
      const blocked: Incoming['blocked'] = known === undefined ? 'not-a-contact' : known.hidePresence === true ? 'hidden' : null;
      if (blocked !== inc.blocked || (known?.name ?? null) !== inc.co.name) {
        inc.blocked = blocked;
        inc.co = { contactId: inc.co.contactId, name: known?.name ?? null };
        changed = true;
      }
    }
    if (changed) this.#emit();
  }

  async #onAccept(contactId: string, gameId: Bytes): Promise<void> {
    const g = this.#own(contactId, gameId);
    const now = this.#d.clock.now();
    if (g && g.phase === 'challenging' && g.role === 'host') {
      if (!answerCounts(g.sentAt, now)) return;
      this.#untimer(g, 'answer');
      g.pendingHelp = this.#levelInForce(g); // the game starts now: the window of the first move opens with the level in force
      g.phase = 'starting';
      g.since = now;
      this.#timer(g, 'start', START_WINDOW_MS, () => this.#startFailed(g));
      this.#emit();
      this.#kickAuto(g);
      return;
    }
    if (g && g.phase !== 'over') return; // a game of this ID runs already: a replayed ACCEPT
    if (this.#rates.take(contactId, 'cancel-reply', now)) await this.#sendSignal(contactId, { type: 'cancel', gameId, reason: 'no-answer' });
  }

  #onDecline(contactId: string, s: Extract<AppSignal, { type: 'decline' }>): void {
    const g = this.#own(contactId, s.gameId);
    if (!g || g.phase !== 'challenging' || !answerCounts(g.sentAt, this.#d.clock.now())) return;
    void this.#endGame(g, { reason: 'not-started', detail: s.reason, controller: null });
  }

  #onCancel(contactId: string, gameId: Bytes): void {
    const inc = this.#incoming.get(contactId);
    if (inc && hexOf(inc.gameId) === hexOf(gameId)) {
      this.#removeIncoming(contactId);
      this.#emit();
      return;
    }
    const g = this.#own(contactId, gameId);
    if (g && g.phase === 'starting' && !g.helloPassed) void this.#endGame(g, { reason: 'not-started', detail: 'opponent-cancelled', controller: null });
  }

  async #onStart(contactId: string, s: Extract<AppSignal, { type: 'start' }>): Promise<void> {
    const g = this.#own(contactId, s.gameId);
    const now = this.#d.clock.now();
    if (!g || g.phase === 'over') return this.#replyEnd(contactId, s.gameId);
    if (g.role !== 'guest' || g.phase === 'challenging') return;
    // a copy of the START that this side honours or has honoured: its session is open, or its offer is awaited; nothing changes (R13)
    const id = hexOf(s.sessionId);
    if (g.expected === id || (g.session !== null && hexOf(g.session.sessionId) === id)) return;
    if (g.lastStartHonouredAt !== null && now - g.lastStartHonouredAt < START_HONOUR_MS) return;
    // the `room.open` of the new session counts against the budget of this side: a START over it is honoured when a slot is free, not dropped
    const slot = this.#budget.slotAt(now);
    if (slot > now) {
      g.pendingStartSession = s.sessionId; // the latest START that waits is the one that counts
      this.#timer(g, 'start-budget', slot - now, () => {
        const sid = g.pendingStartSession;
        g.pendingStartSession = null;
        if (sid && this.#game === g && g.phase !== 'over') this.#honourStart(g, sid);
      });
      return;
    }
    this.#honourStart(g, s.sessionId);
  }

  #honourStart(g: Loaded, sessionId: Bytes): void {
    const now = this.#d.clock.now();
    g.lastStartHonouredAt = now;
    this.#budget.spend(now);
    if (g.session) {
      this.#closeSession(g, g.session, 'normal');
      this.#toWaitingIfPlaying(g);
    }
    g.expected = hexOf(sessionId);
    this.#d.online.expectOffer(g.contactId, sessionId, now, { directOnce: g.directOnce });
  }

  async #onRetry(contactId: string, gameId: Bytes): Promise<void> {
    const g = this.#own(contactId, gameId);
    const now = this.#d.clock.now();
    if (!g || g.phase === 'over') return this.#replyEnd(contactId, gameId);
    if (g.role !== 'host' || g.phase === 'challenging') return;
    if (this.#attemptRunning(g)) return; // a copy of a RETRY while the attempt for this game runs, from START until its session opens or fails: nothing (R13)
    if (g.lastRetryHonouredAt !== null && now - g.lastRetryHonouredAt < RETRY_MS) return;
    g.lastRetryHonouredAt = now;
    this.#demand(g);
  }

  /** START or RETRY for a game that is over in the store: one END, at most one per contact in 10,000 ms. */
  async #replyEnd(contactId: string, gameId: Bytes): Promise<void> {
    const rec = await this.#d.store.getGame(base64urlEncode(gameId));
    if (!rec || rec.status !== 'over' || !rec.contactIds.includes(contactId) || !rec.end) return;
    const kinds: Partial<Record<StoredEndReason, EndKind>> = { board: 'finished', resigned: 'resigned', left: 'left', 'local-error': 'left', desync: 'desync', undone: 'undone' };
    // "END as a reply in a game of three people": a record with opponent-resigned or opponent-left answers with the stored `by`, because the side that ended the game may not be the one that
    // asks. The record of a game of two people (or with the AI seat) holds none: the peer itself ended that game, and gets no reply.
    // `opponent-undid` follows the same rule (help spec, Part G, "What a receiver does", rule 6)
    const ended = rec.end.reason === 'opponent-resigned' || rec.end.reason === 'opponent-left' || rec.end.reason === 'opponent-undid';
    const kind = ended ? (rec.end.by === undefined ? undefined : rec.end.reason === 'opponent-resigned' ? 'resigned' : rec.end.reason === 'opponent-left' ? 'left' : 'undone') : kinds[rec.end.reason];
    if (kind === undefined) return;
    if (!this.#rates.take(contactId, 'end-reply', this.#d.clock.now())) return;
    const all = decodeMoves(rec.moves, moveLimit(toVariant(rec.variant, rec.players)));
    const moves = kind === 'undone' ? all.slice(0, rec.end.undoPly) : all; // the position after the take-back, not the history that was taken back
    await this.#sendSignal(contactId, {
      type: 'end', gameId, kind, by: kind === 'finished' ? NO_SEAT : (rec.end.by ?? localSeatOfRecord(rec)), moves, levels: (decodeLevels(rec.help, all.length) ?? all.map((): StoredLevel => 0)).slice(0, moves.length),
    });
  }

  async #onEnd(contactId: string, e: Extract<AppSignal, { type: 'end' }>): Promise<void> {
    const g = this.#own(contactId, e.gameId);
    if (!g || g.phase === 'challenging') return;
    // the history of an END must hold one level per move, "not recorded" only for the start position, and a seat that exists (a game of two players)
    const hist: History = { moves: e.moves, levels: e.levels };
    if (e.moves.length > moveLimit(toVariant(g.variant, g.players)) || e.levels.some((l, i) => l === 3 && i >= g.start.length)) return;
    if (e.by !== NO_SEAT && e.by >= g.players) return;
    // help spec, Part G, "What a receiver does", rule 1: an END `undone` names the co-player that took back, after a move of its own: not 0xFF, not this side, not the AI seat, a point at or after the start
    // position, and the seat on turn there is `by`
    if (e.kind === 'undone' && (e.by !== g.peerSeat || e.moves.length < g.start.length || e.moves.length % g.players !== e.by)) return;
    if (g.phase === 'over') {
      // after a desync the histories of later ENDs still raise the peer's confirmed ply; nothing stored changes (spec, "Confirmed ply and common position")
      if (g.over?.reason === 'desync' && g.finalMoves !== null) {
        const local: History = { moves: g.finalMoves, levels: g.levels.slice(0, g.finalMoves.length) };
        const common = commonPrefix(local, hist);
        if (common > g.compared) {
          g.compared = common;
          this.#emit();
        }
      }
      return;
    }
    if (!g.stored) {
      await this.#endGame(g, { reason: 'not-started', detail: 'opponent-cancelled', controller: null });
      return;
    }
    await this.#serial(g, async () => {
      if (this.#gone(g)) return;
      const merged = await this.#merge(g, hist);
      if (merged !== 'ok' || this.#gone(g)) return;
      switch (e.kind) {
        case 'resigned':
          return this.#endGame(g, { reason: 'opponent-resigned', by: e.by, controller: { kind: 'resigned', side: g.peerSeat } });
        case 'left':
          return this.#endGame(g, { reason: 'opponent-left', by: e.by, controller: { kind: 'stopped' } });
        case 'desync':
          return this.#endGame(g, { reason: 'desync', detail: 'peer-reported', by: e.by, cause: null, controller: { kind: 'stopped' } });
        case 'undone':
          return this.#endGame(g, { reason: 'opponent-undid', by: e.by, undoPly: e.moves.length, controller: { kind: 'stopped' } });
        case 'finished':
          if (this.#boardOver()) return this.#finishBoard(g, false);
          return this.#endGame(g, { reason: 'desync', detail: 'rules', cause: 'rules', by: null, controller: { kind: 'stopped' } });
      }
    });
  }

  // ---- merge ----

  /** The history of the loaded game with its levels; one level per move. */
  #hist(g: Loaded): History {
    const moves = this.#history(g);
    return { moves, levels: g.levels.slice(0, moves.length) };
  }

  /**
   * Merges the peer's history into the controller. Ends the game itself on a conflict; returns whether the merge went through. Each added
   * move comes with its level and passes `GameController.play(move, 'remote')`; every level that is stored stays (forward only).
   */
  async #merge(g: Loaded, peer: History): Promise<'ok' | 'ended'> {
    const c = this.#d.controller;
    const limit = moveLimit(toVariant(g.variant, g.players));
    const rel = relateHistories(this.#hist(g), peer, limit);
    if (rel.kind === 'too-long') {
      await this.#violation(g, 'protocol', 'protocol');
      return 'ended';
    }
    g.compared = Math.max(g.compared, rel.common); // source 3 of the confirmed ply: what this comparison showed the peer to hold
    if (rel.kind === 'conflict') {
      await this.#violation(g, 'conflict', 'conflict');
      return 'ended';
    }
    if (rel.kind === 'peer-ahead') {
      for (const [i, move] of rel.extension.moves.entries()) {
        // an added move of a seat that this side owns is a conflict, the AI seat of the host included; one of the AI seat with a level other than `ai` is a violation
        const ply = c.state.history.length;
        const verdict = entryVerdict({ ply, level: rel.extension.levels[i]!, owner: g.owner, me: g.me, aiSeat: g.aiSeat });
        if (verdict !== 'ok') {
          await this.#violation(g, verdict, verdict);
          return 'ended';
        }
        try {
          await c.play(move, { remote: (ply % g.players) as Seat });
        } catch (e) {
          if (e instanceof IllegalMoveError) await this.#violation(g, 'conflict', 'conflict');
          else await this.#localError(g);
          return 'ended';
        }
        if (c.state.error) {
          await this.#localError(g);
          return 'ended';
        }
        if (this.#gone(g)) return 'ended';
        g.levels.push(rel.extension.levels[i]!);
      }
      const w = await this.#persist(g, 'running');
      if (w === 'failed') {
        await this.#localError(g);
        return 'ended';
      }
      if (w === 'refused') {
        this.#stopGame(g);
        return 'ended';
      }
    }
    return 'ok';
  }

  // ---- sessions ----

  #onIncomingSession(s: PeerSessionLike): void {
    if (this.#active && this.#mesh?.onIncomingSession(s)) return;
    const g = this.#game;
    if (!this.#active || !g || g.role !== 'guest' || g.phase === 'over' || g.phase === 'challenging') return;
    if (s.contactId !== g.contactId || g.expected === null || hexOf(s.sessionId) !== g.expected) return;
    g.expected = null;
    this.#attach(g, s);
  }

  #attach(g: Loaded, s: PeerSessionLike): void {
    this.#detachSession(g, false);
    g.session = s;
    g.sessionPhase = 'before-hello';
    // a new session starts with a fresh state: no move waits for an ACK, nothing was accepted or received yet (`Fresh` of Node.dfy)
    g.ackQ = [];
    g.hiAck = 0;
    g.peerSync = null;
    g.mergedLen = 0;
    g.helpSent = null;
    g.helpSentAt = null;
    g.helpWin = new ArrivalWindow(FLOOD_MAX, FLOOD_WINDOW_MS);
    g.copyWin = new ArrivalWindow(FLOOD_MAX, FLOOD_WINDOW_MS);
    g.graceUntil = 0;
    g.unconfirmed = false;
    g.interrupted = false;
    g.queued = 0;
    g.relayOnly = s.relayOnly && g.relayOnly !== false;
    g.offs.push(
      s.onState((st) => this.#onSessionState(g, s, st)),
      s.onMessage((body) => this.#onMessage(g, s, body)),
    );
    this.#onSessionState(g, s, s.state());
  }

  /** Stops listening to the game's session; `close` ends it too. */
  #detachSession(g: Loaded, close: boolean): void {
    for (const off of g.offs) off();
    g.offs = [];
    const s = g.session;
    g.session = null;
    g.peerFresh = false; // the peer's level is the last one that it reported, until the HELLO of the next session
    this.#untimer(g, 'sync');
    this.#untimer(g, 'help');
    if (s && close) void s.close('normal').catch(() => undefined);
  }

  #closeSession(g: Loaded, s: PeerSessionLike, reason: 'normal' | 'player-left'): void {
    if (g.session === s) this.#detachSession(g, false);
    void s.close(reason).catch(() => undefined);
  }

  #onSessionState(g: Loaded, s: PeerSessionLike, st: SessionState): void {
    if (this.#game !== g || g.session !== s || g.phase === 'over') return;
    g.sessionState = st;
    switch (st.kind) {
      case 'open':
        g.path = st.path;
        if (!this.#opened.has(s)) {
          this.#opened.add(s);
          this.#beginSync(g, s);
        } else if (g.interrupted) {
          g.interrupted = false;
          // an ICE restart ends: what it held comes in one burst, so arrivals do not count for a while (spec, open question 17, delegated: 5,000 ms)
          g.graceUntil = this.#d.clock.now() + FLOOD_GRACE_MS;
          this.#emit();
        }
        return;
      case 'interrupted':
        g.interrupted = true;
        this.#emit();
        return;
      case 'closed':
      case 'failed':
        // messages that arrived before the end are handled first
        void this.#serial(g, async () => {
          if (this.#game === g && g.session === s && g.phase !== 'over') this.#sessionEnded(g, s, st);
        });
        return;
      default:
        if (g.phase === 'starting') this.#emit();
    }
  }

  readonly #opened = new WeakSet<PeerSessionLike>();

  #beginSync(g: Loaded, s: PeerSessionLike): void {
    if (g.phase === 'starting' || g.phase === 'waiting') g.phase = 'syncing';
    g.relayBusy = null;
    g.relayRestartAt = null;
    g.syncSent = false;
    this.#timer(g, 'sync', SYNC_WINDOW_MS, () => {
      if (g.session !== s || g.phase !== 'syncing') return;
      this.#closeSession(g, s, 'normal');
      this.#sessionLost(g, 'lost', true, null);
    });
    this.#emit();
    // In the chain of the game: a move that is being stored is done first, so that SYNC holds only stored moves, and no answer to the peer's
    // HELLO or SYNC can go before the own SYNC. HELLO and SYNC are handed over back to back: P4 orders the records by call order, and `send`
    // resolves only after the record is sealed.
    void this.#serial(g, async () => {
      if (this.#game !== g || g.session !== s || g.phase !== 'syncing') return;
      const { moves, levels } = this.#hist(g);
      g.knownLen = moves.length;
      g.syncSent = true;
      const help = this.#levelInForce(g);
      g.helpSent = help;
      g.helpSentAt = this.#d.clock.now(); // the HELLO carries the level and counts as the first HELP of the session
      void this.#send(g, s, { type: 'hello', gameId: g.gameId, players: g.players, seat: g.localSeat, hostSeat: g.hostSeat, aiSeat: g.aiSeat, variant: g.variant, help });
      void this.#send(g, s, { type: 'sync', moves: [...moves], levels: [...levels] });
    }).catch(() => undefined);
  }

  /** How a session ends decides what follows (the table of "Sessions and reconnect"). */
  #sessionEnded(g: Loaded, s: PeerSessionLike, st: Extract<SessionState, { kind: 'closed' | 'failed' }>): void {
    this.#detachSession(g, false);
    this.#untimer(g, 'unconfirmed');
    g.ackQ = [];
    g.unconfirmed = false;
    g.interrupted = false;
    if (st.kind === 'closed' && st.reason === 'player-left') {
      void this.#endGame(g, { reason: 'opponent-left', by: g.peerSeat, controller: { kind: 'stopped' } });
      return;
    }
    let cause: 'lost' | 'relay-limit' | 'traffic' | 'hidden' = 'lost';
    let auto = true;
    let relayBusy: RelayLine | null = null;
    let restartAt: number | null = null;
    if (st.kind === 'closed') {
      cause = 'lost';
    } else if (st.cause === 'relay-limit' || st.cause === 'traffic') {
      cause = st.cause;
      auto = false;
    } else if (st.cause === 'relay-unavailable') {
      relayBusy = st.relayLine ?? 'D';
      restartAt = st.restartAt ?? null;
      auto = false;
    } else if (st.cause === 'hidden') {
      cause = 'hidden';
      auto = false;
    }
    g.relayRestartAt = restartAt;
    this.#sessionLost(g, cause, auto, relayBusy);
  }

  #sessionLost(g: Loaded, cause: 'lost' | 'relay-limit' | 'traffic' | 'hidden', auto: boolean, relayBusy: RelayLine | null): void {
    if (g.phase === 'starting' || (g.phase === 'syncing' && !g.helloPassed)) {
      // the first session ended before the peer's HELLO passed: the game stays `starting` and the host's attempts go on, 15,000 ms apart
      g.phase = 'starting';
      g.relayBusy = relayBusy;
      this.#emit();
      if (relayBusy === null) this.#kickAuto(g);
      return;
    }
    this.#toWaiting(g, cause, auto, relayBusy);
  }

  /**
   * The game waits. A phase of waiting begins when the game leaves `playing` (or is resumed) and lasts until a sync reaches the ACK: a session
   * that ends in `syncing` or that never opened does not begin a new one, so `since`, the 15,000 ms cadence and the 600,000 ms cutoff go on
   * (spec "Sessions and reconnect", item "Attempts").
   */
  #toWaiting(g: Loaded, cause: 'lost' | 'relay-limit' | 'traffic' | 'hidden', auto: boolean, relayBusy: RelayLine | null = null): void {
    if (g.phase === 'over') return;
    this.#untimer(g, 'sync');
    const continuing = g.episode;
    g.phase = 'waiting';
    g.cause = cause;
    g.relayBusy = relayBusy;
    if (continuing) {
      g.auto = auto && this.#d.clock.now() - g.since < AUTO_WINDOW_MS;
      this.#continueWaitingTimers(g);
    } else {
      g.episode = true;
      g.auto = auto;
      g.since = this.#d.clock.now();
      g.lastAutoAt = null;
      this.#enterWaitingTimers(g);
    }
    this.#emit();
  }

  /** The cutoff of the automatic attempts and the first attempt of the host. */
  #enterWaitingTimers(g: Loaded): void {
    this.#untimer(g, 'cutoff');
    if (!g.auto) return;
    this.#armCutoff(g, AUTO_WINDOW_MS);
    this.#kickAuto(g, true);
  }

  /** The waiting goes on after a session ended: the cutoff keeps its time, the next automatic attempt keeps the cadence. */
  #continueWaitingTimers(g: Loaded): void {
    if (!g.auto) {
      this.#untimer(g, 'cutoff');
      this.#untimer(g, 'auto');
      return;
    }
    if (!g.cancels.has('cutoff')) this.#armCutoff(g, AUTO_WINDOW_MS - (this.#d.clock.now() - g.since));
    this.#kickAuto(g);
  }

  #armCutoff(g: Loaded, ms: number): void {
    this.#timer(g, 'cutoff', ms, () => {
      if (g.phase === 'waiting' && g.auto) {
        g.auto = false;
        this.#untimer(g, 'auto');
        this.#emit();
      }
    });
  }

  // ---- attempts (host) ----

  /**
   * Runs the automatic attempt at once or when 15,000 ms since the last automatic one have passed, then keeps the cadence. No attempt of
   * any kind comes sooner than 2,000 ms after the one before (ADR 0006: 2 s between accepted offers), so an attempt that fails at once
   * cannot start the next one in the same instant.
   */
  #kickAuto(g: Loaded, first = false): void {
    if (g.role !== 'host') return;
    this.#untimer(g, 'auto');
    const eligible = g.phase === 'starting' || (g.phase === 'waiting' && g.auto);
    if (!eligible) return;
    const now = this.#d.clock.now();
    const cadence = first || g.lastAutoAt === null ? 0 : g.lastAutoAt + AUTO_ATTEMPT_MS - now;
    const floor = g.lastAttemptAt === null ? 0 : g.lastAttemptAt + DEMAND_ATTEMPT_MS - now;
    const wait = Math.max(0, cadence, floor);
    const run = (): void => {
      if (this.#game !== g || !(g.phase === 'starting' || (g.phase === 'waiting' && g.auto))) return;
      // over the `room.open` budget of this side the automatic attempt waits for a free slot; the cadence of 15,000 ms counts from the attempt that is made
      const at = this.#d.clock.now();
      const slot = this.#budget.slotAt(at);
      if (slot > at) {
        if (g.rebuildWanted) {
          g.rebuildAt = slot;
          this.#emit();
        }
        this.#timer(g, 'auto', slot - at, run);
        return;
      }
      g.lastAutoAt = at;
      void this.#attempt(g, 'auto');
      this.#timer(g, 'auto', AUTO_ATTEMPT_MS, () => this.#kickAuto(g));
    };
    if (wait === 0) run();
    else this.#timer(g, 'auto', wait, run);
  }

  /** An attempt on demand: "Reconnect" of the host or a RETRY of the guest; at most one in 2,000 ms. */
  #demand(g: Loaded): void {
    if (g.phase === 'over' || g.phase === 'challenging') return;
    if (g.role === 'guest') return this.#sendRetry(g);
    const now = this.#d.clock.now();
    if (g.lastAttemptAt !== null && now - g.lastAttemptAt < DEMAND_ATTEMPT_MS) return;
    void this.#attempt(g, 'demand');
  }

  #sendRetry(g: Loaded): void {
    const now = this.#d.clock.now();
    if (g.lastRetrySentAt !== null && now - g.lastRetrySentAt < RETRY_MS) return;
    g.lastRetrySentAt = now;
    void this.#sendSignal(g.contactId, { type: 'retry', gameId: g.gameId });
  }

  async #attempt(g: Loaded, kind: 'auto' | 'demand'): Promise<void> {
    if (g.attempting || g.role !== 'host' || g.phase === 'over' || g.phase === 'challenging') return;
    if (g.session && (g.session.state().kind !== 'closed' && g.session.state().kind !== 'failed')) {
      if (kind === 'auto') return;
      this.#closeSession(g, g.session, 'normal');
      this.#toWaitingIfPlaying(g);
      if (g.attempting) return; // closing the session started the automatic attempt of the waiting game: that one is this attempt
    }
    // the budget of this side: at most 4 `room.open` in 60,000 ms over all links; an attempt over it waits for a free slot instead of failing the session
    const now = this.#d.clock.now();
    const slot = this.#budget.slotAt(now);
    if (slot > now && kind !== 'auto') {
      if (g.rebuildWanted) {
        g.rebuildAt = slot;
        this.#emit();
      }
      if (!g.cancels.has('budget')) {
        this.#timer(g, 'budget', slot - now, () => {
          // an automatic attempt may have opened a session while this one waited: that session is the one wanted, not one to close again
          const k = g.session?.state().kind;
          if (g.session && k !== 'closed' && k !== 'failed') return;
          void this.#attempt(g, kind);
        });
      }
      return;
    }
    g.attempting = true;
    g.lastAttemptAt = now;
    try {
      const probe = await this.#d.online.probe(g.contactId);
      if (this.#gone(g) || probe !== 'online') return;
      const sessionId = this.#d.ids.newSessionId();
      const out = await this.#sendSignal(g.contactId, { type: 'start', gameId: g.gameId, sessionId });
      if (this.#gone(g) || out !== 'sent') return;
      this.#budget.spend(this.#d.clock.now());
      g.rebuildWanted = false;
      g.rebuildAt = null;
      const s = await this.#d.online.connect(g.contactId, sessionId, { directOnce: g.directOnce });
      if (this.#gone(g)) {
        void s.close('normal').catch(() => undefined);
        return;
      }
      this.#attach(g, s);
    } catch {
      /* the attempt failed; the next one follows by the rules */
    } finally {
      g.attempting = false;
    }
  }

  /** An attempt for this game runs: from the probe and START until its session opens or fails. */
  #attemptRunning(g: Loaded): boolean {
    if (g.attempting) return true;
    const k = g.session?.state().kind;
    return k === 'signalling' || k === 'connecting' || k === 'handshake';
  }

  #toWaitingIfPlaying(g: Loaded): void {
    if (g.phase === 'playing' || g.phase === 'syncing') this.#sessionLost(g, 'lost', true, null);
  }

  #startFailed(g: Loaded): void {
    if (this.#game !== g || g.phase !== 'starting') return;
    void this.#endGame(g, { reason: 'not-started', detail: 'start-failed', cancel: 'start-failed', controller: null });
  }

  // ---- messages of the session ----

  /**
   * Arrivals are not counted during an interruption and for `FLOOD_GRACE_MS` after it ends (open question 17). The transport reports `open` only after an
   * async path lookup, so a held burst can arrive while `interrupted` is still set and before `graceUntil` is.
   */
  #inGrace(g: Loaded): boolean {
    return g.interrupted || this.#d.clock.now() < g.graceUntil;
  }

  #onMessage(g: Loaded, s: PeerSessionLike, body: Uint8Array): void {
    if (this.#game !== g || g.session !== s || g.phase === 'over') return;
    // right after an interruption the bound is wider: an ICE restart delivers what it held in one burst (open question 17)
    const bound = this.#inGrace(g) ? MAX_QUEUED_MESSAGES * 8 : MAX_QUEUED_MESSAGES;
    if (g.queued >= bound) {
      void this.#violation(g, 'protocol', 'protocol');
      return;
    }
    g.queued++;
    const run = g.chain.then(() => this.#handle(g, s, body));
    g.chain = run.then(() => undefined, () => undefined).then(() => {
      g.queued--;
      // after every handled message, and so after the ACK that settles a link and after the ACK of a move of the peer: the AI seat may be on turn now, or a
      // check that found a message waiting is made again
      this.#kickAi(g);
    });
  }

  /** A copy that arrives: at most 10 within 5,000 ms on one session, outside the grace after an interruption (spec, "Rate limits for retries"). True when over the bound. */
  #copyFlood(g: Loaded): boolean {
    return g.copyWin.arrive(this.#d.clock.now(), this.#inGrace(g));
  }

  async #handle(g: Loaded, s: PeerSessionLike, body: Uint8Array): Promise<void> {
    if (this.#game !== g || g.session !== s || g.phase === 'over') return;
    const limit = moveLimit(toVariant(g.variant, g.players));
    const m = parseMessage(body, limit, g.start.length);
    if (m === null) return this.#violation(g, 'protocol', 'protocol');
    if (!allowedInPhase(g.sessionPhase, m.type)) return this.#violation(g, 'protocol', 'protocol');
    switch (m.type) {
      case 'hello':
        return this.#onHello(g, s, m);
      case 'sync':
        return this.#onSync(g, s, m);
      case 'ack':
        return this.#onAck(g, m.n);
      case 'move':
        return this.#onMove(g, s, m);
      case 'help':
        return this.#onHelp(g, m.help);
      case 'linked':
        return this.#violation(g, 'protocol', 'protocol'); // LINKED exists in games of three people only
      case 'resign':
      case 'leave': {
        // L - 1 to L with two players; L - 2 to L with an AI seat, because the host's move and the AI's move can both be in flight (finding F6)
        if (!acceptedPly(m.ply, this.#d.controller.state.history.length, g.aiSeat === NO_SEAT ? 1 : 2)) return this.#violation(g, 'protocol', 'protocol');
        const by = g.peerSeat;
        if (m.type === 'resign') return this.#endGame(g, { reason: 'opponent-resigned', by, controller: { kind: 'resigned', side: by } });
        return this.#endGame(g, { reason: 'opponent-left', by, controller: { kind: 'stopped' } });
      }
      case 'reject':
        return this.#endGame(g, { reason: 'desync', detail: 'peer-reported', by: g.peerSeat, cause: m.code, controller: { kind: 'stopped' } });
    }
  }

  /** The level that the peer reports counts as one HELP arrival: at most 10 within 5,000 ms. True when over the bound. */
  #helpFlood(g: Loaded): boolean {
    return g.helpWin.arrive(this.#d.clock.now(), this.#inGrace(g));
  }

  async #onHelp(g: Loaded, help: LevelCode): Promise<void> {
    if (this.#helpFlood(g)) return this.#violation(g, 'protocol', 'protocol');
    g.peerHelp = help;
    this.#emit();
  }

  async #onHello(g: Loaded, s: PeerSessionLike, m: Extract<GameMessage, { type: 'hello' }>): Promise<void> {
    const v = g.variant;
    // the sender's seat is the seat that this side binds to the link; the player count, the host seat and the AI seat are the game's
    const ok =
      hexOf(m.gameId) === hexOf(g.gameId) && m.players === g.players && m.seat === g.peerSeat && m.hostSeat === g.hostSeat && m.aiSeat === g.aiSeat &&
      m.variant.jump === v.jump && m.variant.rows === v.rows && m.variant.camps === v.camps;
    if (!ok) return this.#violation(g, 'mismatch', 'mismatch');
    if (g.sessionPhase !== 'before-hello') {
      // a copy of the HELLO: no change but its help byte, which counts as a HELP (spec, "Retries without double processing")
      if (this.#copyFlood(g) || this.#helpFlood(g)) return this.#violation(g, 'protocol', 'protocol');
      g.peerHelp = m.help;
      this.#emit();
      return;
    }
    if (!g.stored) {
      g.createdAt = this.#d.clock.now();
      try {
        // a new game starts empty; a continued one starts from exactly the moves of its CHALLENGE, on both sides (spec, "Session protocol", step 2)
        if (g.start.length === 0) await this.#d.controller.newGame({ seats: this.#seats(g), variant: toVariant(g.variant, g.players) });
        else await this.#d.controller.loadGame(g.start, { seats: this.#seats(g), variant: toVariant(g.variant, g.players) });
      } catch {
        return this.#endGame(g, { reason: 'local-error', by: g.localSeat, message: { type: 'leave', ply: 0 }, end: 'left', closeReason: 'player-left', controller: null });
      }
      if (this.#gone(g)) return;
      g.held = true; // the controller holds this game from here on
      // the engine failed to list the legal moves: nobody could move, and the peer's first legal MOVE would be blamed on the peer
      if (this.#d.controller.state.error) {
        return this.#endGame(g, { reason: 'local-error', by: g.localSeat, message: { type: 'leave', ply: 0 }, end: 'left', closeReason: 'player-left', controller: { kind: 'stopped' } });
      }
      g.stored = true;
      const w = await this.#persist(g, 'running');
      if (this.#gone(g)) return;
      if (w !== 'ok') return this.#localError(g);
    }
    g.helloPassed = true;
    g.peerHelp = m.help;
    g.peerFresh = true;
    this.#untimer(g, 'start');
    g.sessionPhase = 'after-hello';
    this.#queueHelp(g); // a level that changed since this side's HELLO goes out now
    this.#emit();
  }

  async #onSync(g: Loaded, s: PeerSessionLike, m: Extract<GameMessage, { type: 'sync' }>): Promise<void> {
    const peer: History = { moves: m.moves, levels: m.levels };
    if (g.sessionPhase !== 'after-hello') {
      // a SYNC after the peer's first one on this session: the first one again gets its ACK again; anything else is compared with the history
      if (this.#copyFlood(g)) return this.#violation(g, 'protocol', 'protocol');
      const local = this.#hist(g);
      g.compared = Math.max(g.compared, commonPrefix(local, peer));
      const v = syncCopyVerdict({ first: g.peerSync ?? local, local, incoming: peer, mergedLen: g.mergedLen });
      if (v.kind === 'violation') return this.#violation(g, v.code, v.code);
      if (v.kind === 'ack') await this.#send(g, s, { type: 'ack', n: v.n });
      return;
    }
    const r = await this.#merge(g, peer);
    if (r !== 'ok' || this.#gone(g) || g.session !== s) return;
    g.sessionPhase = 'after-sync';
    g.peerSync = peer;
    g.knownLen = this.#d.controller.state.history.length;
    g.mergedLen = g.knownLen;
    await this.#send(g, s, { type: 'ack', n: g.knownLen });
    if (this.#boardOver() && this.#game === g && g.phase !== 'over') await this.#finishBoard(g);
  }

  async #onAck(g: Loaded, n: number): Promise<void> {
    const v = ackVerdict({ phase: g.sessionPhase === 'after-sync' ? 'after-sync' : 'playing', n, mergedLen: g.mergedLen, hiAck: g.hiAck, queue: g.ackQ });
    switch (v.kind) {
      case 'violation':
        return this.#violation(g, 'protocol', 'protocol');
      case 'copy':
        if (this.#copyFlood(g)) return this.#violation(g, 'protocol', 'protocol');
        return;
      case 'settled':
        g.sessionPhase = 'playing';
        g.phase = 'playing';
        g.episode = false;
        g.hiAck = n;
        g.maxAck = Math.max(g.maxAck, n);
        g.ackQ = [];
        this.#untimer(g, 'sync');
        this.#queueHelp(g);
        this.#emit();
        return;
      case 'confirmed':
        g.ackQ.shift();
        g.hiAck = Math.max(g.hiAck, n);
        g.maxAck = Math.max(g.maxAck, n);
        if (g.ackQ.length === 0) {
          g.unconfirmed = false;
          this.#untimer(g, 'unconfirmed');
        }
        this.#emit();
    }
  }

  async #onMove(g: Loaded, s: PeerSessionLike, m: Extract<GameMessage, { type: 'move' }>): Promise<void> {
    const c = this.#d.controller;
    const verdict = moveVerdict({
      ply: m.ply, move: m.move, level: m.help, local: this.#hist(g), owner: g.owner, peer: g.peer, aiSeat: g.aiSeat, ackQueueLength: g.ackQ.length,
    });
    if (verdict.kind === 'reject') return this.#violation(g, verdict.code, verdict.detail);
    if (verdict.kind === 'copy') {
      // a move that this side has: the same ACK again, nothing else changes (R13)
      if (this.#copyFlood(g)) return this.#violation(g, 'protocol', 'protocol');
      await this.#send(g, s, { type: 'ack', n: verdict.ack });
      return;
    }
    try {
      await c.play(m.move, { remote: (m.ply % g.players) as Seat });
    } catch (e) {
      if (e instanceof IllegalMoveError) return this.#violation(g, 'illegal-move', 'illegal-move');
      return this.#localError(g);
    }
    if (c.state.error) return this.#localError(g);
    if (this.#gone(g)) return;
    g.levels.push(m.help);
    const w = await this.#persist(g, 'running');
    if (w === 'failed') return this.#localError(g);
    if (w === 'refused') return this.#stopGame(g);
    if (this.#gone(g)) return;
    g.knownLen = c.state.history.length;
    await this.#send(g, s, { type: 'ack', n: c.state.history.length });
    if (this.#boardOver()) await this.#finishBoard(g);
    this.#emit();
  }

  // ---- HELP (spec, "When HELP and the levels travel") ----

  /**
   * Tells the peer the level in force: at once if no HELLO or HELP of this session left in the last 1,000 ms, else when that time is over, with the
   * latest level only. Only on a session that has passed the peer's HELLO and has sent its own SYNC; a link without one gets the level with its next HELLO.
   */
  #queueHelp(g: Loaded): void {
    const s = g.session;
    if (!s || !g.syncSent || g.sessionPhase === 'before-hello' || g.phase === 'over') return;
    if (this.#levelInForce(g) === g.helpSent) {
      this.#untimer(g, 'help');
      return;
    }
    const now = this.#d.clock.now();
    const at = g.helpSentAt === null ? now : g.helpSentAt + HELP_SEND_MS;
    if (at <= now) return this.#sendHelp(g, s);
    this.#timer(g, 'help', at - now, () => {
      if (this.#game === g && g.session === s && g.phase !== 'over') this.#queueHelp(g);
    });
  }

  #sendHelp(g: Loaded, s: PeerSessionLike): void {
    this.#untimer(g, 'help');
    const level = this.#levelInForce(g);
    g.helpSent = level;
    g.helpSentAt = this.#d.clock.now();
    void this.#send(g, s, { type: 'help', help: level });
  }

  // ---- ending ----

  /** The peer broke a rule: REJECT with the code, END desync, and the game is over. */
  #violation(g: Loaded, code: RejectCode, detail: OverDetail): Promise<void> {
    return this.#endGame(g, {
      reason: 'desync',
      detail,
      by: g.localSeat,
      cause: code,
      message: { type: 'reject', ply: g.knownLen, code },
      end: 'desync',
      controller: { kind: 'stopped' },
    });
  }

  #localError(g: Loaded): Promise<void> {
    return this.#endGame(g, { reason: 'local-error', by: g.localSeat, message: { type: 'leave', ply: g.knownLen }, end: 'left', closeReason: 'player-left', controller: { kind: 'stopped' } });
  }

  /**
   * The common ply c of an ended game after a `desync` (spec, "Confirmed ply and common position"): the confirmed ply of the one co-player, from the
   * three sources, over the history that this side held at the end. `null` for every other reason.
   */
  #commonPlyOf(g: Loaded): number | null {
    if (g.over?.reason !== 'desync' || g.finalMoves === null) return null;
    return commonPly([
      confirmedPly({ start: g.start.length, length: g.finalMoves.length, owner: g.owner, peer: g.peer, maxAck: g.maxAck, compared: g.compared }),
    ]);
  }

  /** The board reports an outcome: END finished (also after a final MOVE or its ACK); `sendEnd` false when the peer told us. */
  #finishBoard(g: Loaded, sendEnd = true): Promise<void> {
    return this.#endGame(g, { reason: 'board', ...(sendEnd ? { end: 'finished' as const } : {}), controller: null });
  }

  /** Every end of a game passes here. Returns when the messages are handed to P4. */
  async #endGame(g: Loaded, spec: EndSpec): Promise<void> {
    if (g.phase === 'over' || this.#game !== g) return;
    const c = this.#d.controller;
    const session = g.session;
    const wasStored = g.stored;
    g.finalMoves = this.#history(g); // the common position of a desync is a prefix of it
    g.rebuildAt = null;
    g.rebuildWanted = false;
    g.phase = 'over';
    g.over = { reason: spec.reason, detail: spec.detail ?? null, by: spec.by ?? null, cause: spec.cause ?? null, undoPly: spec.undoPly ?? null };
    g.ackQ = [];
    g.unconfirmed = false;
    g.interrupted = false;
    this.#clearTimers(g);
    this.#detachSession(g, false);
    g.releaseNeed?.();
    g.releaseNeed = null;
    if (spec.controller && this.#holds(g) && !c.state.outcome) {
      try {
        c.end(spec.controller);
      } catch {
        /* the board has an outcome already */
      }
    }
    this.#emit();
    const work: Promise<unknown>[] = [];
    if (session) {
      work.push(
        (async () => {
          if (spec.message && g.syncSent) { // a message before the own HELLO and SYNC would break the order of the session
            try {
              await session.send(encodeMessage(spec.message));
            } catch {
              /* the session is gone */
            }
          }
          void session.close(spec.closeReason ?? 'normal').catch(() => undefined);
        })(),
      );
    }
    if (spec.end) {
      const { moves, levels } = this.#hist(g);
      const cut = spec.end === 'undone' ? spec.undoPly! : moves.length; // the position after a take-back, not the history that was taken back
      work.push(this.#sendSignal(g.contactId, { type: 'end', gameId: g.gameId, kind: spec.end, by: spec.end === 'finished' ? NO_SEAT : g.localSeat, moves: moves.slice(0, cut), levels: levels.slice(0, cut) }));
    }
    if (spec.cancel) work.push(this.#sendSignal(g.contactId, { type: 'cancel', gameId: g.gameId, reason: spec.cancel }));
    if (wasStored && STORED_REASONS.has(spec.reason)) work.push(this.#persist(g, 'over', { reason: spec.reason as StoredEndReason, at: this.#d.clock.now(), ...(spec.undoPly === undefined ? {} : { undoPly: spec.undoPly }) }));
    await Promise.all(work);
    void this.#refreshSuspended();
    if (wasStored) void this.#sweep();
    this.#emit();
  }

  /** The game stops without an end: the record stays `running` and is listed as suspended. */
  #stopGame(g: Loaded, refresh = true): void {
    if (this.#game !== g) return;
    this.#clearTimers(g);
    this.#detachSession(g, true);
    g.releaseNeed?.();
    g.releaseNeed = null;
    g.phase = 'over';
    this.#game = null;
    const c = this.#d.controller;
    if (!c.state.outcome && this.#holds(g)) {
      try {
        c.end({ kind: 'stopped' });
      } catch {
        /* over already */
      }
    }
    this.#emit();
    if (refresh) void this.#refreshSuspended();
    else void this.#refreshSuspendedLater();
  }

  async #refreshSuspendedLater(): Promise<void> {
    // a follower tab lists nothing; the new leader does
    this.#suspended = [];
    this.#emit();
  }

  async #persist(g: Loaded, status: 'running' | 'over', end: OnlineGameRecord['end'] = null): Promise<'ok' | 'refused' | 'failed'> {
    const now = this.#d.clock.now();
    // a controller that holds another game never gives the moves of this one
    const holds = this.#holds(g);
    const moves = holds ? [...this.#d.controller.state.history] : (g.confirmed?.moves ?? null);
    if (moves === null) return 'refused';
    // one level per move: a history and its levels that differ in length are a bug of this side, never written
    if (holds && g.levels.length !== moves.length) return 'failed';
    const text = holds || !g.confirmed ? encodeMoves(moves) : g.confirmed.text;
    const help = holds || !g.confirmed ? encodeLevels(g.levels) : g.confirmed.help;
    const seats = Array.from({ length: g.players }, (_, i): StoredSeat => (
      i === g.localSeat ? { kind: 'local' } : i === g.aiSeat ? { kind: 'ai', strength: g.aiStrength } : { kind: 'contact', contactId: g.contactId, label: g.label }
    ));
    const record: OnlineGameRecord = {
      id: g.idText, role: g.role, players: g.players, hostSeat: g.hostSeat, seats, contactIds: [g.contactId], variant: { ...g.variant },
      kind: g.start.length === 0 ? 'new' : 'continued', startPly: g.start.length,
      moves: text, help, pendingHelp: g.pendingHelp, status, end, createdAt: g.createdAt, updatedAt: now,
    };
    try {
      const r = await this.#d.store.putGame(record);
      if (r === 'quota') {
        // a move that cannot be stored ends the game as `local-error`; the write that ends a game leaves it over and unsaved (spec, "Retention of saved games")
        if (status === 'over') {
          g.saved = false;
          return 'ok';
        }
        return 'failed';
      }
      if (r !== 'stored') return 'refused';
      g.confirmed = { text, help, moves };
      return 'ok';
    } catch {
      return 'failed';
    }
  }
}

/** A stored game of three people: two contact seats. */
const isMeshRecord = (rec: Pick<OnlineGameRecord, 'players' | 'seats'>): boolean => rec.players === 3 && rec.seats.filter((x) => x.kind === 'contact').length === 2;

/** The contact of a stored game with one contact (two players, or an AI seat): its ID (`null` after the deletion) and the label; `null` for a game of three people, which has two. */
function contactOfRecord(rec: Pick<OnlineGameRecord, 'seats'>): { contactId: string | null; label: string } | null {
  const contacts = rec.seats.flatMap((x) => (x.kind === 'contact' ? [x] : []));
  return contacts.length === 1 ? { contactId: contacts[0]!.contactId, label: contacts[0]!.label } : null;
}

/** Who sits where in a stored game with one contact: the guest's seat is the one that is neither the host's nor the AI's. */
function seatingOf(rec: Pick<OnlineGameRecord, 'players' | 'hostSeat' | 'seats'>): Seating {
  const ai = aiOfRecord(rec);
  const aiSeat = ai ? ai.seat : NO_SEAT;
  const guestSeat = ([0, 1, 2] as const).find((seat) => seat < rec.players && seat !== rec.hostSeat && seat !== aiSeat)!;
  return { players: rec.players, hostSeat: rec.hostSeat, guestSeat, aiSeat, aiStrength: ai ? ai.strength : 0 };
}

function base64urlDecodeBytes(text: string): Bytes {
  // 22 characters of canonical base64url hold 16 bytes
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const ch of text) {
    acc = (acc << 6) | alphabet.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      out.push((acc >>> (bits - 8)) & 255);
      bits -= 8;
    }
    acc &= (1 << bits) - 1;
  }
  return Uint8Array.from(out);
}
