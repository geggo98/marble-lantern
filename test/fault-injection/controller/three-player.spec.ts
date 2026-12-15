/**
 * Stubs of the three-player scenarios. They skip with a visible reason: the online game of today has two seats (docs/plans/2026-12-10-online-game.spec.md);
 * the mesh of three players is step 3 of docs/plans/2026-12-14-online-help-and-three-players.spec.md and ships after the R13/R14 slice. The compose profile
 * `three` already starts the third player (player-c with its netem container and its proxy), so these stubs become real scenarios by filling in the body.
 * The summary of every run lists each stub with this reason (reporters/summary.ts), so a skip never goes unseen.
 */
import { test } from '@playwright/test';
import { ALL_FAULTS } from './lib/faults.ts';

const REASON =
  'three-player online games do not exist yet (step 3 of docs/plans/2026-12-14-online-help-and-three-players.spec.md); the stub keeps the scenario name and the third container ready';

test.describe('three players (stubs)', () => {
  for (const f of ALL_FAULTS.filter((x) => x.layer !== 'page')) {
    test(`${f.name}, three players`, async () => {
      test.skip(true, REASON);
    });
  }
  test('mesh: one of three players drops and the game pauses until that seat is on turn', async () => {
    test.skip(true, REASON);
  });
});
