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
import { moveLimit, variantKey, withCamps, withRows } from '../../game/variant';
import type { Variant } from '../../game/variant';
import type { Bytes, Clock } from '../contract.ts';
import { encodeMessage, encodeSignal, parseMessage, parseSignal } from './codec.ts';
import type { Ids } from './ids.ts';
import {
  ANSWER_WINDOW_MS, HOST_ANSWER_WAIT_MS, AUTO_ATTEMPT_MS, AUTO_WINDOW_MS, DEMAND_ATTEMPT_MS, LEAVE_WAIT_MS, MAX_INCOMING, MAX_QUEUED_MESSAGES,
  RATE_MS, RETRY_MS, RateStamps, START_HONOUR_MS, START_WINDOW_MS, SYNC_WINDOW_MS, UNCONFIRMED_MS, answerCounts, keepsOwnChallenge,
} from './invitation.ts';
import { acceptedPly, allowedInPhase, moveVerdict, relateHistories } from './match.ts';
import type { SessionPhase } from './match.ts';
import type {
  AppSignal, CancelReason, EndKind, GameMessage, GameStorePort, GameView, OnlineGameRecord, OnlineGamesView, OnlineLike, OnlineVariant, OverDetail, OverReason,
  PeerSessionLike, RejectCode, RelayLine, SessionState, StoredEndReason,
} from './types.ts';

/** The store of P2 with the games extension; only the calls that P5 makes. */
export interface RunnerStore extends GameStorePort {
  identity(): Promise<{ fp: Bytes }>;
  contacts(): Promise<{ id: string; fp: Bytes; name: string }[]>;
  onChange(listener: (what: 'consent' | 'settings' | 'identity' | 'contacts' | 'pairings' | 'deleted') => void): () => void;
}

export interface RunnerDeps {
  online: OnlineLike;
  store: RunnerStore;
  controller: GameController;
  ensureVariant(variant: Variant): Promise<boolean>;
  /** Replays the moves with the engine under the variant (rule 13); never touches the controller's game. */
  checkPosition(variant: Variant, moves: readonly number[]): Promise<'playable' | 'illegal' | 'finished'>;
  clock: Clock;
  ids: Ids;
  /** `navigator.storage.estimate` where the browser has it, else null (retention under storage pressure). */
  estimate: (() => Promise<{ usage?: number; quota?: number }>) | null;
}

type Phase = 'challenging' | 'starting' | 'syncing' | 'playing' | 'waiting' | 'over';

interface Loaded {
  contactId: string;
  gameId: Bytes;
  idText: string;
  role: 'host' | 'guest';
  variant: OnlineVariant;
  hostSeat: Side;
  localSeat: Side;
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
  // the store
  stored: boolean;
  helloPassed: boolean;
  /** The controller holds this game: set when `newGame` (first HELLO) or `loadGame` (resume) went through. */
  held: boolean;
  /** The history that the store holds for this game, as the last write or the loaded record has it; what a controller that holds another game cannot give. */
  confirmed: { text: string; moves: number[] } | null;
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
  waitingAck: boolean;
  unconfirmed: boolean;
  directOnce: boolean;
  attempting: boolean;
  // rate stamps of this game
  lastAutoAt: number | null;
  lastAttemptAt: number | null;
  lastStartHonouredAt: number | null;
  lastRetrySentAt: number | null;
  lastRetryHonouredAt: number | null;
  // timers and needs
  cancels: Map<string, () => void>;
  releaseNeed: (() => void) | null;
  over: { reason: OverReason; detail: OverDetail | null } | null;
}

interface Incoming { contactId: string; gameId: Bytes; idText: string; variant: OnlineVariant; hostSeat: Side; start: number[]; arrivedAt: number; cancel: () => void }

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
  /** What the controller shows: `resigned` side, `stopped`, or nothing (a board outcome stands already). */
  controller?: { kind: 'resigned'; side: Side } | { kind: 'stopped' } | null;
}

const hexOf = (b: Bytes): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const STORED_REASONS: ReadonlySet<string> = new Set(['board', 'resigned', 'opponent-resigned', 'left', 'opponent-left', 'desync', 'local-error']);

