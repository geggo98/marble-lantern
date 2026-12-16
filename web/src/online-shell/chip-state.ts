/**
 * The state of the header chip: one value in memory that the local tier writes and the chip reads.
 *
 * Origin: UI spec, "Shared components" (`OnlineChip`: `activation()`, `connection.kind`) and "Code splitting", tier table: the chip is eager shell and says "Offline"
 * until the local tier has loaded, which owner decision D8 makes true, because every activation click sits in a screen of the local tier.
 * Rationale: the eager shell may not import `gate.ts` (no source under `web/src/online/` is eager), so the local tier pushes the value in.
 * Limits: memory only; nothing is stored. A new page load starts `offline`.
 */
export type ChipKind = 'offline' | 'connecting' | 'online' | 'not-connected';
export interface ActivationLike {
  kind: 'offline-default' | 'activating' | 'online' | 'leaving';
}

/** The chip of an activation state and the kind of the connection (`ConnectionState['kind']`, or `null` while there is no instance). */
export function chipKindOf(activation: ActivationLike, connection: string | null): ChipKind {
  if (activation.kind === 'activating') return 'connecting';
  if (activation.kind !== 'online') return 'offline'; // offline-default and leaving: a stale connection value never turns the chip on
  switch (connection) {
    case 'online':
    case 'follower':
      return 'online';
    case 'waiting':
    case 'replaced':
    case 'unreachable':
    case 'ended':
      return 'not-connected';
    case 'off':
    case 'not-configured':
      return 'offline';
    default:
      return 'connecting'; // no instance yet, connecting, delayed, idle (no socket is open: UI spec, flow 3)
  }
}

let current: ChipKind = 'offline';
const listeners = new Set<() => void>();

export function currentChipKind(): ChipKind {
  return current;
}
export function setChipKind(kind: ChipKind): void {
  if (kind === current) return;
  current = kind;
  for (const l of [...listeners]) l();
}
export function subscribeChip(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
