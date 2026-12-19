/**
 * The texts of the link from the offline build to the network version (the build with the online mode), in the footer and in the play screen's row "Online privacy". Eager file, imported only
 * behind `__ML_ONLINE_APP_URL__ !== ''`, so a build without an address holds none of it.
 *
 * Origin: the owner's wish of 2026-12-19 ("the Pages version must not just disable the online mode, it must point to the online version with a link"); the terms "network version" and "online mode"
 * are the owner's decision of 2026-12-19 (`docs/web-ui.md`, "Link to the network version"). Deviation from the main catalog (`web/src/i18n/en.json`, `de.json`): those files are one object that
 * every build holds whole, so the keys would make a build without an address differ from the build before this change. They live here, as the keys of `web/src/online-shell/texts.ts` do for the
 * same reason.
 * Rationale: `scripts/web/build.zsh` fails a build that has an address and still holds a placeholder `[[TEXT NEEDED: purpose]]`, so that no placeholder reaches the visitors of the site.
 * Texts revised 2026-12-19: the notice says what the network version adds (play with friends over the internet), that it loads from Cloudflare servers, also outside the EU (the owner's hosting
 * decision of 2026-12-19: a Cloudflare Worker serves it, so opening it sends the visitor's IP address to Cloudflare before any opt-in), that its online mode stays off until the player turns it on,
 * and that this page sends nothing there (the anchor sends no request before the click: `OnlineAppLink.tsx`).
 * Limits: only the two keys of this link may live here; nothing about the online mode itself (the keys of `online-shell/texts.ts` and `online/i18n/`).
 */
import { useSyncExternalStore } from 'react';
import { i18n } from '../i18n/i18n';

export const linkEn = {
  'online.link.notice':
    'The network version lets you play with friends over the internet. It loads from Cloudflare servers, also outside the EU, and its online mode stays off until you turn it on. This page sends nothing there.',
  'online.link.anchor': 'Open the network version',
} as const;
export type LinkKey = keyof typeof linkEn;

export const linkDe: Record<LinkKey, string> = {
  'online.link.notice':
    'In der Netzwerk-Version kannst du mit Freunden über das Internet spielen. Sie kommt von Cloudflare-Servern, auch außerhalb der EU, und ihr Online-Modus bleibt aus, bis du ihn einschaltest. Diese Seite schickt nichts dorthin.',
  'online.link.anchor': 'Netzwerk-Version öffnen',
};

/** The text of a key in the active language; German falls back to English, never to an empty string. */
export function useLinkT(): { t: (key: LinkKey) => string } {
  const language = useSyncExternalStore(
    (listener) => i18n.subscribe(listener),
    () => i18n.current,
  );
  return { t: (key) => (language === 'de' && linkDe[key] ? linkDe[key] : linkEn[key]) };
}
