/**
 * State types that P6 reads (spec "States and causes for P6").
 *
 * Origin: ADR 0006, "Errors" (one generic message for every session failure); ADR 0007, rows S9 and S10 and W-RELAY-BUSY.
 * Rationale: P6 can map each state to one text, and no state carries data that a screen or a screenshot must not show.
 * Limits: `failed` deliberately hides which check failed.
 */
export type ConnectionState =
  | { kind: 'not-configured' } // no signal URL in this build
  | { kind: 'off' } // no current consent, or shutdown()
  | { kind: 'idle' } // consent, but no need holds, or Dormant after close 4001
  | { kind: 'follower' } // another tab is the leader; its state is mirrored
  | { kind: 'connecting'; attempt: number }
  | { kind: 'delayed'; attempt: number; readyAt: number } // connect delay of hello (D10); P6 shows readyAt - now
  | { kind: 'online' }
  | { kind: 'waiting'; cause: 'network' | 'protocol' | 'rate-limited'; retryAt: number }
  | { kind: 'replaced' } // close 4000
  | { kind: 'unreachable' } // 10 attempts without hello
  | { kind: 'ended'; cause: 'delay' | 'traffic' | 'idle' | 'relay-limit' }; // close 4002, 4003, 4004, 4005 (D11)
export type PresenceState = 'offline' | 'probing' | 'online' | 'unavailable' | 'hidden';
export type RelayLine = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
export type SessionState =
  | { kind: 'signalling' } // 0x01 or 0x02 sent, no DataChannel yet
  | { kind: 'connecting'; path: 'direct' | 'relay' | 'ws' }
  | { kind: 'handshake' }
  | { kind: 'open'; path: 'direct' | 'relay' | 'ws' }
  | { kind: 'interrupted' }
  | { kind: 'closed'; reason: 'normal' | 'player-left' | 'record-limit' | 'lifetime' | 'lost' | 'glare' }
  | { kind: 'failed'; cause: 'no-path' | 'relay-unavailable' | 'failed' | 'timeout' | 'peer-offline' | 'hidden' | 'traffic' | 'relay-limit'; relayLine?: RelayLine; /** Line F only: when the relay limits restart (ADR 0007, W-RELAY-BUSY), in epoch milliseconds. */ restartAt?: number };
export interface OnlineState {
  connection: ConnectionState;
  contacts: Record<string, PresenceState>; // by contact id
  sessions: { contactId: string; role: 'initiator' | 'responder'; state: SessionState }[];
}
export type SendOutcome = 'sent' | 'offline' | 'hidden' | 'not-connected';
