# measure-concessions

**TL;DR:** `measure-concessions.zsh` measures the play styles of `web/src/concessions/` on 2p-adj-r4.
It counts the hop steps they deny the opponent, rates each rung in Elo against the classic ladder, and times a move.
The run can be split into shards, stopped and resumed; it writes one JSON result file.
The run of 2026-12-19 set the rung tables in `web/src/adaptive/rungs.ts`; its data are in `models/runs/concession-measurement/`.

## How to run it

Run these from the repository root.
The script needs `web/node_modules`, `web/public/engines/cpp/engine-cpp.js` and `web/public/tables/rows2.bin.gz`; `--out` must be an absolute path.

```zsh
# smoke test (2 games per pairing, one budget)
scripts/web/measure-concessions.zsh --out /abs/quick.json --quick
# full run, eight shards in parallel; each shard holds its own lock
for k in 1 2 3 4 5 6 7 8; do scripts/web/measure-concessions.zsh --out /abs/result.json --shard $k/8 & done
# is a shard still running? (exit 75 while one runs)
scripts/web/measure-concessions.zsh --out /abs/result.json --status
# rebuild the result file from the finished units
scripts/web/measure-concessions.zsh --out /abs/result.json --aggregate
```

With `--quick`, pass `--quick` to `--status` as well, or the status counts the units of a full run.
To add a candidate or a pairing, extend the lists in `measure-concessions.mts` and start the shards again on the same `--out`.
The script plays only the units that have no file yet.

## Flags, files and exit codes

| Flag | Meaning | Default |
|---|---|---|
| `--out FILE` | result file; the units go to `FILE.units/`, one JSON file per unit | required |
| `--games N` | strength games per pairing | 40 (`--quick`: 2) |
| `--denial-games N` | denial games per engine and budget | 24 (`--quick`: 2) |
| `--only denial\|strength\|cost` | run one measurement only | all three |
| `--shard K/N` | take every N-th unit, starting with the K-th | `1/1` |
| `--seed S` | base seed | 7000 |
| `--quick`, `--status`, `--aggregate` | see the commands above | off |

A unit is one finished game, or one node budget of the cost measurement.
The script writes each unit under a temporary name and renames it, so a stopped run leaves no half-written unit.
Resume is always on.

| Exit | Meaning |
|---|---|
| 0 | done, or nothing left |
| 1 | at least one unit ended in an error, or `web/node_modules` is missing (`measure-concessions.zsh`) |
| 2 | wrong call |
| 75 | a shard is running (also from `--status`) |
| 130, 143 | stopped by SIGINT or SIGTERM; the running game is discarded |

Node runs with `--experimental-transform-types`, because `ConcessionEngine` uses TypeScript parameter properties.

## What it measures

All games are two players, adjacent hop, 4 rows (2p-adj-r4).
Each starts with 4 random opening plies from the seeded generator `mulberry32` and ends as a draw after 200 plies.

**Denial.** Each engine plays a "human proxy", a classic engine at 1,000 nodes.
Colours alternate with the game index, and all engines share the opening of a game index.
For each engine move after the opening, the script reads the human seat's best single-move gain from `hopGains` before and after the move.
D = max(0, before − after).
The engines are `classic` (`choose`), `considerate` and `cooperative` (`ConcessionEngine`), and `baseline`, which picks at random among the moves within 20 points of the best in the same `analyse`.
Each runs at 1,000, 5,000 and 20,000 nodes.
The result gives three figures, each with a 95 % interval over the game means:

- the mean D per engine move;
- the share of moves with D ≥ 3;
- the human's best gain at the next turn.

**Strength.** The candidates are:

- `considerate@N` and `cooperative@N` for N = 50, 100, 150, 200, 500, 1,000, 2,236, 5,000 and 20,000 nodes;
- classic 50, 100, 200, 500 and 707 nodes (`n<N>`);
- 50 nodes plus an error budget L for each style: `cerr<L>` (classic), `err<L>` (considerate) and `kerr<L>` (cooperative).
  L = 10, 20, 35, 55 and 86 come from round 1 (considerate only).
  Round 3 added L = 3, 5, 8, 12, 16, 20, 25 and 35 for all styles.
  Rounds 4 to 6 added 30, 38, 40, 45, 50, 55, 60, 70 and 100, where a step between neighbours exceeded 200 Elo.

Each candidate plays the classic rungs that bracket its expected strength (`opponentsOf` and `LOW_OPPONENTS` in the script).
The error rungs lose every game against 1,000 nodes, so these extra pairings tie them to the ladder:

