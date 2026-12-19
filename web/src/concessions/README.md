# Concessions to weak players (layer 2)

**TL;DR:** This directory holds the pure functions that let the engine play kinder or weaker than its search allows.
It is the middle of three layers: below it the unchanged Java and C++ search (layer 1), above it the learning in `web/src/adaptive/` (layer 3).
The five tuning constants of the concessions (four in this directory, `MU_MAX` in layer 3) stay at their first values after the measurement of 2026-12-19.
That measurement ran the two tolerances only at their current values, kept `LAMBDA` and `RACE_MOVE_POINTS` in force without varying them, and did not measure `MU_MAX`.

## Reading order

| Step | File | What it holds |
|---|---|---|
| 1 | `profile.ts` | `ConcessionProfile`, the only input from layer 3: style, node budget, error budget, ladder bonus |
| 2 | `hop-metrics.ts` | denied steps D and gifted steps G of each candidate move, from the hop-gain report |
| 3 | `considerate.ts` | the tolerance delta and the penalty `LAMBDA` per style |
| 4 | `ladders.ts` | the bonus term mu times G |
| 5 | `error-budget.ts` | the random loss budget, the seeded generator, the conversion of race scores |
| 6 | `chooser.ts` | `chooseMove`, which combines steps 2 to 5 into one move choice |
| 7 | `concession-engine.ts` | `ConcessionEngine`, an `Engine` wrapper whose `choose` calls `chooseMove` |

Each file starts with a comment that gives the formula, a worked example, and the origin and limits of its numbers.

## Constants and what the measurement said

The measurement is `scripts/web/measure-concessions.md`, run on 2026-12-19 on 2p-adj-r4 (two players, adjacent hop, 4 rows), seed 7000.
Its result file is `models/runs/concession-measurement/result-2p-adj-r4.json`.
"Denial" is the mean number of hop steps an engine move takes from the opponent.
The opponent was a classic engine at 1,000 nodes, not a person.
"Baseline" picks at random among the moves within 20 points of the best, so it blocks only by chance.

| Constant | Value | File | Measured result |
|---|---|---|---|
| `DELTA_CONSIDERATE` | 20 points | `considerate.ts` | Considerate denied 0.26, 0.28 and 0.34 steps per move at 1,000, 5,000 and 20,000 nodes; classic denied 0.40, 0.36 and 0.40, the baseline 0.37, 0.30 and 0.35. At 1,000 nodes the point value of considerate is below the baseline, but the 95 % intervals touch at 0.31; at the two higher budgets its 95 % interval overlaps the baseline's. |
| `DELTA_COOPERATIVE` | 75 points | `considerate.ts` | Cooperative denied 0.10, 0.13 and 0.14 steps per move, 25 to 36 % of classic. At the same node budget it was about as strong as classic (540, 820 and 1000 Elo against 604, 838 and 1000). |
| `LAMBDA` | 30 points per step | `considerate.ts` | Not varied. The denial figures above show its effect together with delta, at this one value. |
| `RACE_MOVE_POINTS` | 60 points per race move | `error-budget.ts` | Not varied. Every error-budget rung was rated with this value in force, so the ratings include its effect. |
| `MU_MAX` | 15 points per step | `web/src/adaptive/profile-for-rating.ts` | Not measured: the script plays every engine with a ladder bonus of 0 (`profileOf` in `measure-concessions.mts`). |

At the same node budget, the considerate style played stronger than classic.
It rated 650 against 604 Elo at 1,000 nodes, and 1000 against 838 at 5,000.
The chooser scores every candidate move with the full budget (`analyse`), which explains the gain (inference).
That search costs time: at 20,000 nodes a considerate move took 677 ms against 10.2 ms for a classic move.
The timing used 24 positions on a loaded machine (load average 7.6 to 9.3 on 16 CPUs).

## Rules of this layer

- Code in this directory does not read ratings, game results, storage or React state; it receives everything through `ConcessionProfile`.
- Randomness comes only from the generator passed in (`mulberry32` in `error-budget.ts`), never from `Math.random`, so the same seed gives the same game.
- The classic style without error budget and ladder bonus calls the real `Engine.choose`, so the search fingerprints stay as they are.

Origin: the owner's wish of 2026-12-19, plan "Adaptiver Modus", section "Code-Trennung".
The owner wants the real algorithm, the concessions for weak players and the learning kept apart for teaching.
Rationale: a reader who studies the search sees no concession, and a test of a concession needs no rating and no engine, only constructed scores.
Limits: guard 2 of `chooser.ts` (no retreat unless the best move retreats) is not implemented, because the chooser's inputs carry no distance sums.
Instead, the larger of two values bounds the loss of a retreat (`chooser.ts`).
One is the tolerance delta of the style, at most 75 points; the other is the error budget drawn for the move.
The drawn budget has no upper limit, so on an error-budget rung a single retreat can cost more than 75 points.
The measured numbers hold for 2p-adj-r4 only; 3 players, long hop and 5 rows were not measured with the styles.
