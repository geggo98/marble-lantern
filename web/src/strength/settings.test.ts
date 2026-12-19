import { describe, expect, it } from 'vitest';
import { DEFAULT_STRENGTH, STRENGTH_KEY, browserStrengthStore, memoryStrengthStore, parseStrength, serializeStrength } from './settings';

describe('strength settings', () => {
  it('a fresh store (no key) is adaptive + considerate, not a guest (owner decision 2026-12-19)', () => {
    expect(parseStrength(null)).toEqual({ mode: 'adaptive', style: 'considerate', guest: false });
    const storage = new Map<string, string>();
    const store = browserStrengthStore(() => ({ getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) }) as unknown as Storage);
    expect(store.load()).toEqual(DEFAULT_STRENGTH);
  });

  it('reads back what was written, under the key ml.strength.v1', () => {
    const storage = new Map<string, string>();
    const fake = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) } as unknown as Storage;
    const a = browserStrengthStore(() => fake);
    a.save({ mode: 'manual', style: 'cooperative', guest: true });
    expect(JSON.parse(storage.get(STRENGTH_KEY)!)).toEqual({ v: 1, mode: 'manual', style: 'cooperative', guest: true });
    expect(browserStrengthStore(() => fake).load()).toEqual({ mode: 'manual', style: 'cooperative', guest: true });
  });

  it.each([
    ['damaged json', '{'],
    ['wrong version', '{"v":2,"mode":"manual","style":"classic","guest":false}'],
    ['unknown mode', '{"v":1,"mode":"auto","style":"classic","guest":false}'],
    ['unknown style', '{"v":1,"mode":"manual","style":"nice","guest":false}'],
    ['guest not a boolean', '{"v":1,"mode":"manual","style":"classic","guest":"no"}'],
    ['an array', '[]'],
    ['null', 'null'],
  ])('%s gives the default', (_what, text) => {
    expect(parseStrength(text)).toEqual(DEFAULT_STRENGTH);
  });

  it('storage that throws or is missing falls back to memory', () => {
    const broken = browserStrengthStore(() => { throw new Error('blocked'); });
    broken.save({ mode: 'manual', style: 'classic', guest: false });
    expect(broken.load().mode).toBe('manual');
    const none = browserStrengthStore(() => null);
    none.save({ mode: 'manual', style: 'considerate', guest: true });
    expect(none.load()).toEqual({ mode: 'manual', style: 'considerate', guest: true });
  });

  it('serialize and the memory store round-trip', () => {
    const s = { mode: 'manual', style: 'considerate', guest: false } as const;
    expect(parseStrength(serializeStrength(s))).toEqual(s);
    const m = memoryStrengthStore();
    m.save(s);
    expect(m.load()).toEqual(s);
  });
});

// Requirement (D5): after a failed write the memory copy stays the truth; a stale stored value must not overwrite it.
describe('lost writes (ml.strength.v1)', () => {
  const failing = (stored: string | null, getThrows = false): Storage => ({
    getItem: () => { if (getThrows) throw new Error('blocked'); return stored; },
    setItem: () => { throw new Error('quota'); },
  }) as unknown as Storage;
  const stale = serializeStrength({ mode: 'adaptive', style: 'classic', guest: false });
  it('setItem throws, getItem works: the next load returns the unsaved settings', () => {
    const store = browserStrengthStore(() => failing(stale));
    store.save({ mode: 'manual', style: 'cooperative', guest: true });
    expect(store.load()).toEqual({ mode: 'manual', style: 'cooperative', guest: true });
  });
  it('setItem and getItem throw: the memory copy serves as before', () => {
    const store = browserStrengthStore(() => failing(stale, true));
    store.save({ mode: 'manual', style: 'cooperative', guest: true });
    expect(store.load()).toEqual({ mode: 'manual', style: 'cooperative', guest: true });
  });
});
