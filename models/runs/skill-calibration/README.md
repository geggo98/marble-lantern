# Skill calibration, 5 rows

**TL;DR:** The 208 files in `rows5-units/` are the finished games behind `web/src/skill/calibration.r5.json`.
They cover 13 node budgets from 50 to 500,000 nodes, 16 self-play games each, on the 5-row board (15 pieces).
Running `--aggregate` on them rebuilds the table.

## What is here

Each file `rows5-units/rows5-r<nodes>-g<game>.json` holds one game, written by `scripts/web/calibrate-skill.mts`.
Its field `moves` lists, for every analysed move, the ply and the raw loss against `analyse` at 20,000 nodes, flattened as `[ply, loss, ply, loss, …]`.

The first run on 2026-12-19 measured 12 budgets (50 to 200,000 nodes, 192 files).
A second run the same day added the 500,000-node budget (16 files, `rows5-r500000-g*.json`) and left the other files untouched.
The `ms` fields of those 16 games add up to 91 minutes.

## Facts of the measurement

| Item | Value |
|---|---|
| Date | 2026-12-19 |
| Seeds | 1000 to 1015, the same 16 for every budget; 4 random opening plies |
| Board | 5 rows, move limit 250 plies |
| Engine | C++ in WebAssembly, built in the worktree on commit `588b248` with uncommitted changes; the units say `588b248-dirty`, the table says `588b248` |
| Analysis | `analyse` at 20,000 nodes (`SKILL_NODES`); per-move loss capped at 200 points |
| Run | 6 shards in parallel, each wrapped in `+errlog --` |

Run the commands from the repository root, inside `devenv shell`, after `devenv tasks run web:engines web:tables`.
The wrapper changes into `web/`, so a relative `--work` or `--out` is relative to `web/`, not to the repository root.
The examples use absolute paths: `/abs/units` stands for the directory of the units, `/abs/calibration.r5.json` for the output file.
Without `--rungs` the script plays its default budgets, 500 to 500,000 nodes (`DEFAULT_RUNGS` in `calibrate-skill.mts`).
The units record the 12 budgets of the first run but not its command line; the first command below plays the same 12 budgets.

```zsh
# measure; finished units are skipped. First run: the 12 budgets from 50 to 200000 nodes
scripts/web/calibrate-skill.zsh --work /abs/units --rows 5 --games 16 --rungs 50,100,200,500,1000,2000,5000,10000,20000,50000,100000,200000 --shard 0/6    # and so on through 5/6
# second run: the 500000-node budget only
scripts/web/calibrate-skill.zsh --work /abs/units --rows 5 --games 16 --rungs 500000 --shard 0/6
# rebuild the table from the finished units
scripts/web/calibrate-skill.zsh --aggregate --work /abs/units --out /abs/calibration.r5.json --rows 5
```

To replace the table of the app, pass `--out` the absolute path of `web/src/skill/calibration.r5.json`.
`--aggregate` only reads the work directory, so to rebuild from this directory, pass the absolute path of `rows5-units/` as `--work`.
Do not point the measuring commands at it: they write new units and lock files into `--work`.
On 2026-12-19 a rebuild from a copy of `rows5-units/` added no file to the copy and equalled the committed `web/src/skill/calibration.r5.json` apart from the `date` field.

## Limits

- The raw ladder is not monotone: at 4 of the 12 steps between neighbouring budgets the mean loss rises with the budget.
  The largest rise, from 100,000 to 200,000 nodes, is +1.58 points, 3.5 standard errors of the difference.
  The moves of one game are not independent, so the true figure is smaller.
  The app uses the smoothed (isotonic) column of `calibration.r5.json`, which is flat from 50,000 nodes up (`resolvedUpTo` 50,000).
- The build had uncommitted changes, so commit `588b248` does not reproduce the engine exactly.

Origin: the owner's decision of 2026-12-19 to include 5 rows in the adaptive mode.
Rationale: a loss in points means a different strength with 15 pieces than with 10, so the 4-row table does not fit the 5-row board.
