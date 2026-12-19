// Public surface of layer 2 (concessions). Reading order: README.md.
export { classicProfile } from './profile';
export type { ConcessionProfile, PlayStyle } from './profile';
export { hopMetrics } from './hop-metrics';
export type { HopMetric, HopMetrics } from './hop-metrics';
export { DELTA_CONSIDERATE, DELTA_COOPERATIVE, LAMBDA, deniedStepPenalty, styleDelta } from './considerate';
export { ladderTerm } from './ladders';
export { RACE_MOVE_POINTS, drawBudget, effectiveLoss, mulberry32 } from './error-budget';
export type { Rng } from './error-budget';
export { chooseMove } from './chooser';
export type { ChooserInput } from './chooser';
export { ConcessionEngine } from './concession-engine';
export type { HopGainSource } from './concession-engine';