/** The variant of the rules engine for an online variant: two players, ranking `first`. */
export function toVariant(v: OnlineVariant): Variant {
  return withCamps(withRows({ jump: v.jump, players: 2 }, v.rows), v.camps);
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

  constructor(deps: RunnerDeps) {
    this.#d = deps;
    this.#active = deps.online.state().connection.kind !== 'follower';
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
        contactId: i.contactId, gameId: i.idText, variant: i.variant, hostSeat: i.hostSeat, kind: i.start.length === 0 ? ('new' as const) : ('continued' as const),
        start: [...i.start], arrivedAt: i.arrivedAt, answerBy: i.arrivedAt + ANSWER_WINDOW_MS,
      })),
      game: g ? this.#viewOf(g) : null,
      suspended: this.#suspended.map((s) => ({ ...s })),
    };
  }

  subscribe(listener: (v: OnlineGamesView) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #viewOf(g: Loaded): GameView {
    const base = {
      contactId: g.contactId, gameId: g.idText, role: g.role, variant: { ...g.variant }, localSeat: g.localSeat,
      kind: g.start.length === 0 ? ('new' as const) : ('continued' as const), startPly: g.start.length,
    };
    switch (g.phase) {
      case 'challenging':
        return { ...base, phase: 'challenging', answerBy: g.sentAt + ANSWER_WINDOW_MS };
      case 'starting':
        return { ...base, phase: 'starting', session: g.sessionState, relayBusy: g.relayBusy };
      case 'syncing':
        return { ...base, phase: 'syncing' };
      case 'playing':
        return { ...base, phase: 'playing', turn: this.#d.controller.isHumanTurn() ? 'local' : 'remote', path: g.path, interrupted: g.interrupted, unconfirmed: g.unconfirmed };
      case 'waiting':
        return { ...base, phase: 'waiting-for-opponent', cause: g.cause, since: g.since, auto: g.auto, relayBusy: g.relayBusy };
      case 'over':
        return { ...base, phase: 'over', reason: g.over!.reason, detail: g.over!.detail, saved: g.saved };
    }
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

  async challenge(contactId: string, offer: { variant: OnlineVariant; hostSeat: Side; start: readonly number[] }): Promise<'sent' | 'offline' | 'hidden' | 'busy' | 'not-connected' | 'unsupported'> {
    this.#requireActive();
    if (this.#busy() || this.#outgoing()) return 'busy';
    const variant = toVariant(offer.variant);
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
    const now = this.#d.clock.now();
    const gameId = this.#d.ids.newGameId();
    const g = this.#newLoaded(contactId, gameId, 'host', offer.variant, offer.hostSeat, 'challenging', start, await this.#labelOf(contactId));
    g.sentAt = now; // provisional, until the service has handed the CHALLENGE over
    this.#game = g;
    g.releaseNeed = this.#d.online.need('game');
    this.#emit();
    const out = await this.#sendSignal(contactId, { type: 'challenge', gameId, variant: offer.variant, hostSeat: offer.hostSeat, start });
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

  cancelChallenge(): void {
    const g = this.#game;
    if (!this.#active || !g || g.phase !== 'challenging') return;
    void this.#endGame(g, { reason: 'not-started', detail: 'cancelled', cancel: 'withdrawn', controller: null });
  }

  async answer(contactId: string, accept: boolean): Promise<void> {
    this.#requireActive();
    const inc = this.#incoming.get(contactId);
    if (!inc) return;
    this.#removeIncoming(contactId);
    this.#emit();
    if (!accept) {
      await this.#sendSignal(contactId, { type: 'decline', gameId: inc.gameId, reason: 'declined' });
      return;
    }
    if (this.#busy()) {
      await this.#sendSignal(contactId, { type: 'decline', gameId: inc.gameId, reason: 'busy' });
      return;
    }
    if (!(await this.#d.ensureVariant(toVariant(inc.variant)))) {
      await this.#sendSignal(contactId, { type: 'decline', gameId: inc.gameId, reason: 'unsupported' });
      return;
    }
    this.#requireActive();
    await this.#endSuspendedGames();
    const own = this.#game;
    if (own && own.phase === 'challenging') await this.#endGame(own, { reason: 'not-started', detail: 'cancelled', cancel: 'withdrawn', controller: null });
    const g = this.#newLoaded(contactId, inc.gameId, 'guest', inc.variant, inc.hostSeat, 'starting', inc.start, await this.#labelOf(contactId));
    this.#game = g;
    g.releaseNeed = this.#d.online.need('game');
    this.#timer(g, 'start', START_WINDOW_MS, () => this.#startFailed(g));
    this.#emit();
    await this.#sendSignal(contactId, { type: 'accept', gameId: inc.gameId });
  }

  async playLocal(move: number): Promise<void> {
    this.#requireActive();
    const g = this.#game;
    if (!g || (g.phase !== 'playing' && g.phase !== 'waiting')) throw new Error('no game to move in');
    return this.#serial(g, async () => {
      if (this.#game !== g || (g.phase !== 'playing' && g.phase !== 'waiting')) throw new Error('no game to move in');
      const c = this.#d.controller;
      await c.play(move); // IllegalMoveError and a wrong turn reject here and change nothing
      if (c.state.error) return this.#localError(g);
      if (this.#gone(g)) return;
      const ply = c.state.history.length - 1;
      const w = await this.#persist(g, 'running');
      if (w === 'failed') return this.#localError(g);
      if (w === 'refused') return this.#stopGame(g);
      if (this.#gone(g)) return;
      if (g.phase === 'playing' && g.session) {
        await this.#send(g, g.session, { type: 'move', ply, move });
        g.knownLen = ply + 1;
        if (!this.#boardOver()) {
          g.waitingAck = true;
          this.#timer(g, 'unconfirmed', UNCONFIRMED_MS, () => {
            if (g.waitingAck && g.phase === 'playing') {
              g.unconfirmed = true;
              this.#emit();
            }
          });
        }
      }
      if (this.#boardOver()) await this.#finishBoard(g);
      this.#emit();
    });
  }

  async resign(): Promise<void> {
    this.#requireActive();
    const g = this.#game;
    if (!g || (g.phase !== 'syncing' && g.phase !== 'playing' && g.phase !== 'waiting')) throw new Error('no game to resign');
    await this.#endGame(g, {
      reason: 'resigned',
      message: { type: 'resign', ply: g.knownLen },
      end: 'resigned',
      controller: { kind: 'resigned', side: g.localSeat },
    });
  }

  async leave(gameId?: string): Promise<void> {
    if (!this.#active) return;
    const g = this.#game;
    const work = (async (): Promise<void> => {
      if (gameId !== undefined && (!g || g.idText !== gameId)) return this.#leaveSuspended(gameId);
      if (!g) return;
      if (g.phase === 'over') return;
      if (g.phase === 'challenging' || g.phase === 'starting') {
        await this.#endGame(g, { reason: 'not-started', detail: 'cancelled', cancel: 'withdrawn', controller: null });
        return;
      }
      await this.#endGame(g, {
        reason: 'left',
        message: { type: 'leave', ply: g.knownLen },
        end: 'left',
        closeReason: 'player-left',
        controller: { kind: 'stopped' },
      });
    })();
    await Promise.race([work, this.#sleep(LEAVE_WAIT_MS)]);
  }

  reconnect(): void {
    const g = this.#game;
    if (!this.#active || !g || g.phase === 'over' || g.phase === 'challenging') return;
    if (['waiting', 'unreachable', 'ended'].includes(this.#d.online.state().connection.kind)) this.#d.online.retryNow();
    if (g.phase === 'playing' || g.phase === 'syncing') return;
    this.#demand(g);
  }

  async resume(gameId: string): Promise<void> {
    this.#requireActive();
    const rec = await this.#d.store.getGame(gameId);
    if (!rec || rec.status !== 'running' || rec.contactId === null) throw new Error('no suspended game');
    if (this.#busy()) throw new Error('another game is loaded');
    const variant = toVariant(rec.variant);
    if (!(await this.#d.ensureVariant(variant))) throw new Error('the engine cannot play this variant');
    this.#requireActive();
    const gameBytes = base64urlDecodeBytes(rec.id);
    let stored: number[] | null = null;
    try {
      stored = decodeMoves(rec.moves, moveLimit(variant));
    } catch {
      /* a damaged text: the game ends as `local-error` below */
    }
    const g = this.#newLoaded(rec.contactId, gameBytes, rec.role, rec.variant, rec.hostSeat, 'waiting', stored?.slice(0, rec.startPly) ?? [], rec.label);
    g.stored = true;
    g.helloPassed = true;
    g.createdAt = rec.createdAt;
    g.since = this.#d.clock.now();
    g.episode = true;
    g.auto = true;
    g.confirmed = { text: rec.moves, moves: [] };
    this.#game = g;
    this.#suspended = this.#suspended.filter((s) => s.gameId !== gameId);
    g.releaseNeed = this.#d.online.need('game');
    const c = this.#d.controller;
    try {
      const moves = stored;
      if (moves === null) throw new RangeError('the stored moves are damaged');
      g.confirmed = { text: rec.moves, moves };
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
  }

  relayChoice(choice: 'try-later' | 'direct-once'): void {
    const g = this.#game;
    if (!this.#active || !g || (g.phase !== 'starting' && g.phase !== 'waiting')) return;
    g.relayBusy = null;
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
    return this.#game?.phase === 'challenging';
  }

  #busy(): boolean {
    const g = this.#game;
    return g !== null && g.phase !== 'over' && g.phase !== 'challenging';
  }

  /** The name of the contact for the label of a record; a placeholder only if the contact is gone from the store already. */
  async #labelOf(contactId: string): Promise<string> {
    try {
      return (await this.#d.store.contacts()).find((c) => c.id === contactId)?.name ?? '?';
    } catch {
      return '?';
    }
  }

  #newLoaded(contactId: string, gameId: Bytes, role: 'host' | 'guest', variant: OnlineVariant, hostSeat: Side, phase: Phase, start: number[], label: string): Loaded {
    const now = this.#d.clock.now();
    return {
      contactId, gameId, idText: base64urlEncode(gameId), role, variant: { ...variant }, hostSeat, start: [...start], label, saved: true,
      localSeat: role === 'host' ? hostSeat : ((1 - hostSeat) as Side), phase, sentAt: now, since: now, cause: 'lost', auto: true, relayBusy: null,
      stored: false, helloPassed: false, held: false, confirmed: null, createdAt: now, session: null, sessionState: null, sessionPhase: 'before-hello', syncSent: false, episode: false, offs: [], path: 'direct',
      interrupted: false, expected: null, chain: Promise.resolve(), queued: 0, knownLen: 0, waitingAck: false, unconfirmed: false, directOnce: false, attempting: false,
      lastAutoAt: null, lastAttemptAt: null, lastStartHonouredAt: null, lastRetrySentAt: null, lastRetryHonouredAt: null,
      cancels: new Map(), releaseNeed: null, over: null,
    };
  }

  #seats(g: Loaded): ControllerSeat[] {
    return g.localSeat === 0 ? ['human', 'remote'] : ['remote', 'human'];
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
    return s.seats.length === seats.length && s.seats.every((x, i) => x === seats[i]) && variantKey(s.variant) === variantKey(toVariant(g.variant));
  }

  /** The app put another game on the controller: this game stops as a suspended game and leaves the controller alone (spec "Interplay", rule 4). */
  #onController(): void {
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
    const loaded = this.#game?.idText;
    this.#suspended = list.flatMap((r) => (r.status === 'running' && r.id !== loaded && r.contactId !== null ? [{ contactId: r.contactId, gameId: r.id, updatedAt: r.updatedAt }] : []));
    this.#emit();
  }

  async #onStoreChange(what: string): Promise<void> {
    const g = this.#game;
    if (this.#dead || !this.#active) return;
    if (what === 'identity' || what === 'deleted') {
      if (g && g.phase !== 'over' && g.phase !== 'challenging') await this.#endLeft(g);
      return;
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
    return this.#endGame(g, { reason: 'left', message: { type: 'leave', ply: g.knownLen }, end: 'left', closeReason: 'player-left', controller: { kind: 'stopped' } });
  }

  async #endSuspendedGames(): Promise<void> {
    for (const s of [...this.#suspended]) await this.#leaveSuspended(s.gameId);
  }

  async #leaveSuspended(gameId: string): Promise<void> {
    const rec = await this.#d.store.getGame(gameId);
    if (!rec || rec.status !== 'running') return;
    const now = this.#d.clock.now();
    if (rec.contactId === null) return;
    try {
      await this.#d.store.putGame({ ...rec, status: 'over', end: { reason: 'left', at: now }, updatedAt: now });
    } catch {
      /* the record stays running; the END below still tells the peer */
    }
    this.#suspended = this.#suspended.filter((s) => s.gameId !== gameId);
    this.#emit();
    await this.#sendSignal(rec.contactId, { type: 'end', gameId: base64urlDecodeBytes(rec.id), kind: 'left', moves: decodeMoves(rec.moves, 250) });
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
    if (this.#game?.idText === idText || (await this.#d.store.getGame(idText))) return; // a game of that ID exists: a replay
    if (this.#busy()) {
      if (this.#rates.take(contactId, 'decline-busy', now)) await this.#sendSignal(contactId, { type: 'decline', gameId: c.gameId, reason: 'busy' });
      return;
    }
    // glare, for every pair of kinds: the side with the smaller fingerprint keeps its own challenge; the other yields, but only once it
    // knows that it will list the peer's challenge (spec rule 9), so the checks below run before the own challenge is withdrawn
    const own = this.#game;
    let yields: Loaded | null = null;
    if (own && own.phase === 'challenging' && own.contactId === contactId) {
      const [identity, contacts] = await Promise.all([this.#d.store.identity(), this.#d.store.contacts()]);
      const peer = contacts.find((x) => x.id === contactId);
      if (!peer || keepsOwnChallenge(identity.fp, peer.fp)) return;
      if (this.#game !== own || own.phase !== 'challenging') return;
      yields = own;
    }
    if (this.#busy()) return;
    const existing = this.#incoming.get(contactId);
    if (!existing && this.#incoming.size >= MAX_INCOMING) return;
    // rule 3: the rate stamp comes first; the replay of a start position (rule 13) is bounded by it, one per contact in 10,000 ms
    if (!this.#rates.take(contactId, 'prompt', this.#d.clock.now())) return;
    const variant = toVariant(c.variant);
    const unsupported = async (): Promise<void> => {
      if (this.#rates.take(contactId, 'decline-unsupported', this.#d.clock.now())) await this.#sendSignal(contactId, { type: 'decline', gameId: c.gameId, reason: 'unsupported' });
    };
    if (!(await this.#d.ensureVariant(variant))) return unsupported();
    // rule 13: a start position from a peer is input that may be hostile; only a playable one reaches the view
    if (c.start.length > 0 && (await this.#d.checkPosition(variant, c.start)) !== 'playable') return unsupported();
    if (!this.#active || this.#dead || this.#busy()) return;
    if (yields) {
      if (this.#game !== yields || yields.phase !== 'challenging') return; // the own challenge was answered or ended while the checks ran
      if (arrivedAt + ANSWER_WINDOW_MS - this.#d.clock.now() <= 0) return;
      await this.#endGame(yields, { reason: 'not-started', detail: 'crossed', cancel: 'withdrawn', controller: null });
      if (this.#busy()) return;
    }
    // rule 5 and owner decision R3: the window counts from the ARRIVAL; what the checks took is gone from it
    const left = arrivedAt + ANSWER_WINDOW_MS - this.#d.clock.now();
    if (left <= 0) return;
    this.#incoming.get(contactId)?.cancel();
    const cancel = this.#d.clock.setTimer(left, () => {
      if (this.#incoming.get(contactId)?.idText === idText) {
        this.#incoming.delete(contactId);
        this.#emit();
      }
    });
    this.#incoming.set(contactId, { contactId, gameId: c.gameId, idText, variant: c.variant, hostSeat: c.hostSeat, start: c.start, arrivedAt, cancel });
    this.#emit();
  }

  #removeIncoming(contactId: string): void {
    this.#incoming.get(contactId)?.cancel();
    this.#incoming.delete(contactId);
  }

  async #onAccept(contactId: string, gameId: Bytes): Promise<void> {
    const g = this.#own(contactId, gameId);
    const now = this.#d.clock.now();
    if (g && g.phase === 'challenging' && g.role === 'host') {
      if (!answerCounts(g.sentAt, now)) return;
      this.#untimer(g, 'answer');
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
    if (g.lastStartHonouredAt !== null && now - g.lastStartHonouredAt < START_HONOUR_MS) return;
    g.lastStartHonouredAt = now;
    if (g.session) {
      this.#closeSession(g, g.session, 'normal');
      this.#toWaitingIfPlaying(g);
    }
    g.expected = hexOf(s.sessionId);
    this.#d.online.expectOffer(contactId, s.sessionId, now, { directOnce: g.directOnce });
  }

  async #onRetry(contactId: string, gameId: Bytes): Promise<void> {
    const g = this.#own(contactId, gameId);
    const now = this.#d.clock.now();
    if (!g || g.phase === 'over') return this.#replyEnd(contactId, gameId);
    if (g.role !== 'host' || g.phase === 'challenging') return;
    if (g.lastRetryHonouredAt !== null && now - g.lastRetryHonouredAt < RETRY_MS) return;
    g.lastRetryHonouredAt = now;
    this.#demand(g);
  }

  /** START or RETRY for a game that is over in the store: one END, at most one per contact in 10,000 ms. */
  async #replyEnd(contactId: string, gameId: Bytes): Promise<void> {
    const rec = await this.#d.store.getGame(base64urlEncode(gameId));
    if (!rec || rec.status !== 'over' || rec.contactId !== contactId || !rec.end) return;
    const kinds: Partial<Record<StoredEndReason, EndKind>> = { board: 'finished', resigned: 'resigned', left: 'left', 'local-error': 'left', desync: 'desync' };
    const kind = kinds[rec.end.reason];
    if (kind === undefined) return; // opponent-resigned, opponent-left: the peer itself ended that game
    if (!this.#rates.take(contactId, 'end-reply', this.#d.clock.now())) return;
    await this.#sendSignal(contactId, { type: 'end', gameId, kind, moves: decodeMoves(rec.moves, 250) });
  }

  async #onEnd(contactId: string, e: Extract<AppSignal, { type: 'end' }>): Promise<void> {
    const g = this.#own(contactId, e.gameId);
    if (!g || g.phase === 'over' || g.phase === 'challenging') return;
    if (!g.stored) {
      await this.#endGame(g, { reason: 'not-started', detail: 'opponent-cancelled', controller: null });
      return;
    }
    if (e.moves.length > moveLimit(toVariant(g.variant))) return;
    await this.#serial(g, async () => {
      if (this.#gone(g)) return;
      const merged = await this.#merge(g, e.moves);
      if (merged !== 'ok' || this.#gone(g)) return;
      switch (e.kind) {
        case 'resigned':
          return this.#endGame(g, { reason: 'opponent-resigned', controller: { kind: 'resigned', side: (1 - g.localSeat) as Side } });
        case 'left':
          return this.#endGame(g, { reason: 'opponent-left', controller: { kind: 'stopped' } });
        case 'desync':
          return this.#endGame(g, { reason: 'desync', detail: 'peer-reported', controller: { kind: 'stopped' } });
        case 'finished':
          if (this.#boardOver()) return this.#finishBoard(g, false);
          return this.#endGame(g, { reason: 'desync', detail: 'rules', controller: { kind: 'stopped' } });
      }
    });
  }

  // ---- merge ----

  /** Merges the peer's history into the controller. Ends the game itself on a conflict; returns whether the merge went through. */
  async #merge(g: Loaded, peer: number[]): Promise<'ok' | 'ended'> {
    const c = this.#d.controller;
    const limit = moveLimit(toVariant(g.variant));
    const rel = relateHistories(c.state.history, peer, limit);
    if (rel.kind === 'too-long') {
      await this.#violation(g, 'protocol', 'protocol');
      return 'ended';
    }
    if (rel.kind === 'conflict') {
      await this.#violation(g, 'conflict', 'conflict');
      return 'ended';
    }
    if (rel.kind === 'peer-ahead') {
      for (const move of rel.extension) {
        if (!c.isRemoteTurn()) {
          await this.#violation(g, 'conflict', 'conflict');
          return 'ended';
        }
        try {
          await c.play(move, 'remote');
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
    g.waitingAck = false;
    g.unconfirmed = false;
    g.interrupted = false;
    g.queued = 0;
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
    this.#untimer(g, 'sync');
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
      const moves = this.#history(g);
      g.knownLen = moves.length;
      g.syncSent = true;
      void this.#send(g, s, { type: 'hello', gameId: g.gameId, role: g.role, hostSeat: g.hostSeat, variant: g.variant });
      void this.#send(g, s, { type: 'sync', moves });
    }).catch(() => undefined);
  }

  /** How a session ends decides what follows (the table of "Sessions and reconnect"). */
  #sessionEnded(g: Loaded, s: PeerSessionLike, st: Extract<SessionState, { kind: 'closed' | 'failed' }>): void {
    this.#detachSession(g, false);
    this.#untimer(g, 'unconfirmed');
    g.waitingAck = false;
    g.unconfirmed = false;
    g.interrupted = false;
    if (st.kind === 'closed' && st.reason === 'player-left') {
      void this.#endGame(g, { reason: 'opponent-left', controller: { kind: 'stopped' } });
      return;
    }
    let cause: 'lost' | 'relay-limit' | 'traffic' | 'hidden' = 'lost';
    let auto = true;
    let relayBusy: RelayLine | null = null;
    if (st.kind === 'closed') {
      cause = 'lost';
    } else if (st.cause === 'relay-limit' || st.cause === 'traffic') {
      cause = st.cause;
      auto = false;
    } else if (st.cause === 'relay-unavailable') {
      relayBusy = st.relayLine ?? 'D';
      auto = false;
    } else if (st.cause === 'hidden') {
      cause = 'hidden';
      auto = false;
    }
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
      g.lastAutoAt = this.#d.clock.now();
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
    }
    g.attempting = true;
    g.lastAttemptAt = this.#d.clock.now();
    try {
      const probe = await this.#d.online.probe(g.contactId);
      if (this.#gone(g) || probe !== 'online') return;
      const sessionId = this.#d.ids.newSessionId();
      const out = await this.#sendSignal(g.contactId, { type: 'start', gameId: g.gameId, sessionId });
      if (this.#gone(g) || out !== 'sent') return;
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

  #toWaitingIfPlaying(g: Loaded): void {
    if (g.phase === 'playing' || g.phase === 'syncing') this.#sessionLost(g, 'lost', true, null);
  }

  #startFailed(g: Loaded): void {
    if (this.#game !== g || g.phase !== 'starting') return;
    void this.#endGame(g, { reason: 'not-started', detail: 'start-failed', cancel: 'start-failed', controller: null });
  }

  // ---- messages of the session ----

  #onMessage(g: Loaded, s: PeerSessionLike, body: Uint8Array): void {
    if (this.#game !== g || g.session !== s || g.phase === 'over') return;
    if (g.queued >= MAX_QUEUED_MESSAGES) {
      void this.#violation(g, 'protocol', 'protocol');
      return;
    }
    g.queued++;
    const run = g.chain.then(() => this.#handle(g, s, body));
    g.chain = run.then(() => undefined, () => undefined).then(() => void g.queued--);
  }

  async #handle(g: Loaded, s: PeerSessionLike, body: Uint8Array): Promise<void> {
    if (this.#game !== g || g.session !== s || g.phase === 'over') return;
    const limit = moveLimit(toVariant(g.variant));
    const m = parseMessage(body, limit);
    if (m === null) return this.#violation(g, 'protocol', 'protocol');
    if (!allowedInPhase(g.sessionPhase, m.type, g.waitingAck)) return this.#violation(g, 'protocol', 'protocol');
    switch (m.type) {
      case 'hello':
        return this.#onHello(g, s, m);
      case 'sync':
        return this.#onSync(g, s, m.moves);
      case 'ack':
        return this.#onAck(g, m.n);
      case 'move':
        return this.#onMove(g, s, m);
      case 'resign':
      case 'leave': {
        if (!acceptedPly(m.ply, this.#d.controller.state.history.length)) return this.#violation(g, 'protocol', 'protocol');
        if (m.type === 'resign') return this.#endGame(g, { reason: 'opponent-resigned', controller: { kind: 'resigned', side: (1 - g.localSeat) as Side } });
        return this.#endGame(g, { reason: 'opponent-left', controller: { kind: 'stopped' } });
      }
      case 'reject':
        return this.#endGame(g, { reason: 'desync', detail: 'peer-reported', controller: { kind: 'stopped' } });
    }
  }

  async #onHello(g: Loaded, s: PeerSessionLike, m: Extract<GameMessage, { type: 'hello' }>): Promise<void> {
    const v = g.variant;
    const ok =
      hexOf(m.gameId) === hexOf(g.gameId) && m.role !== g.role && m.hostSeat === g.hostSeat && m.variant.jump === v.jump && m.variant.rows === v.rows && m.variant.camps === v.camps;
    if (!ok) return this.#violation(g, 'mismatch', 'mismatch');
    if (!g.stored) {
      g.createdAt = this.#d.clock.now();
      try {
        // a new game starts empty; a continued one starts from exactly the moves of its CHALLENGE, on both sides (spec, "Session protocol", step 2)
        if (g.start.length === 0) await this.#d.controller.newGame({ seats: this.#seats(g), variant: toVariant(g.variant) });
        else await this.#d.controller.loadGame(g.start, { seats: this.#seats(g), variant: toVariant(g.variant) });
      } catch {
        return this.#endGame(g, { reason: 'local-error', message: { type: 'leave', ply: 0 }, end: 'left', closeReason: 'player-left', controller: null });
      }
      if (this.#gone(g)) return;
      g.held = true; // the controller holds this game from here on
      // the engine failed to list the legal moves: nobody could move, and the peer's first legal MOVE would be blamed on the peer
      if (this.#d.controller.state.error) return this.#endGame(g, { reason: 'local-error', message: { type: 'leave', ply: 0 }, end: 'left', closeReason: 'player-left', controller: { kind: 'stopped' } });
      g.stored = true;
      const w = await this.#persist(g, 'running');
      if (this.#gone(g)) return;
      if (w !== 'ok') return this.#localError(g);
    }
    g.helloPassed = true;
    this.#untimer(g, 'start');
    g.sessionPhase = 'after-hello';
    this.#emit();
  }

  async #onSync(g: Loaded, s: PeerSessionLike, moves: number[]): Promise<void> {
    const r = await this.#merge(g, moves);
    if (r !== 'ok' || this.#gone(g) || g.session !== s) return;
    g.sessionPhase = 'after-sync';
    g.knownLen = this.#d.controller.state.history.length;
    await this.#send(g, s, { type: 'ack', n: g.knownLen });
    if (this.#boardOver() && this.#game === g && g.phase !== 'over') await this.#finishBoard(g);
  }

  async #onAck(g: Loaded, n: number): Promise<void> {
    const len = this.#d.controller.state.history.length;
    if (g.sessionPhase === 'after-sync') {
      if (n !== len) return this.#violation(g, 'protocol', 'protocol');
      g.sessionPhase = 'playing';
      g.phase = 'playing';
      g.episode = false;
      this.#untimer(g, 'sync');
      this.#emit();
      return;
    }
    // playing: the ACK of the local move that waits
    if (n !== len) return this.#violation(g, 'protocol', 'protocol');
    g.waitingAck = false;
    g.unconfirmed = false;
    this.#untimer(g, 'unconfirmed');
    this.#emit();
  }

  async #onMove(g: Loaded, s: PeerSessionLike, m: Extract<GameMessage, { type: 'move' }>): Promise<void> {
    const c = this.#d.controller;
    const verdict = moveVerdict({ ply: m.ply, length: c.state.history.length, localMoveWaiting: g.waitingAck, remoteOnTurn: c.isRemoteTurn() });
    if (verdict.kind === 'reject') return this.#violation(g, verdict.code, verdict.detail);
    try {
      await c.play(m.move, 'remote');
    } catch (e) {
      if (e instanceof IllegalMoveError) return this.#violation(g, 'illegal-move', 'illegal-move');
      return this.#localError(g);
    }
    if (c.state.error) return this.#localError(g);
    if (this.#gone(g)) return;
    const w = await this.#persist(g, 'running');
    if (w === 'failed') return this.#localError(g);
    if (w === 'refused') return this.#stopGame(g);
    if (this.#gone(g)) return;
    g.knownLen = c.state.history.length;
    await this.#send(g, s, { type: 'ack', n: c.state.history.length });
    if (this.#boardOver()) await this.#finishBoard(g);
    this.#emit();
  }

  // ---- ending ----

  /** The peer broke a rule: REJECT with the code, END desync, and the game is over. */
  #violation(g: Loaded, code: RejectCode, detail: OverDetail): Promise<void> {
    return this.#endGame(g, {
      reason: 'desync',
      detail,
      message: { type: 'reject', ply: g.knownLen, code },
      end: 'desync',
      controller: { kind: 'stopped' },
    });
  }

  #localError(g: Loaded): Promise<void> {
    return this.#endGame(g, { reason: 'local-error', message: { type: 'leave', ply: g.knownLen }, end: 'left', closeReason: 'player-left', controller: { kind: 'stopped' } });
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
    g.phase = 'over';
    g.over = { reason: spec.reason, detail: spec.detail ?? null };
    g.waitingAck = false;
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
    if (spec.end) work.push(this.#sendSignal(g.contactId, { type: 'end', gameId: g.gameId, kind: spec.end, moves: this.#history(g) }));
    if (spec.cancel) work.push(this.#sendSignal(g.contactId, { type: 'cancel', gameId: g.gameId, reason: spec.cancel }));
    if (wasStored && STORED_REASONS.has(spec.reason)) work.push(this.#persist(g, 'over', { reason: spec.reason as StoredEndReason, at: this.#d.clock.now() }));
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
    const text = holds || !g.confirmed ? encodeMoves(moves) : g.confirmed.text;
    const record: OnlineGameRecord = {
      id: g.idText, contactId: g.contactId, label: g.label, role: g.role, hostSeat: g.hostSeat, variant: { ...g.variant },
      kind: g.start.length === 0 ? 'new' : 'continued', startPly: g.start.length,
      moves: text, status, end, createdAt: g.createdAt, updatedAt: now,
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
      g.confirmed = { text, moves };
      return 'ok';
    } catch {
      return 'failed';
    }
  }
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
