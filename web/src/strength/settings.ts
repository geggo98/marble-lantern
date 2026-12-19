// STRENGTH SETTINGS: how the engine's strength is chosen (adaptive or manual), the play style, and guest mode.
//
// WHAT IT DOES, IN PLAIN WORDS
//   Keeps three choices of the person in localStorage under `ml.strength.v1`: the mode (`adaptive` lets the engine follow the
//   person's results, `manual` keeps the strength the slider shows), the play style (classic, considerate, cooperative) and the
//   guest switch ("a guest is playing": the rating is frozen).
//
// THE RULE, WITH A WORKED EXAMPLE
//   Stored text `{"v":1,"mode":"manual","style":"classic","guest":false}` reads back as exactly that. Missing key, damaged JSON, a
//   wrong version or any field of the wrong type gives the DEFAULT: adaptive, considerate, no guest. So a fresh browser plays
//   adaptive and considerate; an old browser (no key) does the same, because nothing was ever chosen.
//   A game LINK never changes these settings and never carries the mode (game-url.ts): a game opened from a link plays manual.
//
// ORIGIN, RATIONALE, LIMITS
//   Origin: owner decision of 2026-12-19 (default for new users: adaptive + considerate; old links stay classic), plan "Phase 2".
//   Rationale: the choice belongs to the person, not to a game, so it is stored apart from the start choice (`ml.start-choice`).
//   Limits: storage can be missing or blocked: every read and write is guarded and a memory copy serves the page.
import type { PlayStyle } from '../concessions/profile';

export type StrengthMode = 'adaptive' | 'manual';

export interface StrengthSettings {
  mode: StrengthMode;
  style: PlayStyle;
  /** A guest plays: the rating does not move (adaptive/counting.ts guest rule). */
  guest: boolean;
}

export const STRENGTH_KEY = 'ml.strength.v1';
export const DEFAULT_STRENGTH: Readonly<StrengthSettings> = Object.freeze({ mode: 'adaptive', style: 'considerate', guest: false });

const STYLES: readonly PlayStyle[] = ['classic', 'considerate', 'cooperative'];

/** The settings a stored text holds; anything that is not exactly valid gives the default. */
export function parseStrength(text: string | null): StrengthSettings {
  if (!text) return { ...DEFAULT_STRENGTH };
  try {
    const v = JSON.parse(text) as Record<string, unknown> | null;
    if (!v || typeof v !== 'object' || Array.isArray(v) || v.v !== 1) return { ...DEFAULT_STRENGTH };
    if ((v.mode !== 'adaptive' && v.mode !== 'manual') || !STYLES.includes(v.style as PlayStyle) || typeof v.guest !== 'boolean') return { ...DEFAULT_STRENGTH };
    return { mode: v.mode, style: v.style as PlayStyle, guest: v.guest };
  } catch {
    return { ...DEFAULT_STRENGTH };
  }
}

export const serializeStrength = (s: StrengthSettings): string => JSON.stringify({ v: 1, mode: s.mode, style: s.style, guest: s.guest });

export interface StrengthStore {
  load(): StrengthSettings;
  save(settings: StrengthSettings): void;
}

/** The store of the page: localStorage when it works, memory otherwise. */
export function browserStrengthStore(storage: () => Storage | null = () => globalThis.localStorage ?? null): StrengthStore {
  let memory: StrengthSettings = { ...DEFAULT_STRENGTH };
  let dirty = false; // a write failed: the memory copy is newer than the stored text and stays the truth until a save works
  return {
    load() {
      try {
        const s = storage();
        if (s && !dirty) memory = parseStrength(s.getItem(STRENGTH_KEY));
      } catch {
        /* blocked: keep the memory copy */
      }
      return { ...memory };
    },
    save(settings) {
      memory = { ...settings };
      try {
        storage()?.setItem(STRENGTH_KEY, serializeStrength(memory));
        dirty = false;
      } catch {
        dirty = true;
        /* full or blocked: the memory copy still serves this page */
      }
    },
  };
}

/** A store that lives in memory only (tests and previews). */
export function memoryStrengthStore(initial: Partial<StrengthSettings> = {}): StrengthStore {
  let value: StrengthSettings = { ...DEFAULT_STRENGTH, ...initial };
  return { load: () => ({ ...value }), save: (s) => void (value = { ...s }) };
}
