// The routes of the online mode (UI spec, "Routes and state"; criterion 78). Oracle: the spec: "#online (the Online tab...), #online/privacy and #online/games; layer 3 opens
// without the online mode, so its route lies outside #online/ (#privacy-notice)"; the existing routes of the app are `#/about` (hash router with a slash), so the proposals take
// the same form `#/online`; "No address holds a contact ID, a fingerprint, a contact's name or a pairing ID".
import { describe, expect, it } from 'vitest';
import { hrefOf, parseOnlineRoute } from './routes';
import type { OnlineRoute } from './routes';

const ROUTES: OnlineRoute[] = ['lobby', 'privacy', 'games', 'notice'];

describe('parseOnlineRoute', () => {
  it.each([
    ['#/online', 'lobby'],
    ['#/online/privacy', 'privacy'],
    ['#/online/games', 'games'],
    ['#/privacy-notice', 'notice'],
    ['#online', 'lobby'], // the spec's own spelling of the proposal
    ['#online/privacy', 'privacy'],
    ['#privacy-notice', 'notice'],
  ])('%s is the route %s', (hash, route) => {
    expect(parseOnlineRoute(hash)).toBe(route);
  });
  it.each(['', '#', '#/', '#/play', '#/about', '#/about/online', '#/bench', '#g=v1.abc', '#/online/unknown', '#/online/privacy/extra', '#/onlinex', '#/privacy-notice/x'])('%s is no online route', (hash) => {
    expect(parseOnlineRoute(hash)).toBeNull();
  });
  it('does not read a query or a person into the address: a route with anything after it is no route', () => {
    expect(parseOnlineRoute('#/online?contact=abc')).toBeNull();
    expect(parseOnlineRoute('#/online/privacy/Grandma')).toBeNull();
  });
});

describe('hrefOf (criterion 78)', () => {
  it.each(ROUTES)('the address of %s parses back to it', (route) => {
    expect(parseOnlineRoute(hrefOf(route))).toBe(route);
  });
  it('gives four different fixed addresses that hold nothing but the route', () => {
    const all = ROUTES.map(hrefOf);
    expect(new Set(all).size).toBe(4);
    for (const href of all) expect(href).toMatch(/^#\/[a-z/-]+$/);
    expect(all).toEqual(['#/online', '#/online/privacy', '#/online/games', '#/privacy-notice']);
  });
});
