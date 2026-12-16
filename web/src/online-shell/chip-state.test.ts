// The state of the header chip (UI spec "Shared components", `OnlineChip`: "activation(); connection.kind"; gallery `CHIP`: offline, connecting, online, lost).
// Oracle: the gallery (core.py, `CHIP`, and the lobby states of flows 1, 3 and 10, which name the chip of each state) and ADR 0007, row S13 (offline after every page load).
import { describe, expect, it, vi } from 'vitest';
import { chipKindOf, currentChipKind, setChipKind, subscribeChip } from './chip-state';

const off = { kind: 'offline-default' } as const;
describe('chipKindOf', () => {
  it('a page without activation says offline, also with a leader gone', () => {
    expect(chipKindOf(off, null)).toBe('offline');
    expect(chipKindOf({ kind: 'offline-default' }, 'online')).toBe('offline'); // a stale connection value never turns the chip on
  });
  it('activating and a connection that is being built say connecting', () => {
    expect(chipKindOf({ kind: 'activating' }, null)).toBe('connecting');
    expect(chipKindOf({ kind: 'online' }, null)).toBe('connecting');
    expect(chipKindOf({ kind: 'online' }, 'connecting')).toBe('connecting');
    expect(chipKindOf({ kind: 'online' }, 'delayed')).toBe('connecting');
  });
  it('an activated tab that is connected and a follower say online', () => {
    for (const c of ['online', 'follower']) expect(chipKindOf({ kind: 'online' }, c), c).toBe('online');
  });
  // Oracle: UI spec, flow 3, below table 3.1-3.5: "`connection.kind === 'idle'` and `'connecting'` have no drawn state" and show "Connecting"; transport/states.ts: `idle` is "consent, but no need holds",
  // so no socket is open and the tab is not online.
  it('an idle instance (no socket is open) says connecting, never online', () => {
    expect(chipKindOf({ kind: 'online' }, 'idle')).toBe('connecting');
  });
  it('an activated tab that is not connected says not connected', () => {
    for (const c of ['waiting', 'replaced', 'unreachable', 'ended']) expect(chipKindOf({ kind: 'online' }, c), c).toBe('not-connected');
  });
  it('an instance that is off or not configured says offline; leaving says offline', () => {
    expect(chipKindOf({ kind: 'online' }, 'off')).toBe('offline');
    expect(chipKindOf({ kind: 'online' }, 'not-configured')).toBe('offline');
    expect(chipKindOf({ kind: 'leaving' }, 'online')).toBe('offline');
  });
});

describe('the shared state', () => {
  it('starts offline (D8: every page load starts offline) and tells its listeners about each change, once', () => {
    expect(currentChipKind()).toBe('offline');
    const l = vi.fn();
    const off1 = subscribeChip(l);
    setChipKind('online');
    expect(currentChipKind()).toBe('online');
    setChipKind('online'); // no change, no call
    setChipKind('offline');
    off1();
    setChipKind('connecting');
    expect(l).toHaveBeenCalledTimes(2);
    setChipKind('offline');
  });
});
