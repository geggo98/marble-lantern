/**
 * The presence of a contact: a glyph and a word, never a colour alone (UI spec, "Accessibility", rule 2; criterion 66).
 * Origin: the gallery (`core.py`, `presence()`); design rule 2: presence is shown only while the tab is connected; otherwise "Not known while ...".
 */
import { useOnlineT } from '../i18n/index';
import type { OnlineKey } from '../i18n/index';
import { Ico } from './icons';
import type { IconName } from './icons';

export type PresenceKind = 'online' | 'offline' | 'probing' | 'unavailable' | 'hidden' | 'unknown' | 'unknown_not_connected';
const GLYPH: Record<PresenceKind, IconName> = {
  online: 'p-online',
  offline: 'p-offline',
  probing: 'p-probing',
  unavailable: 'p-unavailable',
  hidden: 'p-hidden',
  unknown: 'p-unknown',
  unknown_not_connected: 'p-unknown',
};

export function PresenceTag({ kind }: { kind: PresenceKind }): React.JSX.Element {
  const { t } = useOnlineT();
  return (
    <span className="ml-ol-presence" data-p={kind === 'unknown_not_connected' ? 'unknown' : kind}>
      <Ico name={GLYPH[kind]} fill={kind === 'online'} dashed={kind === 'probing'} />
      {t(`online.presence.${kind}` as OnlineKey)}
    </span>
  );
}
