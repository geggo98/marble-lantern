/**
 * Feeds the header chip of the eager shell with the activation state and the connection state of this tab.
 * Origin: UI spec, "Shared components" (`OnlineChip`) and the tier table: the eager shell may not import `gate.ts`, so the local tier, once loaded, pushes the state into `online-shell/chip-state.ts`.
 * Limits: starts when the local tier loads (every activation click sits in a screen of the local tier, owner decision D8); memory only.
 */
import { chipKindOf, setChipKind } from '../../online-shell/chip-state';
import { activation, onActivation } from '../gate.ts';
import { onSession, session } from './load-network';

let started = false;
let connectionKind: string | null = null;
let stopConnection: (() => void) | null = null;

const update = (): void => setChipKind(chipKindOf(activation(), connectionKind));

function follow(): void {
  stopConnection?.();
  stopConnection = null;
  const s = session();
  connectionKind = s ? s.online.state().connection.kind : null;
  if (s) {
    stopConnection = s.online.subscribe((state) => {
      connectionKind = state.connection.kind;
      update();
    });
  }
  update();
}

export function startChipBridge(): void {
  if (started) return;
  started = true;
  onActivation(update);
  onSession(follow);
  follow();
}
