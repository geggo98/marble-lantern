/**
 * Stubs of the scenarios with three people. They skip with a visible reason: a game of three browsers is step 3 of docs/plans/2026-12-14-online-help-and-three-players.spec.md (a mesh
 * of three sessions) and ships after step 2. Step 2 exists: a game of two people and the AI seat runs for real in `ai-seat.spec.ts`, with the faults lossy-5, blackhole-10s+rebuild,
 * duplicate-20 and the forged AI move; those faults have no stub here any more. The compose profile `three` already starts the third player (player-c with its netem container
 * and its proxy), so each stub becomes a real scenario by filling in the body.
 * The summary of every run lists each stub with this reason (reporters/summary.ts), so a skip never goes unseen.
 */
import { test } from '@playwright/test';
import { ALL_FAULTS } from './lib/faults.ts';
import { AI_SCENARIO_NAMES } from './lib/ai-seat.ts';

const REASON =
  'a game of three people (three browsers, a mesh of three sessions) does not exist yet (step 3 of docs/plans/2026-12-14-online-help-and-three-players.spec.md); ' +
  'the stub keeps the scenario name and the third container ready. The game of two people and the AI seat is tested in ai-seat.spec.ts';

test.describe('three people (stubs)', () => {
  for (const f of ALL_FAULTS.filter((x) => x.layer !== 'page' && !(AI_SCENARIO_NAMES as readonly string[]).includes(x.name))) {
    test(`${f.name}, three people`, async () => {
      test.skip(true, REASON);
    });
  }
  test('mesh: one of three people drops and the game pauses until that seat is on turn', async () => {
    test.skip(true, REASON);
  });
});
