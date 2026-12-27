/**
 * Types of the online game: the host's choices, the app signals and game messages, the stored record, the store port and the view for P6.
 *
 * Origin: docs/plans/2026-12-10-online-game.spec.md, "Host, guest and what the host decides", "App signals", "Layouts", "Storage",
 * "View type" and "API for P6".
 * Rationale: one file names every shape that the codec, the machines and the runner share, so that no layer guesses another's.
 * Limits: the record and the store port are the spec's `OnlineGameRecord` and `GameStorePort`; they live with their implementation in
 * `web/src/online/contacts/` and are re-exported here as types only.
 */
import type { Side } from '../../game/board-state';
import type { HelpLevel } from '../../game/hints-policy';
import type { BoardRows, ForeignCamps, JumpRule } from '../../game/variant';

export type Bytes = Uint8Array;

// ---- the calls of the P4 instance that P5 uses ----
// Written from the P4 spec, "Public API" and "States and causes for P6". P5 does not import them from `transport/` (module layout, rule K1):
// the instance comes in as a parameter, and TypeScript checks the shapes where P6 passes it.

export type RelayLine = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
export type ConnectionState =
  | { kind: 'not-configured' }
  | { kind: 'off' }
  | { kind: 'idle' }
  | { kind: 'follower' }
  | { kind: 'connecting'; attempt: number }
  | { kind: 'delayed'; attempt: number; readyAt: number }
  | { kind: 'online' }
  | { kind: 'waiting'; cause: 'network' | 'protocol' | 'rate-limited'; retryAt: number }
  | { kind: 'replaced' }
  | { kind: 'unreachable' }
  | { kind: 'ended'; cause: 'delay' | 'traffic' | 'idle' | 'relay-limit' };
export type SessionState =
  | { kind: 'signalling' }
  | { kind: 'connecting'; path: 'direct' | 'relay' | 'ws' }
  | { kind: 'handshake' }
  | { kind: 'open'; path: 'direct' | 'relay' | 'ws' }
  | { kind: 'interrupted' }
  | { kind: 'closed'; reason: 'normal' | 'player-left' | 'record-limit' | 'lifetime' | 'lost' | 'glare' }
  | { kind: 'failed'; cause: 'no-path' | 'relay-unavailable' | 'failed' | 'timeout' | 'peer-offline' | 'hidden' | 'traffic' | 'relay-limit'; relayLine?: RelayLine; /** Line F only: when the relay limits restart (ADR 0007, W-RELAY-BUSY), in epoch milliseconds. */ restartAt?: number };
export type SendOutcome = 'sent' | 'offline' | 'hidden' | 'not-connected';

/** The message channel of one session (P4 spec, "Public API", `PeerSession`). */
export interface PeerSessionLike {
  readonly contactId: string;
  readonly sessionId: Bytes;
  /** The session was built to use the relay only: it sends none of this side's IP addresses to the other player. */
  readonly relayOnly: boolean;
  state(): SessionState;
  onState(listener: (s: SessionState) => void): () => void;
  /** One app message, 0 to 16,365 bytes. */
  send(body: Uint8Array): Promise<void>;
  onMessage(listener: (body: Uint8Array) => void): () => void;
  close(reason: 'normal' | 'player-left'): Promise<void>;
}

/** The calls of the P4 instance that P5 uses. */
export interface OnlineLike {
  state(): { connection: ConnectionState };
  subscribe(listener: (s: { connection: ConnectionState }) => void): () => void;
  need(kind: 'lobby' | 'game'): () => void;
  probe(contactId: string): Promise<'online' | 'offline'>;
  sendAppSignal(contactId: string, type: number, sessionId: Bytes, payload: string): Promise<SendOutcome>;
  onAppSignal(listener: (contactId: string, m: { type: number; sessionId: Bytes; sentAt: number; payload: string }) => void): () => void;
  expectOffer(contactId: string, sessionId: Bytes, acceptedAt: number, opts?: { directOnce?: boolean }): void;
  connect(contactId: string, sessionId: Bytes, opts?: { directOnce?: boolean }): Promise<PeerSessionLike>;
  onIncomingSession(listener: (s: PeerSessionLike) => void): () => void;
  retryNow(): void;
}

/**
 * A seat of a game of two or three players. Seat 0 moves first.
 */
export type Seat = 0 | 1 | 2;

/** The help level of a move or of a player in the protocol: 0 none, 1 targets, 2 ai (docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Game messages"). */
export type LevelCode = 0 | 1 | 2;

/** A level in a stored or synced history: a `LevelCode`, or 3 "not recorded" for a move of a start position. */
export type StoredLevel = 0 | 1 | 2 | 3;

/** The AI seat byte of HELLO for no AI seat, and the `by` byte of an END `finished`. */
export const NO_SEAT = 0xff;

