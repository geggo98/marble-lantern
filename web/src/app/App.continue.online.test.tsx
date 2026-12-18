// @vitest-environment jsdom
// The online parts of "Continue this game?" in a signal-URL build (UI spec, "`StartDialog` in the eager shell", item 2; flow 11; criteria 51, 80).
// Oracle: "In a signal-URL build, `App` fills [the slot] with `ContinueOnline` of the local tier, loaded through `load-local.ts` when the dialog opens for a two-player link without `h`. ... While the chunk loads, and
// in an offline build, the slot is empty." The local tier is a double that records when it loads and which ply, address and position its parts get.
// Contribution: `use-continue-parts.tsx` of the shell and the wiring of `online` in `App.tsx`.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearEngines } from '../engines/registry';
import { seeded } from '../engines/testing/fake-engine';
import { tinyLegalMoves } from '../engines/testing/tiny-moves';
import { applyMove, initialOwners, sideToMove } from '../game/board-state';
import { App } from './App';
import { registerFakeEngine } from './dev-fake';
import { FakeNavigation } from './fake-navigation';
import { formatGameFragment, formatOnlineFragment } from './game-url';
import { wonGame2 } from '../engines/testing/won-game';
import { playCommands } from '../online-shell/play-slots';

vi.mock('./adapters', () => ({ loadManifest: vi.fn() }));
const entry = vi.hoisted(() => ({ loads: 0, calls: 0, seen: [] as { part: string; ply?: number; address?: string; moves?: number; players?: number; fromPageLoad?: boolean }[] }));
// the loader of the shell is the only way into the local tier: it counts its calls, so that a test sees whether the dialog asked for the tier (a module that is loaded once stays loaded)
vi.mock('../online-shell/load-local', () => ({
  loadLocal: async () => {
    entry.calls++;
    return import('../online/ui/local-entry');
  },
}));
vi.mock('../online/ui/local-entry', () => {
  entry.loads++;
  return {
    OnlineScreens: () => null,
    setGameHost: () => undefined,
    ContinueSource: (p: { address: string; ply: number }) => (entry.seen.push({ part: 'source', ply: p.ply, address: p.address }), <p data-testid="part-source">source {p.ply}</p>),
    ContinueNotice: (p: { fromPageLoad?: boolean }) => (entry.seen.push({ part: 'notice', fromPageLoad: p.fromPageLoad }), <p data-testid="part-notice">notice</p>),
    ContinueChallenge: (p: { moves: readonly number[]; variant: { players: number }; ply: number }) => (entry.seen.push({ part: 'challenge', ply: p.ply, moves: p.moves.length, players: p.variant.players }), <button type="button" data-testid="part-challenge">challenge {p.ply}</button>),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
const q = <T extends Element = HTMLElement>(s: string): T | null => document.querySelector<T>(s);

function legalGame(plies: number, seed = 4): number[] {
  const random = seeded(seed);
  const owner = initialOwners();
  const moves: number[] = [];
  for (let i = 0; i < plies; i++) {
    const legal = tinyLegalMoves(owner, sideToMove(i));
    const move = legal[Math.floor(random() * legal.length)]!;
    applyMove(owner, move);
    moves.push(move);
  }
  return moves;
}
async function open(hash: string): Promise<FakeNavigation> {
  const nav = new FakeNavigation(hash);
  window.matchMedia = ((query: string) => ({ matches: query.includes('reduced'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
  localStorage.setItem('ml.start-choice', '{"v":3,"rows":4}');
  clearEngines();
  registerFakeEngine(0);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<App navigation={nav} manifestLoader={async () => ({ v: 1, version: 't', engines: {} })} />);
  });
  await act(async () => new Promise((r) => setTimeout(r, 20)));
  return nav;
}
beforeEach(() => {
  entry.seen = [];
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});
const MOVES = legalGame(4);
const hash = formatOnlineFragment({ moves: MOVES, variant: { jump: 'adjacent', players: 2 } });

describe('a signal-URL build', () => {
  beforeEach(() => vi.stubGlobal('__ML_SIGNAL__', true));
  it('fills the slots of the dialog of a two-player link without h with the parts of the local tier, with the ply of the step control and the address of the page', async () => {
    const nav = await open(hash);
    await vi.waitFor(() => expect(q('[data-testid="part-source"]')).not.toBeNull());
    expect(q('[data-testid="part-notice"]')).not.toBeNull();
    expect(q('[data-testid="part-challenge"]')?.textContent).toBe('challenge 4');
    expect(entry.seen.find((s) => s.part === 'source')).toMatchObject({ ply: 4, address: nav.hash });
    expect(entry.seen.find((s) => s.part === 'challenge')).toMatchObject({ moves: 4, players: 2 });
    await act(async () => void q<HTMLElement>('[data-choice="step-back"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(q('[data-testid="part-challenge"]')?.textContent).toBe('challenge 3');
    expect(q('[data-testid="part-source"]')?.textContent).toBe('source 3');
  });
  it('tells the line after a reload whether the dialog is the one of the page load: yes at the start, no for a dialog that a later navigation opens (a pasted link, Back)', async () => {
    const nav = await open(hash);
    await vi.waitFor(() => expect(entry.seen.find((s) => s.part === 'notice')).toMatchObject({ fromPageLoad: true }));
    entry.seen = [];
    await act(async () => nav.userNavigates(formatOnlineFragment({ moves: MOVES.slice(0, 2), variant: { jump: 'adjacent', players: 2 } })));
    await vi.waitFor(() => expect(entry.seen.find((s) => s.part === 'notice')).toBeDefined());
    expect(entry.seen.filter((s) => s.part === 'notice').every((s) => s.fromPageLoad === false)).toBe(true);
  });
  it('the parts stand in the dialog: the source before the position, the challenge after "Two players on this device"', async () => {
    await open(hash);
    await vi.waitFor(() => expect(q('[data-testid="part-challenge"]')).not.toBeNull());
    const follows = (a: string, b: string): boolean => !!(q(a)!.compareDocumentPosition(q(b)!) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows('[data-testid="part-source"]', 'output.ml-start__stepper-value')).toBe(true);
    expect(follows('[data-choice="link-two"]', '[data-testid="part-challenge"]')).toBe(true);
  });
  it('does not ask for the local tier for a link with `h` (its dialog has no online part) and not for a page without a link', async () => {
    entry.calls = 0;
    await open(formatGameFragment({ moves: MOVES, humanSide: 1, level: 2 }));
    expect(q('[role="dialog"]')?.textContent).toContain('Continue this game?');
    expect(q('[data-testid="part-challenge"]')).toBeNull();
    expect(entry.calls).toBe(0);
    await act(async () => root.unmount());
    host.remove();
    await open('#/play'); // no link: the dialog "Do you want to begin?"
    expect(entry.calls).toBe(0);
  });
  it('asks for it once for a link without `h`, when the dialog opens', async () => {
    entry.calls = 0;
    await open(hash);
    await vi.waitFor(() => expect(q('[data-testid="part-challenge"]')).not.toBeNull());
    expect(entry.calls).toBe(1);
  });
  // UI spec, slice 7: "Slice 5 built no dialog for a link of three players; slice 7 owns it". The requirement changed with the screens of a game of three people (the challenge keeps three seats), so this
  // test, which said that a link of three players gets no online part, now says that it gets the parts, with the players of the position.
  it('asks for it for a link of three players too, and the challenge part gets the position with its three players', async () => {
    entry.calls = 0;
    const random = seeded(4);
    const v = { jump: 'adjacent', players: 3 } as const;
    const owner = initialOwners(v);
    const moves: number[] = [];
    for (let i = 0; i < 6; i++) {
      const legal = tinyLegalMoves(owner, i % 3, v);
      const move = legal[Math.floor(random() * legal.length)]!;
      applyMove(owner, move);
      moves.push(move);
    }
    await open(formatOnlineFragment({ moves, variant: v }));
    await vi.waitFor(() => expect(q('[data-testid="part-challenge"]')).not.toBeNull());
    expect(entry.calls).toBe(1);
    expect(entry.seen.find((s) => s.part === 'challenge')).toMatchObject({ moves: 6, players: 3 });
  });
});

// slice 5, state 8.12 and the help levels of an opened game, item 5. Oracle: help spec, "Restarting a desynced game": each button "opens the dialog 'Continue this game?' ... on this side's history H. The step control stands at c
// or at the length of H. If that position has an outcome, the control stands one ply earlier"; "the dialog works on the game address cut to that ply"; the entry of the levels is keyed by that address.
// Contribution: the command `continueAt` that the app lends to the network tier, and the address that the online parts of the dialog get.
describe('the command "continue at an address" of the desync card (a signal-URL build)', () => {
  beforeEach(() => vi.stubGlobal('__ML_SIGNAL__', true));
  const at = async (address: string): Promise<void> => {
    await act(async () => playCommands().continueAt!(address));
  };
  it('opens the dialog on the position of the address, with the step control at its length and the online parts keyed by that address, not by the address of the page', async () => {
    await open('#/play');
    const address = formatOnlineFragment({ moves: MOVES.slice(0, 3), variant: { jump: 'adjacent', players: 2 } });
    await at(address);
    expect(q('[role="dialog"]')?.textContent).toContain('Continue this game?');
    expect(q('output.ml-start__stepper-value')?.textContent).toBe('Ply 3 of 3');
    await vi.waitFor(() => expect(entry.seen.find((s) => s.part === 'source')).toMatchObject({ ply: 3, address }));
  });
  it('stands one ply earlier when the position of the address has an outcome (the position of a finished game cannot be chosen)', async () => {
    await open('#/play');
    const won = wonGame2().history;
    await at(formatOnlineFragment({ moves: won, variant: { jump: 'adjacent', players: 2 } }));
    expect(q('output.ml-start__stepper-value')?.textContent).toBe('Ply 118 of 119');
  });
  it('ignores an address that is no game address', async () => {
    await open('#/play');
    const before = q('[role="dialog"]')?.textContent;
    await at('#/about');
    await at('not an address');
    expect(q('[role="dialog"]')?.textContent).toBe(before);
    expect(q('output.ml-start__stepper-value')).toBeNull();
  });
});

describe('an offline build', () => {
  it('shows the step control and "Two players on this device" and nothing of the online mode; the local tier never loads', async () => {
    entry.calls = 0;
    await open(hash);
    expect(q('output.ml-start__stepper-value')?.textContent).toBe('Ply 4 of 4');
    expect(q('[data-choice="link-two"]')).not.toBeNull();
    expect(q('[data-testid="part-challenge"]')).toBeNull();
    expect(entry.calls).toBe(0);
  });
});
