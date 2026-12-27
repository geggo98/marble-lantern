/**
 * The texts of the eager shell of the online mode: header chip, tab, menu row of "Online privacy", the footer link to the privacy notice and the row of the start dialog to the lobby
 * (`online.shell.start.*`, approved by the owner on 2026-12-27 with the start-dialog design).
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, "Online parts inside eager components", rule 4 (keys `online.shell.*`); texts from the signed-off design gallery
 * (`web/design/online/_tools/gen/core.py`, `CHIP`, and `flows_b.py`, `menu_sheet`), the label of the link to the notice from ADR 0007, "Labels of the controls": it names the
 * imprint too, because the notice holds it as section 16 (owner's decision of 2026-12-26).
 * Deviation: the spec puts these keys into `web/src/i18n/en.json` and `de.json`. That file is one object that every build holds whole, so an offline build would hold online
 * keys (criterion 11: no online marker text, "no online key in any chunk"). They live here, in a module that only the shell imports, which an offline build drops.
 * Limits: eager shell file; nothing else of the online mode's texts may be added here.
 */
import { useSyncExternalStore } from 'react';
import { i18n } from '../i18n/i18n';

export const shellEn = {
  'online.shell.chip.offline': 'Offline',
  'online.shell.chip.connecting': 'Connecting',
  'online.shell.chip.online': 'Online',
  'online.shell.chip.not_connected': 'Not connected',
  'online.shell.nav.online': 'Online',
  'online.shell.menu_privacy.label': 'Online privacy',
  'online.shell.menu_privacy.hint': 'Online mode, hide your IP address, delete data',
  'online.shell.footer_privacy': 'Privacy notice and imprint',
  'online.shell.start.label': 'Online: with friends over the internet',
  'online.shell.start.hint': 'Opens the online lobby. You stay offline until you select “Go online” there.',
} as const;
export type ShellKey = keyof typeof shellEn;

export const shellDe: Record<ShellKey, string> = {
  'online.shell.chip.offline': 'Offline',
  'online.shell.chip.connecting': 'Verbindet',
  'online.shell.chip.online': 'Online',
  'online.shell.chip.not_connected': 'Nicht verbunden',
  'online.shell.nav.online': 'Online',
  'online.shell.menu_privacy.label': 'Online-Privatsphäre',
  'online.shell.menu_privacy.hint': 'Online-Modus, IP-Adresse verbergen, Daten löschen',
  'online.shell.footer_privacy': 'Datenschutz und Impressum',
  'online.shell.start.label': 'Online: mit Freunden übers Internet',
  'online.shell.start.hint': 'Öffnet die Online-Lobby. Du bleibst offline, bis du dort „Online gehen“ wählst.',
};

/** The text of a key in the active language; German falls back to English, never to an empty string. */
export function useShellT(): { t: (key: ShellKey) => string } {
  const language = useSyncExternalStore(
    (listener) => i18n.subscribe(listener),
    () => i18n.current,
  );
  return { t: (key) => (language === 'de' && shellDe[key] ? shellDe[key] : shellEn[key]) };
}
