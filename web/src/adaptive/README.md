# Adaptive learning (layer 3)

**TL;DR:** This layer learns from finished games how strong the engine should play against one person.
After each counted game an Elo staircase moves a rating so that the human wins about one game in two.
With three players the target is one game in three.
Each browser profile keeps one rating per game type.
The layer hands layer 2 (`web/src/concessions/`) a `ConcessionProfile` and nothing else. It uses no React; its stores use `localStorage` with a memory fallback.
The app side (strength sheet, readout, URL fields) is described in [web UI](../../../docs/web-ui.md).

## Reading order

| Step | File | What it holds |
|---|---|---|
| 1 | `game-type.ts` | the key of a rating scale (`2p-adj-r4`, `3p-long-r5`, …), the target win rate, `isCalibrated` |
| 2 | `counting.ts` | which finished games count and the human's score |
| 3 | `rungs.ts` | the engine settings ("rungs") per game type and play style, their ratings, the slider position |
| 4 | `controller.ts` | the staircase `r += K (S - target)` and its storage |
| 5 | `profile-for-rating.ts` | rating to `ConcessionProfile`: rung, effective style, ladder bonus |
| 6 | `record.ts` | the game record and its storage |

Each file starts with a comment that gives the rule, a worked example, and its origin, rationale and limits.

## Counting rules

The first matching row decides (`classifyResult` in `counting.ts`):

| Situation | Counts | Score of the human, 2 players |
|---|---|---|
| demo (no human), hot seat, guest mode | no | - |
| game loaded from a link that carried moves | no | - |
| sides swapped after move 1 | no | - |
| strength or engine changed during the game | no | - |
| win or loss | yes | 1 or 0 |
| draw, move limit, side without a move | yes | 0.5 |
| abandoned before ply 30 | no | - |
| abandoned from ply 30 on, last engine score +200 or more | yes, flagged `adjudicated` | 0 |
| abandoned from ply 30 on, last engine score -200 or less | yes, flagged `adjudicated` | 1 |
| abandoned from ply 30 on, score between, or no score | no | - |

Undo and move guides do not stop a game from counting; the record flags them.
Three players means one human against two engines, with the target 1/3:

- First-winner rules score a win 1 and a loss 0; a draw, move limit or side without a move scores 1/3.
- Full ranking (`-full`) scores rank 1, 2 and 3 as 2/3, 1/3 and 0, so the mean at equal strength is the target.

Abandoned three-player games never count.
The controller keeps the last 50 game ids (`SEEN_MAX`) and ignores a second result for the same id.

Origin: the owner's decision of 2026-12-19 to adopt the counting rules that the analysis of the plan proposed ("Zählregeln wie von Fable empfohlen").
Rationale: a draw tells nothing about strength, so it scores the target.
Without adjudication a player could avoid every loss by leaving the game.
Undo and guides count, because excluding them would leave few games to count.
Limits: ply 30 and the threshold of 200 points are the plan's values and were not measured.
A score of 200 points is about 7 steps of progress (about 30 points per step, `counting.ts`).

## Stored data

| Key | File | Content |
|---|---|---|
| `ml.adaptive.v1` | `controller.ts` | one rating state per `<profile>\|<game type>`: rating, counted games, table version, recent game ids, clamp |
| `ml.games.v1` | `record.ts` | the newest 200 game records; the move list only for the newest 50 |
| `ml.strength.v1` | `web/src/strength/settings.ts` | the person's choices: mode (adaptive or manual), play style, guest switch |

All three fall back to memory when `localStorage` is missing or blocked.
A game link (`l=r<rung id>`, `y=c` or `y=k` for the style) names the rung that was played; it never carries the adaptive flag or the rating.

## Which tables are measured

`isCalibrated` is true for `2p-adj-r4` and `2p-adj-r5` only.
Every other game type plays the table of its nearest measured scale, and the strength sheet shows the notice `strength_uncalibrated`.
Calibrated does not mean that every rung was played: `rungs.ts` flags assumed or moved rungs `provisional`.
While the next game plays such a rung on a calibrated type, the strength sheet shows the notice `strength_rough` ("only roughly known").

| Scale | Classic rungs | Style tables | Error-budget rungs |
|---|---|---|---|
| `2p-adj-r4` | from 1,000 nodes up: `docs/elo.md`; below: measured 2026-12-19; 500,000 nodes: 100,000 nodes + 196 Elo, `provisional` | measured 2026-12-19 | measured 2026-12-19, per style |
| `2p-adj-r5` | refit of `docs/elo.md`, section "Extension 2026-12-19", plus two rungs interpolated in log(nodes) (n316 = 180, n707 = 475, `provisional`) | none: every style plays the classic table | moved from r4 by +31 Elo, `provisional` |
| `3p-adj-r4` | from 1,000 nodes up: `docs/elo.md`; below: the r4 rungs moved by +138 Elo, `provisional`; 500,000 nodes: 100,000 nodes + 196 Elo, `provisional` | none: every style plays the classic table | moved from r4 by +138 Elo, `provisional` |

