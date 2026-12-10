/**
 * Types of the online game: the host's choices, the app signals and game messages, the stored record, the store port and the view for P6.
 *
 * Origin: docs/plans/2026-12-10-online-game.spec.md, "Host, guest and what the host decides", "App signals", "Layouts", "Storage",
 * "View type" and "API for P6".
 * Rationale: one file names every shape that the codec, the machines and the runner share, so that no layer guesses another's.
 * Limits: the record and the store port are the spec's `OnlineGameRecord` and `GameStorePort`; their implementation in
 * `web/src/online/contacts/` (migration step 2) is not part of this module.
 */
import type { Side } from '../../game/board-state';
import type { BoardRows, ForeignCamps, JumpRule } from '../../game/variant';

export type Bytes = Uint8Array;

// ---- the calls of the P4 instance that P5 uses ----
// Written from the P4 spec, "Public API" and "States and causes for P6". P5 does not import them from `transport/` (module layout, rule K1):
// the instance comes in as a parameter, and TypeScript checks the shapes where P6 passes it.

export type RelayLine = 'A' | 'B' | 'C' | 'D' | 'E';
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
  | { kind: 'failed'; cause: 'no-path' | 'relay-unavailable' | 'failed' | 'timeout' | 'peer-offline' | 'hidden' | 'traffic' | 'relay-limit'; relayLine?: RelayLine };
export type SendOutcome = 'sent' | 'offline' | 'hidden' | 'not-connected';

/** The message channel of one session (P4 spec, "Public API", `PeerSession`). */
export interface PeerSessionLike {
  readonly contactId: string;
  readonly sessionId: Bytes;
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

/** What the host decides about the game's rules; the player count is 2 and the ranking rule is `first`. */
export interface OnlineVariant {
  jump: JumpRule;
  rows: BoardRows;
  camps: ForeignCamps;
}

export type DeclineReason = 'declined' | 'busy' | 'unsupported';
export type CancelReason = 'withdrawn' | 'no-answer' | 'start-failed';
export type EndKind = 'resigned' | 'left' | 'desync' | 'finished';
export type RejectCode = 'wrong-ply' | 'not-your-turn' | 'illegal-move' | 'conflict' | 'mismatch' | 'protocol';

export type AppSignal =
  | { type: 'challenge'; gameId: Bytes; variant: OnlineVariant; hostSeat: Side }
  | { type: 'accept'; gameId: Bytes }
  | { type: 'decline'; gameId: Bytes; reason: DeclineReason }
  | { type: 'cancel'; gameId: Bytes; reason: CancelReason }
  | { type: 'start'; gameId: Bytes; sessionId: Bytes }
  | { type: 'retry'; gameId: Bytes }
  | { type: 'end'; gameId: Bytes; kind: EndKind; moves: number[] };

export type GameMessage =
  | { type: 'hello'; gameId: Bytes; role: 'host' | 'guest'; hostSeat: Side; variant: OnlineVariant }
  | { type: 'sync'; moves: number[] }
  | { type: 'move'; ply: number; move: number }
  | { type: 'ack'; n: number }
  | { type: 'resign'; ply: number }
  | { type: 'leave'; ply: number }
  | { type: 'reject'; ply: number; code: RejectCode };

export type ParsedSignal = { kind: 'ok'; signal: AppSignal } | { kind: 'unsupported-challenge'; gameId: Bytes } | { kind: 'drop' };

// ---- storage ----

export type StoredEndReason = 'board' | 'resigned' | 'opponent-resigned' | 'left' | 'opponent-left' | 'desync' | 'local-error';

export interface OnlineGameRecord {
  id: string; // base64url(gameId), 22 characters
  contactId: string;
  role: 'host' | 'guest';
  hostSeat: 0 | 1;
  variant: OnlineVariant;
  moves: string; // base64url of the packed moves; '' for no move
  status: 'running' | 'over';
  end: { reason: StoredEndReason; at: number } | null;
  createdAt: number;
  updatedAt: number;
}

export interface GameStorePort {
  getGame(id: string): Promise<OnlineGameRecord | null>;
  listGames(): Promise<OnlineGameRecord[]>;
  putGame(record: OnlineGameRecord): Promise<'stored' | 'refused'>;
  deleteGame(id: string): Promise<void>;
}

// ---- the view for P6 ----

export type OverReason = 'board' | 'resigned' | 'opponent-resigned' | 'left' | 'opponent-left' | 'desync' | 'local-error' | 'not-started';
export type OverDetail =
  | 'conflict' | 'illegal-move' | 'wrong-ply' | 'not-your-turn' | 'mismatch' | 'protocol' | 'rules' | 'peer-reported'
  | 'declined' | 'busy' | 'unsupported' | 'no-answer' | 'cancelled' | 'opponent-cancelled' | 'start-failed';

interface GameBase {
  contactId: string;
  gameId: string;
  role: 'host' | 'guest';
  variant: OnlineVariant;
  localSeat: Side;
}
export type GameView = GameBase &
  (
    | { phase: 'challenging'; answerBy: number }
    | { phase: 'starting'; session: SessionState | null; relayBusy: RelayLine | null }
    | { phase: 'syncing' }
    | { phase: 'playing'; turn: 'local' | 'remote'; path: 'direct' | 'relay' | 'ws'; interrupted: boolean; unconfirmed: boolean }
    | { phase: 'waiting-for-opponent'; cause: 'lost' | 'relay-limit' | 'traffic' | 'hidden'; since: number; auto: boolean; relayBusy: RelayLine | null }
    | { phase: 'over'; reason: OverReason; detail: OverDetail | null }
  );

export interface OnlineGamesView {
  active: boolean;
  connection: ConnectionState;
  incoming: { contactId: string; gameId: string; variant: OnlineVariant; hostSeat: Side; arrivedAt: number }[];
  game: GameView | null;
  suspended: { contactId: string; gameId: string; updatedAt: number }[];
}