/** What the host decides about the game's rules; the ranking rule is `first`. In this build every game has two players. */
export interface OnlineVariant {
  jump: JumpRule;
  rows: BoardRows;
  camps: ForeignCamps;
}

/** One seat of an offer (spec, "Phases and the view for three": `challenge({ variant, seats, start })`): this side, a contact, or the AI with a strength of 0 to 4. */
export type SeatChoice = { kind: 'me' } | { kind: 'contact'; contactId: string } | { kind: 'ai'; strength: number };

export type DeclineReason = 'declined' | 'busy' | 'unsupported';
export type CancelReason = 'withdrawn' | 'no-answer' | 'start-failed';
export type EndKind = 'resigned' | 'left' | 'desync' | 'finished' | 'undone';
export type RejectCode = 'wrong-ply' | 'not-your-turn' | 'illegal-move' | 'conflict' | 'mismatch' | 'protocol';

/** The seat that is neither the host's nor the receiver's: none (two players), a person (the co-guest's fingerprint) or the AI. */
export type ThirdSeat = { kind: 'none' } | { kind: 'person'; fingerprint: Bytes } | { kind: 'ai'; strength: number };

export type AppSignal =
  /** `start`: the moves of the start position; empty for a new game, 1 to moveLimit - 1 moves for a continued one (owner decision R5). */
  | { type: 'challenge'; gameId: Bytes; variant: OnlineVariant; players: 2 | 3; hostSeat: Seat; yourSeat: Seat; third: ThirdSeat; start: number[] }
  | { type: 'accept'; gameId: Bytes }
  | { type: 'decline'; gameId: Bytes; reason: DeclineReason }
  | { type: 'cancel'; gameId: Bytes; reason: CancelReason }
  | { type: 'start'; gameId: Bytes; sessionId: Bytes }
  | { type: 'retry'; gameId: Bytes }
  /** `by`: the seat that resigned, left, found the desync or took back a move; `NO_SEAT` for `finished`. `levels`: one per move; for `undone` the history after the take-back (help spec, Part G). */
  | { type: 'end'; gameId: Bytes; kind: EndKind; by: number; moves: number[]; levels: StoredLevel[] };

export type GameMessage =
  | { type: 'hello'; gameId: Bytes; players: 2 | 3; seat: Seat; hostSeat: Seat; aiSeat: number; variant: OnlineVariant; help: LevelCode }
  | { type: 'sync'; moves: number[]; levels: StoredLevel[] }
  | { type: 'move'; ply: number; move: number; help: LevelCode }
  | { type: 'ack'; n: number }
  | { type: 'resign'; ply: number }
  | { type: 'leave'; ply: number }
  | { type: 'reject'; ply: number; code: RejectCode }
  | { type: 'help'; help: LevelCode }
  | { type: 'linked' };

export type ParsedSignal = { kind: 'ok'; signal: AppSignal } | { kind: 'unsupported-challenge'; gameId: Bytes } | { kind: 'drop' };

// ---- storage ----

export type { OnlineGameRecord, StoredEndReason } from '../contacts/records.ts';
export type { GameStorePort } from '../contacts/store.ts';

// ---- the view for P6 ----

export type OverReason = 'board' | 'resigned' | 'opponent-resigned' | 'left' | 'opponent-left' | 'desync' | 'local-error' | 'not-started' | 'undone' | 'opponent-undid';
export type OverDetail =
  | 'conflict' | 'illegal-move' | 'wrong-ply' | 'not-your-turn' | 'mismatch' | 'protocol' | 'rules' | 'peer-reported'
  | 'declined' | 'busy' | 'unsupported' | 'no-answer' | 'cancelled' | 'opponent-cancelled' | 'start-failed' | 'crossed';

/** What a received REJECT code, or the rule that failed, says about a desync; `null` in the view when the side learned of it from an END (spec, "Restarting a desynced game"). */
export type DesyncCause = RejectCode | 'rules';

/** One seat of the game, with the help level that its player uses (R12). The AI seat has no player and so no level; it shows its strength. */
export interface SeatView {
  seat: Seat;
  who: 'local' | 'contact' | 'ai';
  contactId: string | null;
  /** The strength of the AI seat, 0 to 4; `null` for a seat of a person. */
  strength: number | null;
  /** The level in force of that seat's player, or `null` before the first HELLO of the co-player. */
  help: HelpLevel | null;
  /** True while the level is the last one received and the link has not delivered a HELLO since the connection dropped. */
  lastKnown: boolean;
}

/**
 * One link of a game of three people: the connection of this side to one co-player (spec, "Phases and the view for three"). `phase`: `down` has no session,
 * `syncing` has one that has not reached the peer's ACK, `playing` has one that has.
 */
