// The header chip of the online mode: the lantern and a word that names the state of this tab. A status, not a control.
// Origin: UI spec, "Shared components" (`OnlineChip`), states 1.1 and 3.x; design rule "the shape carries the state, the text always names it" (gallery README).
// Limits: eager shell file. It reads `chip-state.ts`, which the local tier writes; before the local tier has loaded it says "Offline" (owner decision D8).
import { useSyncExternalStore } from 'react';
import { Icon } from '../ui/primitives';
import { currentChipKind, subscribeChip } from './chip-state';
import type { ChipKind } from './chip-state';
import { useShellT } from './texts';
import type { ShellKey } from './texts';

const KEY: Record<ChipKind, ShellKey> = {
  offline: 'online.shell.chip.offline',
  connecting: 'online.shell.chip.connecting',
  online: 'online.shell.chip.online',
  'not-connected': 'online.shell.chip.not_connected',
};

// The lantern of the gallery sprite (`i-lantern-*`), drawn inline: the chip is eager and the sprite of the app has no lantern.
const BODY = 'M9.5 4.8a2.5 2.5 0 0 1 5 0M8 4.8h8l1.6 2.7H6.4zM7.4 7.5h9.2v9.8a2.4 2.4 0 0 1-2.4 2.4H9.8a2.4 2.4 0 0 1-2.4-2.4zM9 21.2h6';

function Lantern({ lit, out }: { lit: boolean; out: boolean }): React.JSX.Element {
  return (
    <svg className="ml-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={BODY} />
      {lit ? <path d="M12 9.6c1.9 2 2.6 3.5 2.6 4.8a2.6 2.6 0 0 1-5.2 0c0-1.3.7-2.8 2.6-4.8z" fill="currentColor" /> : <path d="M12 14.6v2" />}
      {out && <path d="M3 3.5l18 17" />}
    </svg>
  );
}

export function OnlineChip(): React.JSX.Element {
  const kind = useSyncExternalStore(subscribeChip, currentChipKind, () => 'offline' as ChipKind);
  const { t } = useShellT();
  return (
    <span className={kind === 'online' ? 'ml-badge ml-badge--online ml-ol-chip' : 'ml-badge ml-ol-chip'} data-chip={kind}>
      {kind === 'connecting' ? <Icon name="wait" /> : <Lantern lit={kind === 'online'} out={kind === 'not-connected'} />}
      <span className="ml-badge__text ml-ol-chip__text">{t(KEY[kind])}</span>
    </span>
  );
}
