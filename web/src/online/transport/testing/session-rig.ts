/** A rig of two sessions (I and R) that exchange signals in memory, for the unit tests of `session.ts`. */
import type { IceServer } from '../../../../../signal/src/protocol.ts';
import type { Bytes, ContactRecord } from '../../contract.ts';
import type { Identity, SignalMessage } from '../../crypto/index.ts';
import { PeerSessionImpl, type SessionHost } from '../session.ts';
import type { RelayLine, SendOutcome } from '../states.ts';
import { FakeClock, settle } from './fake-clock.ts';
import { FakeNet, FakePeer } from './fake-peer.ts';
import { IDENTITY_A, IDENTITY_B, contactOf } from './node.ts';

export interface BusItem { from: 'I' | 'R'; type: number; payload: string; at: number; sessionId: Bytes }
export type TurnResult = { kind: 'ok'; iceServers: IceServer[] } | { kind: 'error'; line: RelayLine };

export const TURN_OK: TurnResult = { kind: 'ok', iceServers: [{ urls: ['turn:turn.example.test:3478'], username: 'u', credential: 'c' }] };

export function rig(opts: { handshakes?: unknown; stun?: IceServer[] } = {}) {
  const clock = new FakeClock();
  const net = new FakeNet(clock);
  const bus: BusItem[] = [];
  const events: string[] = [];
  const state = {
    drop: (_from: 'I' | 'R', _type: number): boolean => false,
    sendOutcome: 'sent' as SendOutcome,
    turnI: TURN_OK as TurnResult,
    turnR: TURN_OK as TurnResult,
    turnCalls: { I: 0, R: 0 },
    turnDelayMs: 0, // round trip of a turn request, on the fake clock
    turnRejects: null as Error | null, // the turn request itself rejects (the contact is gone), instead of returning a result
    sendReplyDelayMs: { I: 0, R: 0 }, // the service delivers the frame at once but reports the outcome this long afterwards, on the fake clock
    sendOutcomeLate: null as SendOutcome | null, // with a delay: the outcome reported late (default: the normal one)
    relayOnlyR: false,
    I: undefined as PeerSessionImpl | undefined,
    R: undefined as PeerSessionImpl | undefined,
    ended: [] as PeerSessionImpl[],
  };
  const mkHost = (side: 'I' | 'R', identity: Identity, peer: Identity): SessionHost => {
    let seq = 0;
    const contact: ContactRecord = contactOf(peer);
    return {
      clock, identity, contact,
      peers: (config) => (events.push(`peer:${side}:${config.iceTransportPolicy ?? 'all'}`), net.peers(config)),
      stun: () => opts.stun ?? [{ urls: 'stun:stun.example.test:3478' }],
      send: async (type, sessionId, payload) => {
        events.push(`send:${side}:${type.toString(16)}`);
        bus.push({ from: side, type, payload, at: clock.now(), sessionId });
        if (state.sendOutcome !== 'sent') return state.sendOutcome;
        if (state.drop(side, type)) return 'sent';
        const m: SignalMessage = { type, sessionId, sentAt: clock.now(), seq: seq++, payload };
        queueMicrotask(() => {
          if (side === 'I') {
            if (type === 0x01 && !state.R) {
              state.R = PeerSessionImpl.respond(hostR, sessionId, payload, { relayOnly: state.relayOnlyR });
              return;
            }
            state.R?.onSignal(m);
          } else state.I?.onSignal(m);
        });
        if (state.sendReplyDelayMs[side] > 0) {
          await new Promise<void>((res) => clock.setTimer(state.sendReplyDelayMs[side], res));
          if (state.sendOutcomeLate) return state.sendOutcomeLate;
        }
        return 'sent';
      },
      turn: async () => {
        state.turnCalls[side]++;
        events.push(`turn:${side}`);
        if (state.turnDelayMs > 0) await new Promise<void>((res) => clock.setTimer(state.turnDelayMs, res));
        if (state.turnRejects) throw state.turnRejects;
        return side === 'I' ? state.turnI : state.turnR;
      },
      handshakes: opts.handshakes,
      ended: (s) => void state.ended.push(s),
    } as SessionHost;
  };
  const hostI = mkHost('I', IDENTITY_A, IDENTITY_B);
  const hostR = mkHost('R', IDENTITY_B, IDENTITY_A);
  const sid = new Uint8Array(16).fill(0x77);
  const pcOf = (side: 'I' | 'R'): FakePeer => net.pcs[side === 'I' ? 0 : net.pcs.length - 1]!;
  return {
    clock, net, bus, events, state, hostI, hostR, sid,
    startI(relayOnly = false) {
      state.I = PeerSessionImpl.initiate(hostI, sid, { relayOnly });
      return state.I;
    },
    pcI: () => net.pcs.find((p) => p.localDescriptions[0]?.type === 'offer' || p.remoteDescriptions[0]?.type === 'answer')!,
    pcR: () => net.pcs.find((p) => p.remoteDescriptions[0]?.type === 'offer')!,
    pcOf,
    sent: (from: 'I' | 'R', type: number) => bus.filter((b) => b.from === from && b.type === type),
    settle,
  };
}
export type Rig = ReturnType<typeof rig>;