export interface LinkView {
  seat: Seat;
  contactId: string;
  phase: 'down' | 'syncing' | 'playing';
  /** The session as the transport reports it, or `null` while the link has none. */
  session: SessionState | null;
  /** Why a link that has no session waits; `null` while it has one or before the game started. */
  cause: 'lost' | 'relay-limit' | 'traffic' | 'hidden' | null;
  since: number | null;
  /** True while this side keeps making automatic attempts for the link (the initiator) or waits for them (the other end). */
  auto: boolean;
  relayBusy: RelayLine | null;
  path: 'direct' | 'relay' | 'ws' | null;
  interrupted: boolean;
  /** The oldest MOVE that this side sent on this link has waited 10,000 ms for its ACK. */
  unconfirmed: boolean;
  /** The time at which a "Rebuild connection" of this link that waits for the `room.open` budget may start, or `null`. */
  rebuildAt: number | null;
  /** The link is `syncing` and its sync window of 15,000 ms stands still, because a side holds a SYNC until its start: the view shows "sync paused" instead of a timer. */
  syncPaused: boolean;
}

interface GameBase {
  contactId: string;
  gameId: string;
  role: 'host' | 'guest';
  variant: OnlineVariant;
  /** The player count: 2, or 3 (with an AI seat, or a game of three people with its `links`). */
  players: 2 | 3;
  localSeat: Seat;
  hostSeat: Seat;
  /** `new`: the game began with no move. `continued`: it began with the first `startPly` moves of another game (owner decision R5). */
  kind: 'new' | 'continued';
  startPly: number;
  /** One entry per seat, in seat order: who plays it and which help it uses. */
  seats: SeatView[];
  /** The level of each move of the history: 0 none, 1 targets, 2 ai, 3 "not recorded" (a move of the start position). */
  levels: readonly StoredLevel[];
  /** The time at which a "Rebuild connection" that waits for the `room.open` budget may start, or `null`. */
  rebuildAt: number | null;
  /**
   * Every session that this side's game has had since it was loaded was relay-only, so no co-player got an IP address of this side from it. False before the first session.
   * False for a restored game: nobody knows what the sessions before the reload sent.
   */
  relayOnly: boolean;
  /** One entry per link, in seat order of the co-players: only in a game of three people (a game of two players or with an AI seat has one link and no list yet). */
  links?: LinkView[];
}
export type GameView = GameBase &
  (
    | { phase: 'challenging'; answerBy: number }
    | { phase: 'starting'; session: SessionState | null; relayBusy: RelayLine | null; /** Line F only: when the relay limits restart (epoch ms), or `null`. */ relayRestartAt: number | null }
    | { phase: 'syncing' }
    /** `turn`: `'local'` while this side's seat is on turn, else the seat on turn (a person's or the AI's). */
    | { phase: 'playing'; turn: 'local' | Seat; path: 'direct' | 'relay' | 'ws'; interrupted: boolean; unconfirmed: boolean }
    | { phase: 'waiting-for-opponent'; cause: 'lost' | 'relay-limit' | 'traffic' | 'hidden'; since: number; auto: boolean; relayBusy: RelayLine | null; /** Line F only: when the relay limits restart (epoch ms), or `null`. */ relayRestartAt: number | null }
    | {
        phase: 'over'; reason: OverReason; detail: OverDetail | null; saved: boolean;
        /** The seat that resigned, left, reported the desync or took back a move; for a received END its byte `by`; `null` for a board end and a game that did not start. */
        by: number | null;
        /** After a desync: the common ply c, the length of the common position (spec, "Confirmed ply and common position"); `null` for every other reason. */
        commonPly: number | null;
        /** After a desync: what the apps disagree on, when known; `null` after an END. */
        cause: DesyncCause | null;
        /** After a take-back (`undone`, `opponent-undid`): the length of the history after it (help spec, Part G); `null` for every other reason. */
        undoPly: number | null;
      }
  );

export interface OnlineGamesView {
  active: boolean;
  connection: ConnectionState;
  /** At most one per contact; only challenges whose start position passed rule 13. `answerBy` = `arrivedAt` + 120,000 ms (rule 5). */
  incoming: {
    contactId: string; gameId: string; variant: OnlineVariant; players: 2 | 3; hostSeat: Seat;
    /**
     * The receiver's seat, and the third seat: none (two players), the AI with its strength, or the co-guest of a game of three people (`contactId`: the base64url of its
     * fingerprint, `name`: that contact's name, or `null` when it is no contact of this side).
     */
    seat: Seat; third: { kind: 'none' } | { kind: 'ai'; strength: number } | { kind: 'person'; contactId: string; name: string | null };
    /**
     * Why the player cannot accept now (spec, "Invitation with two guests", rule 3): the co-guest is no contact, or this side hides its presence from the co-guest.
     * The prompt shows with "Accept" disabled; the game answers nothing by itself. `null`: the player can accept.
     */
    blocked: 'not-a-contact' | 'hidden' | null;
    kind: 'new' | 'continued'; start: readonly number[]; arrivedAt: number; answerBy: number;
  }[];
  game: GameView | null;
  suspended: { contactId: string; gameId: string; updatedAt: number }[];
}
