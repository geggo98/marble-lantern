// @vitest-environment jsdom
/**
 * The levels of an opened game travel in memory (UI spec, "The help levels of an opened game", criteria 49 and 48).
 * Oracle: the spec's rules 1 and 2: at most one entry in module memory; `openedGame(address)` returns the entry only when its argument equals the address string of the entry, any other address gives `null`;
 * a second "Open" replaces the entry; the module writes nothing to any storage ("The module ... writes nothing to any storage"); the address of a saved game holds moves and variant only (owner decision R4).
 * Contribution: every branch of `opened-game.ts`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetOpenedGame, openedGame, rememberOpenedGame } from './opened-game';
import type { OpenedGame } from './opened-game';

const entry = (address: string, levels: OpenedGame['levels'] = [0, 2], sourceName = 'Grandma'): OpenedGame => ({ address, levels, sourceName });
afterEach(() => forgetOpenedGame());

describe('opened-game.ts', () => {
  it('returns the entry for the address that it was remembered under, and null for every other address', () => {
    rememberOpenedGame(entry('#g=v1.AgvAAA', [0, 2], 'Grandma'));
    expect(openedGame('#g=v1.AgvAAA')).toEqual({ address: '#g=v1.AgvAAA', levels: [0, 2], sourceName: 'Grandma' });
    expect(openedGame('#g=v1.AgvAAB')).toBeNull();
    expect(openedGame('#g=v1.AgvAAA&j=long')).toBeNull();
    expect(openedGame('')).toBeNull();
  });
  it('holds nothing before the first "Open"', () => {
    expect(openedGame('#g=v1.AgvAAA')).toBeNull();
  });
  it('holds at most one entry: a second "Open" replaces the first', () => {
    rememberOpenedGame(entry('#g=v1.AAAA', [1], 'Grandma'));
    rememberOpenedGame(entry('#g=v1.BBBB', [2], 'Climbing club'));
    expect(openedGame('#g=v1.AAAA')).toBeNull();
    expect(openedGame('#g=v1.BBBB')?.sourceName).toBe('Climbing club');
  });
  it('two saved games with the same moves share an address: the entry of the last "Open" wins', () => {
    rememberOpenedGame(entry('#g=v1.AgvAAA', [0, 0], 'Grandma'));
    rememberOpenedGame(entry('#g=v1.AgvAAA', [2, 2], 'Office'));
    expect(openedGame('#g=v1.AgvAAA')).toMatchObject({ levels: [2, 2], sourceName: 'Office' });
  });
  it('keeps a copy: a later change of the list that the caller passed does not change the entry', () => {
    const levels: OpenedGame['levels'] = [0, 1];
    rememberOpenedGame(entry('#g=v1.AAAA', levels));
    (levels as number[]).push(2);
    expect(openedGame('#g=v1.AAAA')?.levels).toEqual([0, 1]);
  });
  it('writes nothing to any storage (localStorage, sessionStorage, IndexedDB)', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem');
    const open = vi.fn();
    vi.stubGlobal('indexedDB', { open });
    rememberOpenedGame(entry('#g=v1.AAAA'));
    openedGame('#g=v1.AAAA');
    expect(set).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(localStorage.length + sessionStorage.length).toBe(0);
    vi.unstubAllGlobals();
    set.mockRestore();
  });
});
