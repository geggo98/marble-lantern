/**
 * Mutation gaps of the join page (web/join/index.html inline script and web/src/join-main.ts), found by the manual mutation of the decisions of this wave.
 * Oracle: the P2 spec "Join page" and ADR 0006 "The invite page": the fragment of an invite leaves the address bar and the history at once; a fragment that is empty is no invite;
 * the page acts on the invite it shows, also when a second one arrives by a same-document navigation. `takeJoinInvite` (invite.ts) treats '' and '#' as no invite.
 * Contribution: the empty-fragment return of the hashchange handler and the listener of the announcement in join-main.ts, which the tests of join-build.test.ts and
 * join-main.test.ts leave to the browser suite.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fragment = (byte: number) => '#i=v1.' + Buffer.alloc(64, byte).toString('base64url');
const holder = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  delete holder['__mlJoinFragment'];
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** Runs the inline script of `join/index.html` in a sandbox and returns what it did; `change(hash)` sets the address fragment and fires its `hashchange` listeners. */
function inlineScript() {
  const script = /<script>([\s\S]*?)<\/script>/.exec(readFileSync(join(__dirname, '../../../join/index.html'), 'utf8'))![1]!;
  const listeners: Record<string, (() => void)[]> = {};
  const replaced: string[] = [];
  const announced: string[] = [];
  const location = { hash: '', pathname: '/join/' };
  const sandbox: Record<string, unknown> = {
    location,
    history: { replaceState: (_s: unknown, _t: string, url: string) => void replaced.push(url) },
    addEventListener: (type: string, fn: () => void) => void (listeners[type] ??= []).push(fn),
    dispatchEvent: (e: { type: string }) => (announced.push(e.type), true),
    Event: class { constructor(readonly type: string) {} },
  };
  sandbox.globalThis = sandbox;
  vm.runInContext(script, vm.createContext(sandbox));
  const afterLoad = replaced.length;
  expect(listeners['hashchange'], 'control: the handler is registered').toHaveLength(1);
  const change = (hash: string): void => {
    location.hash = hash;
    for (const fn of listeners['hashchange']!) fn();
  };
  return { sandbox, replaced, announced, afterLoad, change };
}

describe('the inline script of the join page', () => {
  it('a hashchange to an empty fragment changes nothing: no replaceState, no handoff, no announcement', () => {
    const run = inlineScript();
    run.change('');
    expect(run.replaced.length).toBe(run.afterLoad);
    expect(run.announced).toEqual([]);
    expect(run.sandbox['__mlJoinFragment'], 'the handoff of the first load (no fragment) stays as it was').toBe('');
  });
  // Review finding (ui and shell, security, medium): a same-document navigation to `#/privacy-notice` replaced the invite that the page shows by an invalid one.
  // Oracle: ADR 0006, "The invite page" (the page acts on the invite it shows; only a second invite replaces it) and `takeJoinInvite`, which treats only a fragment that starts with `#i=` as an invite.
  // Contribution: the check of the prefix in the hashchange handler.
  it.each(['#/privacy-notice', '#i', '#invite', '#I=v1.x', '#x#i='])('a hashchange to the fragment %s, which is no invite, changes nothing: no replaceState, no handoff, no announcement', (hash) => {
    const run = inlineScript();
    run.change(hash);
    expect(run.replaced.length).toBe(run.afterLoad);
    expect(run.announced).toEqual([]);
    expect(run.sandbox['__mlJoinFragment'], 'the handoff of the first load stays as it was').toBe('');
  });
  it('a hashchange to a second invite takes it out of the address bar, hands it over and announces it', () => {
    const run = inlineScript();
    run.change(fragment(2));
    expect(run.replaced.slice(run.afterLoad)).toEqual(['/join/']);
    expect(run.announced).toEqual(['ml-join-fragment']);
    expect(run.sandbox['__mlJoinFragment']).toBe(fragment(2));
  });
});

describe('join-main', () => {
  it('an announced second invite replaces the state of the page', async () => {
    const listeners: Record<string, () => void> = {};
    const attrs: Record<string, string> = {};
    vi.stubGlobal('document', { getElementById: () => ({ setAttribute: (k: string, v: string) => void (attrs[k] = v) }) });
    vi.stubGlobal('addEventListener', (type: string, fn: () => void) => void (listeners[type] = fn));
    holder['__mlJoinFragment'] = fragment(1);
    const main = await import('../../join-main.ts');
    await vi.waitFor(() => expect(main.joinState().kind).toBe('invite'));
    expect(listeners['ml-join-fragment'], 'control: the page listens for the announcement').toBeDefined();
    holder['__mlJoinFragment'] = fragment(2); // what the inline script puts there before it announces
    listeners['ml-join-fragment']!();
    await vi.waitFor(() => {
      const s = main.joinState();
      expect(s.kind === 'invite' ? Array.from(s.invite.fp) : null).toEqual(Array(32).fill(2));
    });
    expect(attrs['data-join']).toBe('invite');
  });
});
