// What the engine sheet hands back: the strength the person chose. Adaptive carries no level (the rating decides at the start of
// each game); manual carries the level of the slider (a preset index, or a custom node budget).
import type { PlayStyle } from '../concessions/profile';

export type StrengthChoice =
  | { mode: 'adaptive'; style: PlayStyle; guest: boolean }
  | { mode: 'manual'; level: number; style: PlayStyle; guest: boolean };
