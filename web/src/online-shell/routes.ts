/**
 * The routes of the online mode (hash router, as `#/about`): the Online tab, "Online privacy", the finished games and the privacy notice (layer 3).
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, "Routes and state" (proposal; "the existing hash routes of `App.tsx` decide the final form": they use
 * the slash form `#/about`, so these do too; the spec's own spelling without the slash parses as well). Layer 3 lies outside `#/online`, because it opens without the
 * online mode.
 * Rationale: an address travels into the browser history; it holds a route and nothing about a person (criterion 78). Which contact or pairing is open is memory only.
 * Limits: eager shell file: no import from `web/src/online/`, no text.
 */
export type OnlineRoute = 'lobby' | 'privacy' | 'games' | 'notice';

const HREF: Record<OnlineRoute, string> = {
  lobby: '#/online',
  privacy: '#/online/privacy',
  games: '#/online/games',
  notice: '#/privacy-notice',
};

export function hrefOf(route: OnlineRoute): string {
  return HREF[route];
}

/** The route of a location hash, or `null` for every other address (including an online address with anything after it). */
export function parseOnlineRoute(hash: string): OnlineRoute | null {
  const body = hash.replace(/^#\/?/, '');
  switch (body) {
    case 'online':
      return 'lobby';
    case 'online/privacy':
      return 'privacy';
    case 'online/games':
      return 'games';
    case 'privacy-notice':
      return 'notice';
    default:
      return null;
  }
}