Measured facts behind the table (from `rungs.ts`, header points 1 to 6, `scripts/web/measure-concessions.md` and `docs/elo.md`):

- On 2p-adj-r4 each style has its own table, because a style plays at a different strength than classic at the same node budget.
  Considerate plays stronger, cooperative about as strong.
  Considerate at 5,000 nodes rated 1000, the same as classic at 20,000; cooperative at 5,000 nodes rated 820, classic 838.
  Above the highest rung of a style (1135 considerate, 1000 cooperative) `nearestRung` takes the classic table.
- Classic rungs below 1,000 nodes on 2p-adj-r4: 50 → 75, 100 → 95, 200 → 215, 500 → 415, 707 → 540 Elo.
  The earlier table, built from mean losses, said 213, 252, 274 and 444 at 50, 100, 200 and 500 nodes.
- Classic rungs of 2p-adj-r5 (table version 3), as nodes → Elo rounded to 5, with the 95 % half-width in brackets:

  | Nodes | 50 | 100 | 200 | 500 | 1,000 | 2,236 | 5,000 | 10,000 | 20,000 | 44,721 | 100,000 | 223,607 | 500,000 |
  |---|---|---|---|---|---|---|---|---|---|---|---|---|---|
  | Elo | -210 (175) | -175 (174) | 45 (161) | 320 (146) | 635 (129) | 785 (164) | 920 (161) | 990 (120) | 1000 (anchor) | 1135 (99) | 1235 (116) | 1335 (135) | 1425 (142) |

  The four lowest rungs hang on few match pairings.
  Leaving out the pairings with a score below 0.05 moves 50, 100 and 200 nodes by +93, +86 and +58 Elo ([elo study](../../../docs/elo.md), "Sensitivity").
  50 and 100 nodes play almost equally strongly: 50 nodes scored 0.474 against 100 nodes over 400 games.
  No half-width reaches 200, so no rung is flagged `uncertain`; read the four lowest as rough anyway.
- The 50-node rung of r5 is 285 Elo below the r4 one (-210 against 75).
  So the error-budget rungs moved over to r5 are probably rated too high (inference).
  Measuring them and the style tables on r5 is an open item.
- Error-budget rungs (`e<L>`: 50 nodes plus a mean loss L per move) span L = 3 to 70.
  Against the final fit, the earlier guessed ladder for L = 10 to 86 was wrong by about 40 to 1,360 Elo.
  The smallest error is at considerate L = 10, the largest at considerate L = 86.
- On 2p-adj-r4 the largest half-width is 175 Elo (considerate L = 70), so `uncertain` (above 200, `UNCERTAIN_PM`) is false there too.
  A "chain" rung has no usable pairing against a node rung, classic or of its own style, so its rating hangs on its neighbours.
  Its true interval is wider than shown.
- Adjacent rungs of one table lie at most 200 Elo apart (checked in `rungs.test.ts`).
- Rung ids name only the node and error budget, so a link with `l=rn5000&y=k` means cooperative at 5,000 nodes.
  An id that exists in only some style tables of a game type is valid in links (`hasRungId`).
  On 2p-adj-r4 these ids are:

  | Ids | Tables |
  |---|---|
  | n707, n10000, n44721, n100000, n500000, e3 | classic only |
  | e8, e10 | considerate only |
  | e12, e16 | classic and considerate |
  | n150, e38 | considerate and cooperative |

Not measured:

- 500,000 nodes on 4 rows, with two or three players: the 100,000-node rating plus 196 (`ASSUMED_LEVEL5_GAIN`).
  The rung is flagged `provisional`.
  On 2p-adj-r4 the top rung therefore shows `strength_rough`; on 3p-adj-r4 the sheet shows `strength_uncalibrated` instead, because `strength_rough` appears only on calibrated types (`rough` in `web/src/strength/manager.ts`).
- 10,000 nodes in the two style tables; the steps from 5,000 to 20,000 nodes are 135 Elo (considerate) and 180 Elo (cooperative).
- The ladder bonus: `MU_MAX` = 15 points per step at or below the weakest preset, falling linearly to 0 within 100 Elo (`MU_FADE_ELO`).

## Run the tests

```zsh
cd web && npx vitest run src/adaptive
```

The convergence tests play the real controller against a seeded synthetic player and need no engine.