- the classic rungs from 50 to 707 nodes against each other and against 1,000;
- each error rung up to L = 35 against classic 50, 100, 200 and 500 nodes;
- each considerate and each cooperative error rung against the 50-node rung of its style (classic error rungs above L = 35 play no node rung);
- error rungs of one style against their neighbours at distance 1 and 2;
- neighbouring node budgets of one style from 50 to 1,000 nodes against each other.

Both colours play each opening.

The Elo fit is a reduced form of the method in [docs/elo.md](../../docs/elo.md) (`fitNetwork` in the script):

- Per pairing, p = (points + 0.5) / (games + 1) and y = 400 log10(p / (1 − p)).
- The standard error comes from the variance over opening pairs, with the binomial variance as the floor.
- Pairings with p outside 0.03 to 0.97 are dropped.
- One weighted least-squares fit uses weights 1 / (se² + tau²) with tau = 38 Elo.
- The fit holds the classic rungs at 1,000, 5,000, 20,000 and 100,000 nodes at their ratings in `rungs.ts`, which come from docs/elo.md.
- `pm` is the 95 % half-width (z = 1.96). It leaves out the uncertainty of the anchors themselves (docs/elo.md: ±116 at 1,000 nodes, ±86 at 5,000, 0 at 20,000, ±94 at 100,000).
- A candidate with no path of usable pairings to the ladder gets `elo: null`.

**Cost.** The mean milliseconds per `choose` for classic and both styles, at 50, 1,000, 5,000 and 20,000 nodes.
The positions are 24 fixed snapshots at plies 10, 20, 30 and 40 of seeded classic games.
The result records the load average; run `--only cost` alone on a quiet machine.

## Result of 2026-12-19

Settings: 2p-adj-r4, seed 7000, 40 games per pairing (20 openings, colours swapped), 24 denial games per engine and budget.
The run had six rounds on the same `--out` with 8 shards each.
It finished 14,932 units: 366 pairings with 14,640 strength games, 288 denial games and 4 cost units.
Elo is on the scale of `web/src/adaptive/rungs.ts`, rounded to 5; `±` is the 95 % half-width of the fit without the anchors' uncertainty.
The fit dropped pairings with p outside 0.03 to 0.97, but the games were played.
The weakest rungs lost 40 of 40 against the stronger classic rungs.

Node-budget rungs (Elo, ±):

| Nodes | Classic | Considerate | Cooperative |
|---|---|---|---|
| 50 | 75 (64) | 225 (73) | 90 (71) |
| 100 | 95 (63) | 250 (79) | 115 (78) |
| 150 | - | 350 (86) | 200 (83) |
| 200 | 215 (61) | 440 (77) | 270 (73) |
| 500 | 415 (60) | 590 (75) | 450 (75) |
| 707 | 540 (88) | - | - |
| 1,000 | 604 (anchor) | 650 (85) | 540 (89) |
| 2,236 | 705 (docs/elo.md) | 820 (97) | 735 (97) |
| 5,000 | 838 (anchor) | 1000 (95) | 820 (88) |
| 20,000 | 1000 (anchor) | 1135 (87) | 1000 (84) |

The classic 2,236-node rung shows the rating of docs/elo.md, which `rungs.ts` uses.
This run rated it at 670 (122), tied to the ladder only through the two style rungs at 2,236 nodes.
The difference of 35 Elo lies well inside that half-width.

At the same node budget the considerate style plays stronger than classic, and the cooperative style about as strong.
The chooser searches every candidate move with the full budget, which explains the gain of the considerate style (inference).
Before this run, `rungs.ts` rated classic 50, 100, 200 and 500 nodes at 213, 252, 274 and 444 Elo.

Error-budget rungs `{nodes 50, L}` (Elo, ±). A "chain" rung has no usable pairing against a node rung, classic or of its own style; only neighbouring L rate it:

| L | Classic | Considerate | Cooperative |
|---|---|---|---|
| 3 | 280 (84) | 205 (79) | 95 (79) |
| 5 | 225 (80) | 205 (77) | 95 (77) |
| 8 | 180 (80) | 170 (76) | 100 (75) |
| 12 | 35 (80) | 85 (77) | 80 (76) |
| 16 | -55 (84) | -25 (80) | 55 (76) |
| 20 | -115 (87) | -185 (85) | 45 (76) |
| 25 | -235 (96) | -295 (101) | -70 (79) |
| 30 | -350 (103) | -445 (108) | -120 (82) |
| 35 | -495 (116) | -570 (125) | -215 (83) |
| 38 | -530 (130, chain) | -690 (138, chain) | -260 (102) |
| 40 | -610 (130, chain) | -755 (139, chain) | -325 (101) |
| 45 | -760 (140, chain) | -885 (145, chain) | -420 (110, chain) |
| 50 | -955 (148, chain) | -1030 (157, chain) | -545 (118) |
| 55 | -995 (160, chain) | -1090 (161, chain) | -610 (134, chain) |
| 60 | -1085 (160, chain) | -1205 (168, chain) | -710 (136, chain) |
| 70 | -1155 (162, chain) | -1335 (175, chain) | -895 (147, chain) |

