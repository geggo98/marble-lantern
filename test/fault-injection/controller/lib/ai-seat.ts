/**
 * The scenarios of a game of three with the AI seat: two real browsers (players a and b) plus the host's AI. Player a hosts on seat 0, player b is the guest on seat 1, and the
 * AI plays seat 2; the host's page answers `chooseMove` with the fake engine (harness/game.ts).
 *
 * Origin: step 2 of docs/plans/2026-12-14-online-help-and-three-players.spec.md ("Part C: the AI seat", "Seat binding and validation", "Moves and ACKs with two peers"); it replaces the
 * skipped three-player stubs of `three-player.spec.ts` for the case "two people and the AI". Three people (step 3, a mesh of three browsers) are in mesh.ts and three-player.spec.ts.
 * Rationale: the AI's moves are sent by the host as MOVEs, so every wire fault that hits a game of two also hits the AI's moves, and the ACK queue of the host holds two entries at once.
 * Limits: the AI is the fake engine, not a real one; the game has one link per side, the mesh of three links is not exercised.
 */
import { FORGED_AI_MOVE, faultByName, type Fault } from './faults.ts';
import type { AiGame } from './rig.ts';

/** The names that `run.zsh ai NAME...` accepts; run.zsh reads this line, so keep it on one line. */
export const AI_SCENARIO_NAMES = ['lossy-5', 'blackhole-10s+rebuild', 'duplicate-20', 'forged-ai-move'] as const;
export type AiScenarioName = (typeof AI_SCENARIO_NAMES)[number];

/** The guest on seat 1 and the AI on seat 2 (the host is on seat 0); strength 2 of the five levels, which the fake engine ignores. */
export const AI_GAME: AiGame = { guestSeat: 1, strength: 2 };

export const aiFault = (name: AiScenarioName): Fault => (name === 'forged-ai-move' ? FORGED_AI_MOVE : faultByName(name));
/** The scenario name in the result files: `ai-` and the fault. */
export const aiScenarioName = (name: AiScenarioName): string => `ai-${name}`;

/** The faults whose scenario clicks "Rebuild connection". */
export const AI_REBUILD_FAULTS: readonly AiScenarioName[] = ['blackhole-10s+rebuild'];

// the test titles; expected-failures.json names them, and scenarios.spec.ts checks that each name exists
export const aiTitles = {
  noSilent: (n: string): string => `AI seat, ${n}: no silent divergence`,
  recovers: (n: string): string => `AI seat, ${n}: recovers and plays on`,
  noDouble: (n: string): string => `AI seat, ${n}: no double processing, the AI's moves carry the level ai`,
  rebuild: (n: string): string => `AI seat, ${n}: the click replaces the session at once`,
  forged: (n: string): string => `AI seat, ${n}: desync on both sides, restart from the common position with the AI on the other seat`,
};
/** Every title of the AI spec, for the check that expected-failures.json names only existing tests. */
export function allAiTitles(): string[] {
  const out: string[] = [];
  for (const n of AI_SCENARIO_NAMES) {
    if (n === 'forged-ai-move') out.push(aiTitles.forged(n));
    else {
      out.push(aiTitles.noSilent(n), aiTitles.recovers(n), aiTitles.noDouble(n));
      if (AI_REBUILD_FAULTS.includes(n)) out.push(aiTitles.rebuild(n));
    }
  }
  return out;
}
