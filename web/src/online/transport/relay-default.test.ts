/**
 * The relay mode of a signalling client before its first `hello` (owner decision R1 of 2026-12-10, ADR 0008).
 * Oracle: docs/plans/2026-12-08-online-transport.spec.md, "Path": "In the committed mode `ws` the order is therefore: the direct path
 * first, then the WebSocket relay"; the task of 2026-12-10, (a): the relay fallback defaults to `ws`. The mode of a `hello` still wins.
 * Contribution: the initial value of `#relay` in `SignallingClient`.
 */
import { describe, expect, it } from 'vitest';
import { connectionId } from '../crypto/index.ts';
import V from '../crypto/vectors/protocol-v1.json' with { type: 'json' };
import { SignallingClient } from './signalling-client.ts';
import { until } from './testing/fake-clock.ts';
import { hex, world } from './testing/helpers.ts';

const SECRET = hex(V.presence.connectionIds.installSecret);

function setup() {
  const w = world();
  const states: { kind: string }[] = [];
  const client = new SignallingClient({
    url: 'wss://signal.example.test/v2/ws',
    sockets: w.server.sockets,
    clock: w.clock,
    connectionId: (d) => connectionId(SECRET, d),
    random: () => 0.5,
    events: { state: (s) => states.push(s) },
  });
  return { ...w, client, states };
}

describe('relay mode default (R1)', () => {
  it('is ws before any hello has arrived', () => {
    expect(setup().client.relayMode()).toBe('ws');
  });

  it('is the mode of the hello once one has arrived, also turn', async () => {
    const s = setup();
    s.server.opts.relay = 'turn';
    s.client.acquire('presence');
    await s.clock.advance(3001);
    await until('online', () => s.states.at(-1)?.kind === 'online');
    expect(s.client.relayMode()).toBe('turn');
  });
});
