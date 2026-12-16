/**
 * What the bridge of the game screen needs of the browser: the way to the online screens, a new tab, the address of the page and the copy of a link.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, state 8.17 (the link to the contact page), the end actions of flow 8 ("New challenge", "Back to the lobby"), "Routes and state" (no address holds a
 * contact ID: the request travels in memory, `contact-request.ts`), and the game spec, "Continuing a position" ("From a live game the continuation opens in a new browser tab").
 * Rationale: the bridge takes these as parameters so that its tests need no browser; this module is the one place that touches `window`.
 * Limits: a tab that `window.open` opens starts offline (owner decision D8), and `noopener` keeps it from reaching back into this one.
 */
import { helpLevelOf } from '../../game/hints-policy';
import { loadGuideLevel } from '../../guides/preference';
import { hrefOf } from '../../online-shell/routes';
import { requestContact } from '../../online-shell/contact-request';
import { copyInvite } from '../contacts/share.ts';
import type { GameBridgeDeps } from './game-bridge';

export function browserBridgeDeps(): Pick<GameBridgeDeps, 'goLobby' | 'openContactPage' | 'openNewTab' | 'href' | 'copy' | 'storedHelpLevel'> {
  return {
    goLobby: (contactId, then) => {
      if (then === 'challenge') requestContact({ contactId, then });
      window.location.hash = hrefOf('lobby');
    },
    openContactPage: (contactId) => {
      requestContact({ contactId, then: 'page' });
      window.location.hash = hrefOf('lobby');
    },
    openNewTab: (href) => void window.open(href, '_blank', 'noopener'),
    href: () => window.location.href,
    copy: (url) => copyInvite(url),
    storedHelpLevel: () => helpLevelOf(loadGuideLevel(), false),
  };
}