The fit also rated considerate L = 10 and the rungs with L = 86 and 100, which the table leaves out.
Considerate L = 10 rated 125 (75), and `rungs.ts` uses it as `e10`.
L = 86 and 100 won no game against a node rung, and classic L = 100 played none.
Their usable pairings are against L = 50 to 70 of their own style, so they are chain rungs.
Considerate L = 86 rated -1395 (233) and L = 100 rated -1470 (185).
Classic L = 100 rated -1325 (178), cooperative L = 100 rated -1410 (297).
`rungs.ts` uses none of the L = 86 and L = 100 rungs.
Two of these four have a half-width above 200 Elo.
The kept rungs L = 50 to 70 are chain rungs as well, so the chain does not explain why the other two are left out.
The sources record no other reason.
Against the final fit, the earlier placeholder ladder was wrong by about 40 to 1,360 Elo (considerate L = 10 and L = 86).
It rated L = 10, 20, 35, 55 and 86 at 163, 113, 63, 13 and -37 Elo.
The first fit rated L = 20, 35, 55 and 86 at -121, -482, -957 and -1263.
Part of its pairings were lost in every game.
The five round-1 error rungs were considerate L = 10, 20, 35, 55 and 86.
Each lost all its games against 1,000 and 5,000 nodes: 10 pairings, 400 games, 0 points.
L = 55 and 86 also lost all games against 50 and 200 nodes.
The chain-linked values above replace them.
`rungs.ts` leaves out error rungs closer than 40 Elo to a kept rung as near-duplicates.
These are classic L = 5, 8 and 38; considerate 3 and 5; cooperative 3, 5, 8, 12 and 16.

Denial (mean denied hop steps per engine move against the classic 1,000-node proxy; 95 % interval in brackets):

| Nodes | Classic | Considerate | Cooperative | Baseline |
|---|---|---|---|---|
| 1,000 | 0.40 (0.07) | 0.26 (0.05) | 0.10 (0.03) | 0.37 (0.06) |
| 5,000 | 0.36 (0.06) | 0.28 (0.06) | 0.13 (0.04) | 0.30 (0.06) |
| 20,000 | 0.40 (0.08) | 0.34 (0.05) | 0.14 (0.05) | 0.35 (0.05) |

Cost per move in ms on 24 positions, with a load average of 7.6 to 9.3 on 16 CPUs (a loaded machine):

| Nodes | Classic | Considerate | Cooperative |
|---|---|---|---|
| 50 | 0.08 | 2.4 | 2.3 |
| 1,000 | 0.67 | 40 | 37 |
| 5,000 | 3.0 | 183 | 180 |
| 20,000 | 10.2 | 677 | 677 |

From 1,000 nodes up a style move costs about 60 times a classic move; at 50 nodes about 30 times.

The run left `DELTA_CONSIDERATE` = 20, `DELTA_COOPERATIVE` = 75 and `LAMBDA` = 30 unchanged.

## Limits

- The fit is not the random-effects network meta-analysis of docs/elo.md: the ladder ratings are fixed, and z replaces a t quantile.
  Read `pm` as a guide.
- The denial proxy is a classic engine, not a person, and a casual player's moves differ from it.
- The strength ratings come from games against classic engines only.
- A "chain" rung's interval contains neither the error that accumulates along the chain nor the anchors' uncertainty.
  A half-width above 200 Elo would set `uncertain: true` (`UNCERTAIN_PM` in `rungs.ts`); no rung reached it.
- The styles were not measured at 10,000 nodes; their steps from 5,000 to 20,000 nodes are 135 Elo (considerate) and 180 Elo (cooperative).
- The script plays every engine with a ladder bonus of 0 and never varies `LAMBDA` or `RACE_MOVE_POINTS`.
- Every search or evaluation change invalidates the ratings and the denial figures.
- Only 2p-adj-r4 was measured; 3 players, long hop and 5 rows need their own runs.
