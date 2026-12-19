# Elo study: ratings of the engines

**TL;DR:** The project's engines have Elo ratings, one scale per game type. App level 3, the classical engine at 20,000 nodes per move, is 1000 on every scale. On 5 rows the published fit of 2026-11-27 rates the shipped expert at 200 simulations 1839 ± 125. The refit of 2026-12-19, on which the adaptive mode plays, rates it 1807 ± 112. The intervals are three times wider than a plain Bradley-Terry fit gives, because the matches disagree with one strength per engine by about 70 Elo. Two- and three-player ratings cannot be merged: the same engine differs by 330 to 540 Elo between them. On 2026-12-19 the 5-row classical ladder was extended down to 50 nodes ([the extension](#extension-2026-12-19-5-row-rungs-below-1000-nodes)). On the same day the play styles of the adaptive mode were rated on 4 rows: a considerate rung plays 46 to 224 Elo stronger than the classical engine at the same node budget ([play styles](#play-styles-on-4-rows)). Human ratings are measured only in the browser ([Humans](#humans)).

The published numbers are in [`models/ratings/ratings.json`](../models/ratings/ratings.json). The records of the matches and the commands to recompute every number are in [`models/runs/elo-study/`](../models/runs/elo-study/README.md).

## Contents

1. [Terms](#terms)
2. [What was run](#what-was-run)
3. [Method](#method)
4. [Results per scale](#results-per-scale)
5. [LARGE against SMALL](#large-against-small)
6. [Two against three players: no mixed Elo](#two-against-three-players-no-mixed-elo)
7. [Play styles on 4 rows](#play-styles-on-4-rows)
8. [Humans](#humans)
9. [Where the data contradict the plan](#where-the-data-contradict-the-plan)
10. [Limits](#limits)
11. [Tier 2: not recommended](#tier-2-not-recommended)
12. [Files and how to rerun](#files-and-how-to-rerun)

## Terms

Generation, Gen0, loop, SMALL, LARGE, shared network, expert, ladder, rung, opening pair, simulations and `ab:N` are defined in [models, terms](models.md#terms).

- **Elo** in this document is a position on one of the project's own rating scales. It has no relation to chess or to any federation rating.
- **Game type, scale:** a combination of player count, jump rule and board rows, rated on its own. `2p-adj-r5` = two players, neighbour jump, 5 rows. `2p-adj-r4` = the same on 4 rows. `3p-adj-r4` = three players, neighbour jump, 4 rows.
- **Classical engine:** the alpha-beta player of the browser for that game type (in `search/src/main/java/sternhalma/search/Strategies.java`: `BROWSER_SPEC` for 4 rows, `BROWSER_ROWS5_SPEC` for 5 rows, `BROWSER_3P_SPEC` for three players, the three-player alpha-beta `ab3`, which is paranoid: it assumes that both opponents play against it), in this study with the transposition-table option `tt=16`.
- **App levels 1 to 5:** the classical engine at 1,000, 5,000, 20,000, 100,000 and 500,000 nodes per move, the levels of the web UI.
- **Anchor:** app level 3 (20,000 nodes) of each scale, set to 1000.
- **Config:** what gets a rating: engine, network and budget. Example: `net:r5-small-gen9@s200` is the SMALL 5-row network of generation 9 at 200 simulations; `ab:browser-r5@n20000` is the classical 5-row engine at 20,000 nodes.
- **S0, S9, L0, L10:** the SMALL 5-row network of generation 0 and of generation 9 (the shipped 5-row expert), and the LARGE 5-row network of generation 0 and of generation 10 ([training, five-row expert net](training.md#five-row-expert-net) and [five-row LARGE net](training.md#five-row-large-net)).
- **Equal simulations, equal time:** "equal simulations" compares networks at 200 simulations each. "Equal time" compares SMALL at 1,000 simulations with LARGE at 200, which cost about the same CPU time per move in the Java player (546 and 597 CPU milliseconds per move in this study).
- **Edge:** one match between two configs. On 5 rows an edge of this study has 200 opening pairs (400 games); on 4 rows 150 pairs; with three players 150 openings, each played with the candidate in all three seats.
- **One against two:** the three-player match form of this study: one candidate against two copies of one opponent.
- **Tier 0, Tier 1, Tier 2:** Tier 0 = 19 matches on 5 rows played before the study (E1, E2, E3, H2H, equal-time and the ladder check of the two 5-row runs, described in the training sections linked above). Tier 1 = the match run of this study. Tier 2 = a larger follow-up run that was planned and not run.
- **Head-to-head difference:** the Elo difference from one match alone, 400·log10(p/(1−p)) for the score p.
- **Pooled difference:** the difference of two ratings from the fit over all matches of a scale.
- **±** is always the half-width of a 95 % interval.

## What was run

Tier 1 played 82 new edges on 2026-11-26 and 2026-11-27, with the Java match tools on one machine (`MctsMatch` for two players, `ThreeSeatMatch` for three; [training, evaluating variants](training.md#evaluating-variants)). The networks ran with `batch=1` and F32 weights; the browser's batching and F16 weights were not measured.

| Scale | Edges | Games | Configs rated |
|---|---|---|---|
| 2p-adj-r5 | 34 new + 19 of Tier 0 = 53 | 22,200 | 25: S0 to S9 at 200 simulations (generations 0, 1, 2, 4, 6, 9), S9 at 50, 100 and 1,000, S0 at 1,000, L0 and L10 at 200, nine classical budgets from 1,000 to 500,000 nodes, four rungs of the earlier ladder |
| 2p-adj-r4 | 16 | 4,800 | 10: the shared network at 50, 200 and 800 simulations, seven classical budgets from 1,000 to 100,000 nodes |
| 3p-adj-r4 | 32 one-against-two matches | 14,400 | 10: the same as 2p-adj-r4, with the three-player classical engine |

The 5-row scale exists for the energy figure of the Info part (Fig. 4.4, "what the training cost"), whose rated rows are all 5-row two-player networks. The two 4-row scales are a pilot for the question whether two- and three-player ratings can share one scale.

**Duration and energy.** The run took 11 h 18 min of wall time (plan: about 12 h, cap 16 h). The wall energy of the whole machine was 0.44 kWh (0.4397 kWh over the three match phases, 0.3329 kWh above the idle baseline of 9.59 W; plan: about 0.5 kWh). Per scale: 2p-adj-r4 0.030 kWh in 41 min, 2p-adj-r5 0.290 kWh in 7 h 28 min, 3p-adj-r4 0.120 kWh in 2 h 59 min ([energy report](../models/runs/elo-study/energy-elo-tier1.report.md)).

## Method

### The rating model

Each config has one rating per scale. For two players the model is Bradley-Terry: the expected score of x against y is 1 / (1 + 10^((R(y) − R(x)) / 400)), the usual Elo curve. For three players it is the Luce first-choice model: the probability that x wins at a table is proportional to 10^(R(x)/400); with one candidate against two copies of an opponent, R(candidate) − R(opponent) = 400·log10(2p/(1−p)) for the candidate's win share p, so p = 1/3 means equal strength. The anchor fixes the constant of each scale.

**Why level 3 is the anchor.** Origin: the owner asked on 2026-11-26 for ratings of the form "1000 ± 50" and then decided that level 3 = 1000 in every game type. Rationale: level 3 is the app's default level, exists in every game type, plays deterministically at a node budget, and lies in the middle of the classical ladder, so the intervals against it stay short. Limit: "1000" means "level 3 of this game type" and nothing more. The 5-row classical engine was never tuned, so 1000 on 5 rows anchors to a weaker engine than 1000 on 4 rows.

### Why the Bradley-Terry intervals were rejected

The first fit (`scripts/elo/fit.py`) is Bradley-Terry by maximum likelihood with a cluster bootstrap over openings. Its intervals were ±28 to ±60 Elo on 5 rows. They contain sampling error only, and the model does not fit:

- The deviance is 132.1 on 18 degrees of freedom on 5 rows, 27.5 on 7 on 4 rows and 159.8 on 85 for three players. The bootstrap p-values are 0.005, 0.010 and 0.005; 0.005 is the smallest value 200 replicates can show, so the true p is smaller.
- At the edge level, the weighted residual sum Q is 236.8 on 29 degrees of freedom on 5 rows with all data (Q/df = 8.2).
- Left out one at a time and predicted from the rest, only 20 of 49 edges on 5 rows fall inside the 95 % prediction interval of the fixed model.

The pattern behind the misfit: **Elo differences do not add up.** Matches inside a family, such as one network against its next generation or one engine against itself with more budget, show larger differences than the pooled scale can carry. The five generation steps from S0 to S9 sum to 912 Elo; the direct match S9 against S0 gives 822. L10 against L0 is 562 directly and about 868 through the SMALL networks. Strong networks also lose a few percent of their games against much weaker classical engines: S9 scored 0.971 against the classical engine at 25,600 nodes, where its rating predicts 0.985. A logistic curve with one scale does not describe this. The data do not show which mechanism causes it, and this document claims none.

### The published fit: random effects

The published ratings come from a random-effects fit at the edge level, method tag `re-nma-pm-kh` (`scripts/elo/fit_re.py`):

1. Per edge, the observed difference is y = 400·log10(p/(1−p)) with p = (points + 0.5) / (games + 1); one against two: y = 400·log10(2p/(1−p)) with a prior of 1/3 instead of 0.5.
2. The standard error of y comes from the variance of the score over opening pairs or openings (binomial for the 6 edges of Tier 0 that have totals only).
3. Weighted least squares over all edges of a scale gives one rating per config, with weights 1 / (se² + tau²).
4. tau is the standard deviation of the true difference of an edge around the difference of the two ratings: the disagreement between matches. It is estimated by the Paule-Mandel rule (Q equals its degrees of freedom).
5. The half-width is the Student t quantile with the degrees of freedom of the scale times the standard error against the anchor (Knapp-Hartung).

tau is 72 Elo on 5 rows (95 % interval 54 to 102; 69 and 52 to 94 in the refit of 2026-12-19, see [the extension](#extension-2026-12-19-5-row-rungs-below-1000-nodes)), 38 on 2p-adj-r4 (20 to 86) and 48 on 3p-adj-r4 (31 to 78). The median standard error of one edge is about 20 Elo, so the disagreement between matches is about 3.5 times the sampling error of a match.

**Check.** Each edge whose removal leaves every config connected to the anchor was left out and predicted from the rest:

| Scale | Covered by the random-effects interval | Covered by the fixed-model interval |
|---|---|---|
| 2p-adj-r5 | 47 of 49 (96 %) | 20 of 49 (41 %) |
| 2p-adj-r4 | 16 of 16 (100 %) | 10 of 16 (63 %) |
| 3p-adj-r4 | 31 of 32 (97 %) | 22 of 32 (69 %) |

The random-effects intervals have the coverage they claim; the Bradley-Terry intervals do not. A delete-one-edge jackknife gave ±88 to ±150 Elo for the 5-row configs with many edges, the same size as the published half-widths.

**Sensitivity.** Whether the saturated direct matches of Tier 0 (network against classical, scores above 0.9) enter the fit moves the top networks by 100 to 190 Elo, the size of their intervals. The published values include them, because the study design intended every Tier 0 edge to enter. They are the lowest of the variants examined: S9 at 200 simulations is 1839 with all data, 1968 in the Bradley-Terry fit of Tier 1, 1966 without saturated edges.

## Results per scale

All values from [`models/ratings/ratings.json`](../models/ratings/ratings.json), method `re-nma-pm-kh`, anchor level 3 = 1000. The Bradley-Terry value of Tier 1 is shown for comparison where it exists.

### 2p-adj-r5: two players, 5 rows

The rows of the energy figure, with the recommended display (rounded to 10, half-width rounded up):

| Energy row, basis | Config | Elo ± | Display |
|---|---|---|---|
| SMALL generation 0, equal simulations | `net:r5-small-gen0@s200` | 1197 ± 100 | 1200 ± 100 |
| SMALL generation 9, equal simulations | `net:r5-small-gen9@s200` | 1839 ± 125 | 1840 ± 130 |
| LARGE generation 0, both bases | `net:r5-large-gen0@s200` | 1321 ± 116 | 1320 ± 120 |
| LARGE generation 10, both bases | `net:r5-large-gen10@s200` | 1907 ± 132 | 1910 ± 140 |
| SMALL generation 9, equal time | `net:r5-small-gen9@s1000` | 2151 ± 164 | 2150 ± 170 |

All rated configs of the scale:

| Config | Elo ± | Bradley-Terry, Tier 1 |
|---|---|---|
| S9 at 1,000 simulations | 2151 ± 164 | 2297 ± 60 |
| L10 at 200 | 1907 ± 132 | 2092 ± 52 |
| S9 at 200 (shipped 5-row expert) | 1839 ± 125 | 1968 ± 47 |
| SMALL generation 6 at 200 | 1799 ± 138 | 1881 ± 45 |
| SMALL generation 4 at 200 | 1705 ± 137 | 1778 ± 44 |
| S9 at 100 | 1705 ± 159 | 1804 ± 49 |
| SMALL generation 2 at 200 | 1598 ± 114 | 1636 ± 38 |
| S9 at 50 | 1570 ± 164 | 1653 ± 45 |
| S0 at 1,000 | 1560 ± 150 | 1551 ± 41 |
| Classical 500,000 nodes (level 5) | 1455 ± 154 | 1533 ± 46 |
| Classical 223,607 | 1362 ± 146 | 1430 ± 42 |
| SMALL generation 1 at 200 | 1360 ± 107 | 1379 ± 34 |
| L0 at 200 | 1321 ± 116 | 1310 ± 34 |
| Classical 102,400 (`ab:102400` of the earlier ladder) | 1307 ± 173 | Tier 0 only |
| Classical 100,000 (level 4) | 1259 ± 126 | 1277 ± 33 |
| S0 at 200 | 1197 ± 100 | 1204 ± 28 |
| Classical 44,721 | 1153 ± 108 | 1151 ± 26 |
| Classical 25,600 (`ab:25600` of the earlier ladder) | 1117 ± 134 | Tier 0 only |
| Classical 6,400 (`ab:6400` of the earlier ladder) | 1030 ± 130 | Tier 0 only |
| Classical 20,000 (level 3, anchor) | 1000 | 1000 |
| Classical 10,000 | 922 ± 152 | 922 ± 34 |
| Classical 5,000 (level 2) | 826 ± 214 | 826 ± 48 |
| Classical 1,600 (`ab:1600` of the earlier ladder) | 818 ± 134 | Tier 0 only |
| Classical 2,236 | 661 ± 263 | 661 ± 54 |
| Classical 1,000 (level 1) | 484 ± 303 | 484 ± 65 |

The rungs of the earlier ladder (1,600, 6,400, 25,600 and 102,400 nodes) were played only by networks, in Tier 0, without `tt=16`. Their places come from those network matches. The lower classical rungs hang on a chain with one edge per step, so tau accumulates along the chain; that is why level 1 has ±303. S0 at 1,000 simulations and S9 at 1,000 rest on 2 edges each and are the weakest part of the scale.

**Overlapping bars do not decide the order.** All ratings of a scale share the uncertain path to the anchor. Whether A is stronger than B is decided by the head-to-head match where one exists, otherwise by the pooled pairwise interval in `ratings.json` (`scales.2p-adj-r5.pairs`); a pair whose interval contains 0 is unresolved. This rule replaces the plan's rule "use the pooled interval for every pair", because with honest intervals the pooled difference of L10 and S9 at equal simulations (+68 ± 85) would turn a clearly resolved match into "unresolved".

**Shift against the old figures.** The energy figure so far showed head-to-head differences against `ab:25600`: S0 +131 ± 33, S9 +611 ± 112, L0 +242 ± 39, L10 +798 ± 261 ([training, strength per cost](training.md#strength-per-cost)). On the new scale `ab:25600` sits at 1117, so the published values correspond to S0 +80, S9 +722, L0 +204, L10 +790 against it. Relative to S0, the published values give S9 +642 ± 87, L10 +710 ± 97 and L0 +124 ± 76; the old figures gave +480, +667 and +111. Three causes: the anchor changed from 25,600 to 20,000 nodes; one saturated match carries the old S9 figure (at 0.971, eight losses more or fewer in 400 games move the result by about −100 or +190 Elo); and Tier 1 reaches S9 through five generation steps, which sum to more than the direct match.

### Extension 2026-12-19: 5-row rungs below 1,000 nodes

The 5-row classical ladder now reaches down to 50 nodes. In this section, the **old ladder** means the classical rungs of the 2026-11-27 fit, 1,000 nodes and up. Two runs on 2026-12-19 played 11 new edges (4,400 games) and tied rungs at 50, 100, 200 and 500 nodes to the old ladder. A refit over all 64 edges of the scale rates them from 320 ± 146 (500 nodes) down to −211 ± 175 (50 nodes). It moves level 1 from 484 ± 303 to 634 ± 129. The refit is stored in [`models/runs/elo-study/r5-low/r5-ladder.json`](../models/runs/elo-study/r5-low/r5-ladder.json). [`models/ratings/ratings.json`](../models/ratings/ratings.json) still holds the fit of 2026-11-27, and the tables above in this section come from that file. The adaptive mode of the web UI plays on the refit, rounded to 5 Elo (`R5_ELO` in `web/src/adaptive/rungs.ts`). It adds two rungs that were never played: 316 nodes at 180 and 707 nodes at 475. Both are interpolated linearly in log(nodes) and flagged provisional (`R5_DERIVED`, header point 2a of `rungs.ts`).

**Origin:** on 2026-12-19 the owner decided to calibrate the adaptive mode for 5 rows as well, because a fresh browser starts on 5 rows. **Rationale:** the adaptive mode needs rungs below level 1, and the 5-row ladder ended at 1,000 nodes, so a player weaker than level 1 had no place on it. **Limits:** one machine and the match driver of Tier 1 (`scripts/elo/run.py`, which runs `MctsMatch`). All new rungs are the classical engine `BROWSER_ROWS5_SPEC` with `tt=16`, like the other 5-row classical rungs. The 1,600-node rung of the earlier ladder, which two new edges play (1,000 : 1,600 and 500 : 1,600), has no `tt=16`. The ratings are node-limited, so the load of the machine does not move them.

#### What was run

Every new edge (runs 1 and 2) has 200 opening pairs (400 games) after 4 random opening plies and ran with 6 threads at commit `588b248` (fields `commit` and `threads` of the edge files). The Tier 1 edge in the table below comes from the study and ran with 14 threads at commit `2902c48` (`models/runs/elo-study/tier1/edges.jsonl`).

| Run | Seed | Design | Edges | Purpose |
|---|---|---|---|---|
| 1 | 8102 | [`scripts/elo/design-r5-low.tsv`](../scripts/elo/design-r5-low.tsv) | 8 | the four new rungs against each other and against 1,000 nodes |
| 2 | 8112 | [`scripts/elo/design-r5-low-link.tsv`](../scripts/elo/design-r5-low-link.tsv) | 3 | more links into the old ladder, because after run 1 the new rungs hung on one link (1,000 : 2,236) |

Run 2 uses a new seed, so its openings differ from those of run 1. The four new configs are in [`scripts/elo/configs-r5-low.tsv`](../scripts/elo/configs-r5-low.tsv); [`configs-r5-low-link.tsv`](../scripts/elo/configs-r5-low-link.tsv) repeats the existing 1,600-node config of Tier 0 for run 2. The fit reads the merged registry `models/runs/elo-study/r5-low/configs-r5-all.tsv`.

A short pilot preceded each run, and an edge that the pilot showed to be saturated was dropped:

- Run 1: 10 pairs (20 games) on each of 10 planned edges. 500 : 2,236 and 100 : 1,000 won 0 of 20 games and were dropped. The other 8 edges continued to 200 pairs; the pilot pairs are their first pairs.
- Run 2: 30 pairs (60 games) on five candidates. 1,000 : 5,000 (4 wins in 60 games) and 500 : 5,000 (0 in 60) scored below 0.10 and were dropped. 1,000 : 1,600 (0.367), 500 : 1,600 (0.133) and 1,000 : 10,000 (0.133) continued.

In the full run, 500 : 1,600 and 1,000 : 10,000 also fell below 0.10. They stay in the fit, because the study enters every played edge (the 2026-11 rule under [the published fit](#the-published-fit-random-effects)). Their effect is shown under [sensitivity](#sensitivity). The pilot records of the four dropped edges are in `models/runs/elo-study/r5-low/pilot-dropped/`. 400 games per edge were enough, and a game is cheap at these budgets. More games per edge would not narrow the intervals, because the disagreement between matches dominates: tau is 69 Elo, the median edge standard error 21 Elo ([Tier 2](#tier-2-not-recommended)).

The edges, with the Tier 1 edge that was the only link of run 1:

| Edge (first : second, nodes) | Score of the first | Head-to-head Elo | Games | Run |
|---|---|---|---|---|
| 50 : 100 | 0.474 | −18 | 400 | 1 |
| 100 : 200 | 0.254 | −187 | 400 | 1 |
| 200 : 500 | 0.225 | −215 | 400 | 1 |
| 500 : 1,000 | 0.125 | −338 | 400 | 1 |
| 50 : 200 | 0.209 | −231 | 400 | 1 |
| 100 : 500 | 0.046 | −526 | 400 | 1 |
| 200 : 1,000 | 0.033 | −590 | 400 | 1 |
| 50 : 500 | 0.031 | −597 | 400 | 1 |
| 1,000 : 1,600 | 0.384 | −82 | 400 | 2 |
| 1,000 : 10,000 | 0.091 | −399 | 400 | 2 |
| 500 : 1,600 | 0.079 | −427 | 400 | 2 |
| 1,000 : 2,236 (`t1.2p-adj-r5.001`) | 0.265 | −177 | 400 | Tier 1 |

Three observations:

- 50 and 100 nodes play almost equally strongly: 0.474 over 400 games. The data do not show why, and this document claims no mechanism.
- The gain per doubling of the node budget is not constant below 1,000 nodes. From the head-to-head scores: 187 Elo for 100 : 200, and 338 for 500 : 1,000. 200 : 500 is a factor of 2.5 and gives 215 Elo, about 163 per doubling. The Tier 1 edge 1,000 : 2,236 (factor 2.24) gives 177 Elo, about 153 per doubling. The data show no smooth rule. Already a factor of 2 can saturate a match here: 6 of the 11 new edges score below 0.13, and 3 of them below 0.05.
- The edge 1,000 : 1,600 plays the `tt=16` engine against the engine of the earlier ladder, which ran without that table (its registry row says so). Nobody has measured what the table is worth ([limits](#limits)), so this edge adds a link of unknown bias.

#### Links into the old ladder

A bridge is an edge whose removal splits the graph. `scripts/elo/check_designs.py` looks for bridges, but it joins Tier 1 with the whole Tier 2 plan, including edges that were never played. On the extension it finds no bridge only because the plan holds the unplayed edge 1,000 : 5,000 (`t2.2p-adj-r5.040`), which closes the cycle. The checker was therefore also run on the design that was played, in a scratch copy of the repository. In that copy the Tier 2 file holds only the played edges. The four unplayed LARGE configs of the plan are removed, so that the graph is connected. The records are in `models/runs/elo-study/r5-low/check-designs-played.txt`:

- After run 1, the checker reports four bridges: 1,000 : 2,236, 2,236 : 5,000, 5,000 : 10,000 and 10,000 : 20,000.
- After run 2, it reports one bridge: 10,000 : 20,000, an edge of the old Tier 1 chain.
- The checker's graph holds Tier 1 and the 4 Tier 0 edges that `design-tier1.tsv` lists, but not the other 15 Tier 0 edges. The fit uses all 64 edges, and in that graph no edge is a bridge after run 2. The leave-one-edge-out check of the refit finds all 64 edges redundant (57 of 61 after run 1).
- Two other messages are expected: run 2 uses seed 8112 where the checker expects 8102, and the 1,600-node config has no `tt=16`. Two more concern the plan, not the graph. Every played edge has 200 pairs where the plan asks for 400 after Tier 2, and the block `r5-low` is not in the plan.

**The links today.** Four edges join the rungs from 50 to 1,000 nodes to the rungs from 1,600 nodes up. A link counts as informative here when its score lies between 0.10 and 0.90:

| Link | Score | Informative |
|---|---|---|
| 1,000 : 2,236 | 0.265 | yes; the only link of run 1 |
| 1,000 : 1,600 | 0.384 | yes; the 1,600-node rung has no `tt=16` |
| 1,000 : 10,000 | 0.091 | weakly: saturated |
| 500 : 1,600 | 0.079 | weakly: saturated |

All four end at 500 or 1,000 nodes, so the rungs at 50, 100 and 200 nodes reach the rungs above 1,000 nodes only through those two rungs. The 1,600-node rung itself rests on three kinds of edges. One is classical: 6,400 : 1,600, score 0.81 over 200 games, both without `tt=16`. Four are network edges with scores from 0.91 to 0.999. The last two are the new links. In short, the new rungs hang on two informative links, one of them to a rung of the other engine variant, and on two weak ones.

#### The refit

The refit runs `scripts/elo/fit_re.py` (method `re-nma-pm-kh`, dated 2026-12-19) over all 5-row data. That is 64 edges (53 of the 2026-11 fit, 8 of run 1, 3 of run 2), 26,600 games and 36 degrees of freedom. The fixed-model residual sum is Q = 277.4 (Q/df 7.7), tau is 69 Elo (95 % interval 52 to 94), and the median edge standard error is 21 Elo. In the leave-one-edge-out check, 60 of 64 predictions (94 %) fall inside the random-effects interval and 28 of 64 (44 %) inside the fixed-model interval. After run 1 alone, the same figures were Q = 248.5 on 33 degrees of freedom, tau 69 (52 to 96), 53 of 57 (93 %) and 26 of 57 (46 %). The random-effects intervals still have about the coverage they claim: 94 % against 96 % in the fit of 2026-11-27.

```zsh
scripts/elo/fit_re.py --configs models/runs/elo-study/r5-low/configs-r5-all.tsv \
  --pairs models/runs/elo-study/pairs-r5.tsv --bt models/ratings/tier1-bt-ratings.json \
  --date 2026-12-19 --out /tmp/re-r5.json \
  models/runs/elo-study/tier1/edges.jsonl models/runs/elo-study/tier0/edges.jsonl \
  models/runs/elo-study/r5-low/edges.jsonl models/runs/elo-study/r5-low/edges-link.jsonl
```

The command reproduces every rating and half-width of `r5-ladder.json`. Without `edges-link.jsonl` it reproduces the columns `prevElo` and `prevHw95` of that file, the fit after run 1 (both checked on 2026-12-19).

#### The ladder after the refit

Classical engine, anchor 20,000 nodes = 1000, ± the 95 % half-width. "Games" counts the games of all edges the rung plays in. "After run 1" is the fit without run 2, "Before" the fit of 2026-11-27 in `ratings.json`:

| Nodes | Elo ± | Games | Edges | After run 1 | Before |
|---|---|---|---|---|---|
| 500,000 (level 5) | 1426 ± 142 | 1,600 | 4 | 1455 ± 147 | 1455 ± 154 |
| 223,607 | 1334 ± 135 | 1,600 | 4 | 1362 ± 140 | 1362 ± 146 |
| 102,400 | 1275 ± 161 | 800 | 2 | 1308 ± 166 | 1307 ± 173 |
| 100,000 (level 4) | 1233 ± 116 | 1,600 | 4 | 1259 ± 121 | 1259 ± 126 |
| 44,721 | 1134 ± 99 | 1,600 | 4 | 1153 ± 103 | 1153 ± 108 |
| 25,600 | 1086 ± 122 | 1,600 | 4 | 1117 ± 128 | 1117 ± 134 |
| 20,000 (level 3, anchor) | 1000 | 1,600 | 4 | 1000 | 1000 |
| 6,400 | 993 ± 116 | 1,800 | 5 | 1029 ± 125 | 1030 ± 130 |
| 10,000 | 988 ± 120 | 1,200 | 3 | 922 ± 144 | 922 ± 152 |
| 5,000 (level 2) | 920 ± 161 | 800 | 2 | 826 ± 204 | 826 ± 214 |
| 2,236 | 783 ± 164 | 800 | 2 | 661 ± 250 | 661 ± 263 |
| 1,600 | 765 ± 111 | 2,600 | 7 | 817 ± 128 | 818 ± 134 |
| 1,000 (level 1) | 634 ± 129 | 2,000 | 5 | 484 ± 289 | 484 ± 303 |
| 500 | 320 ± 146 | 2,000 | 5 | 158 ± 313 | new |
| 200 | 46 ± 161 | 1,600 | 4 | −112 ± 314 | new |
| 100 | −177 ± 174 | 1,200 | 3 | −337 ± 324 | new |
| 50 | −211 ± 175 | 1,200 | 3 | −371 ± 324 | new |

`r5-ladder.json` holds the same columns for all 29 configs of the scale, the networks included (see [files](#files-and-how-to-rerun)).

#### What moved

After run 1 the refit moved no rung of the old ladder by more than 1 Elo, because the new edges hung below it. The links of run 2 close cycles through the old ladder and move it. Against the fit after run 1:

- 2,236 nodes rise by 122 Elo, 1,000 by 150, 5,000 by 94 and 10,000 by 66; 1,600 falls by 52 and 6,400 by 36.
- The rungs from 25,600 nodes up fall by 19 to 33 Elo (500,000 nodes: 1455 to 1426), because the anchor stays at 20,000 nodes while the rungs below it rose. The 5-row networks fall with them, by 21 to 34 Elo. Examples: S9 at 200 simulations from 1839 to 1807, L10 from 1908 to 1874, S0 at 200 from 1197 to 1170. L0 falls from 1321 to 1289, S9 at 1,000 from 2151 to 2119.
- Every move lies inside the intervals. Still, the numbers after run 1 and the 2026-11-27 numbers in the tables above no longer match the current fit.
- The half-widths shrink: 1,000 nodes from ±289 to ±129, 500 from ±313 to ±146, 50 from ±324 to ±175. Part of this comes from the new cycles, which make the chain stiffer. It does not prove that the positions are known that well. The narrower intervals rest on the model that the disagreement of an edge is random with one tau. They also rest on the link 1,000 : 1,600, whose engine variant differs.

#### Sensitivity

Refits with edges removed, otherwise the command above; Elo ± of the six lowest classical rungs:

| Edges removed | 2,236 | 1,000 | 500 | 200 | 100 | 50 |
|---|---|---|---|---|---|---|
| none (refit) | 783 ± 164 | 634 ± 129 | 320 ± 146 | 46 ± 161 | −177 ± 174 | −211 ± 175 |
| the three with a score below 0.05 (100 : 500, 200 : 1,000, 50 : 500; ids `.106`, `.107`, `.108`) | 784 ± 169 | 635 ± 133 | 318 ± 156 | 104 ± 216 | −91 ± 248 | −118 ± 248 |
| the five with a score below 0.10 (those three, 1,000 : 10,000, 500 : 1,600; ids `.106`, `.107`, `.108`, `.112`, `.115`) | 791 ± 182 | 658 ± 168 | 322 ± 229 | 108 ± 275 | −88 ± 302 | −114 ± 302 |
| 1,000 : 1,600 (id `.114`) | 752 ± 176 | 598 ± 149 | 303 ± 150 | 24 ± 168 | −197 ± 179 | −231 ± 180 |
| 1,000 : 2,236, the only link of run 1 (`t1.2p-adj-r5.001`) | 718 ± 239 | 647 ± 134 | 330 ± 150 | 57 ± 165 | −166 ± 178 | −201 ± 179 |

How to read it:

- The saturated edges matter only for 50, 100 and 200 nodes. Without them, those rungs rise by up to 97 Elo, and their intervals widen to between ±216 and ±302. The rungs from 500 nodes up move by at most 24 Elo.
- Without the edge 1,000 : 2,236, the rungs from 50 to 1,000 nodes move by at most 13 Elo, so they no longer depend on that one match. Without the link 1,000 : 1,600 they move by 17 to 36 Elo.
- All differences lie inside the intervals. A refit with edges removed is not a better estimate; the table shows how much each choice matters.

An id `.1xx` stands for `t2.2p-adj-r5.1xx` in `models/runs/elo-study/r5-low/edges.jsonl` or `edges-link.jsonl`. To reproduce a row, copy the four edge files and delete the lines whose `id` the row names. In the copies, make the field `file` of every line an absolute path, because `fit_re.py` resolves it against the directory of the edge file. Then run the command above on the copies. Every cell was reproduced this way on 2026-12-19.

#### What the new rungs are worth

The four new rungs sit 680 to 1,211 Elo below the anchor, with ±146 to ±175. Their intervals are wide because they hang below the whole old chain and add their own disagreement. The head-to-head matches fix their order, except that 50 and 100 nodes cannot be told apart (0.474). Their distance to level 3 is uncertain by ±146 to ±175 at the 95 % level, and the second run moved the old ladder itself by up to 150 Elo. Use the four rungs as a ladder, not as absolute strengths. The ratings of 50 and 100 nodes rest on 3 edges each, one of them with a score below 0.05.

### 2p-adj-r4: two players, 4 rows

| Config | Elo ± |
|---|---|
| Classical 100,000 (level 4) | 1227 ± 94 |
| Shared network at 800 simulations | 1188 ± 75 |
| Classical 44,721 | 1098 ± 74 |
| Classical 20,000 (level 3, anchor) | 1000 |
| Shared network at 200 | 901 ± 65 |
| Classical 10,000 | 863 ± 80 |
| Classical 5,000 (level 2) | 838 ± 86 |
| Classical 2,236 | 705 ± 116 |
| Classical 1,000 (level 1) | 604 ± 116 |
| Shared network at 50 | 569 ± 89 |

Level 5 (500,000 nodes) was not rated on 4 rows. The 4-row expert and the other 4-row networks were not played (they were part of the Tier 2 design).

### 3p-adj-r4: three players, 4 rows

| Config | Elo ± |
|---|---|
| Shared network at 800 simulations | 1521 ± 60 |
| Shared network at 200 | 1332 ± 50 |
| Classical 100,000 (level 4) | 1238 ± 71 |
| Classical 44,721 | 1202 ± 56 |
| Shared network at 50 | 1108 ± 66 |
| Classical 20,000 (level 3, anchor) | 1000 |
| Classical 10,000 | 835 ± 60 |
| Classical 5,000 (level 2) | 784 ± 69 |
| Classical 2,236 | 750 ± 88 |
| Classical 1,000 (level 1) | 742 ± 89 |

This scale is a Luce rating from one-against-two tables: it states the odds that a player wins a table against two copies of another player, with every opening played in all three seats. It is not a strength against a mixed field. Publish its numbers only with three qualifiers: from one-against-two tables; kingmaking (a losing player deciding which opponent wins) cannot be removed; the roles are asymmetric. The last one means: the difference between two players is lower when the weaker one sits alone against two copies of the stronger one than in the reverse table, in 13 of 16 pairs (81 %), combined z = −4.5. Tables with three different players were not played, so this is untested in mixed games. The first seat carries a 20 to 26 % higher Luce weight than the later seats; the design balances this because every opening is played in all seats. The classical three-player engine gains almost nothing from 1,000 to 5,000 nodes.

## LARGE against SMALL

Head-to-head matches from the 5-row runs ([training, strength per cost](training.md#strength-per-cost)); the same games are edges of the fit:

- **Equal simulations** (200 each): L10 scores 0.680 over 800 games against S9: **+131 ± 24 Elo**.
- **Equal CPU time** (S9 at 1,000 simulations, L10 at 200): L10 scores 0.270 over 400 games: **−173 ± 36 Elo**.

Publish these head-to-head numbers, labelled as such, and not the difference of two ratings. The pooled differences (+68 ± 85 and −244 ± 117) agree in sign and contain the head-to-head values, but the pooled scale cannot resolve the equal-simulation gap. Other paths in the data put the equal-time gap between 173 and about 260 Elo: S9 at 1,000 beats S9 at 200 by 390 ± 55 directly, but by 303 through L10. Tier 1 played no new match with L10; it has its 3 network edges and 4 saturated classical edges of Tier 0 only.

Independent Tier 1 evidence for generation 0: L0 against S0 at 200 simulations scored 0.620 over 400 games, +85 ± 33. LARGE is stronger at equal simulations in both generations.

Equal time holds for the Java player on the training machine's CPU: 546.1 CPU milliseconds per move for S9 at 1,000 simulations against 596.8 for L10 at 200. It does not hold for the browser or a GPU.

## Two against three players: no mixed Elo

**Verdict: separate scales, no mixed Elo, no conversion map.** Origin: the study design fixed a test before the run, and the owner decided to publish separate scales with a labelled bridge table and no mixed Elo number. The test rejected one common scale clearly.

A bridge player is a config rated in both 2p-adj-r4 and 3p-adj-r4: the classical engine at four budgets and the shared network at three simulation counts. Level 3 = 1000 in both columns; beyond that, the numbers of the two columns cannot be compared.

| Bridge player | 2p-adj-r4 | 3p-adj-r4 | 2p minus 3p |
|---|---|---|---|
| Classical 1,000 nodes (level 1) | 604 ± 116 | 742 ± 89 | −138 |
| Classical 5,000 (level 2) | 838 ± 86 | 784 ± 69 | +54 |
| Classical 20,000 (level 3) | 1000 | 1000 | 0 by definition |
| Classical 100,000 (level 4) | 1227 ± 94 | 1238 ± 71 | −11 |
| Shared network, 50 simulations | 569 ± 89 | 1108 ± 66 | −539 |
| Shared network, 200 simulations | 901 ± 65 | 1332 ± 50 | −431 |
| Shared network, 800 simulations | 1188 ± 75 | 1521 ± 60 | −334 |

The test of the study design asked whether one offset per scale explains the bridge players. With the Bradley-Terry covariance it gives chi² = 1616 on 6 degrees of freedom and a remaining spread of 234 Elo (the design allowed 50). With the wider random-effects intervals, each network difference still exceeds its half-width by a factor of 3.5 to 5.3. The verdict does not depend on the interval method.

**Why no map from one scale to the other can exist.** Two players with almost the same two-player rating differ by about 500 in the three-player game: the shared network at 200 simulations (901) and the classical engine between 5,000 and 10,000 nodes (838 to 863) score 1332 and about 784 to 835 with three players. A map per engine family would need the engine as input, and even then the offset is not constant: −539 to −334 for the network, −138 to +54 for the classical engine. Relative to the paranoid three-player alpha-beta engine, the network is far stronger than relative to the two-player engine; the "same" classical engine is only nominally the same in both games. The regression slope of 1.34 that the bridge test reports comes from the two groups and is not a unit conversion: inside each family the three-player scale is compressed (ratio 0.80 for the classical engine, 0.67 for the network).

Do not publish a "mean over game types" either: any single number would hide a disagreement of 330 to 540 Elo.

## Play styles on 4 rows

On 2026-12-19 the play styles of the adaptive mode and the weak end of the classical engine were rated on 2p-adj-r4 against the classical ladder of this document. A considerate rung plays 46 to 224 Elo stronger than the classical engine at the same node budget. A cooperative rung lies between 63 Elo weaker and 55 Elo stronger. The fit is a reduced form of this document's method, and its ± leaves out the uncertainty of the ladder itself. The adaptive mode picks its rungs from these tables (`WEAK_R4` in `web/src/adaptive/rungs.ts`, rounded to 5 Elo).

### Terms of this section

- **Play style:** how the engine picks among moves that its search rates about equally. *Classic* plays the move of `Engine.choose`. *Considerate* takes, among the moves within 20 points of the best, the one with the best score after a penalty of 30 points per hop step it denies the opponent. *Cooperative* does the same within 75 points. Code and worked examples: `web/src/concessions/considerate.ts`.
- **Error budget L:** an error-budget rung plays at 50 nodes and may lose a random number of points per move. The number is drawn from an exponential law with mean L points (`web/src/concessions/error-budget.ts`). The rung id is `e<L>`. The error-budget rungs and the node rungs of a style form one table, and the adaptive mode picks the rung with the nearest rating (`nearestRung` in `web/src/adaptive/rungs.ts`). Small budgets therefore overlap the weak node rungs: classic L = 3 (279) is rated above classic 200 nodes (216). Classic rungs from L = 12 (35) on are rated below classic 50 nodes (74).
- **Chain:** an error-budget rung with no usable match against a node rung, classical or of its own style. Its rating rests only on matches against its neighbours `e<L'>`. Example: cooperative L = 38 is not a chain, because it scored 0.06 against cooperative 50 nodes.

### How it was measured

`scripts/web/measure-concessions.zsh` (description in `scripts/web/measure-concessions.md`) played every style rung against the classical rungs that bracket its expected strength, and the weak rungs also against each other. Facts of the run, from `models/runs/concession-measurement/README.md`:

| Item | Value |
|---|---|
| Date, seed | 2026-12-19, seed 7000 |
| Games | 40 per pairing (20 openings, colours swapped), 366 pairings, 14,640 games; 4 random opening plies, at most 200 plies |
| Engine | the C++ engine compiled to WebAssembly, run under Node; the result file records no engine version (worktree at commit `588b248` with uncommitted changes) |
| Fit | per edge y = 400·log10(p/(1−p)) with p = (points + 0.5) / (games + 1); edges with p outside 0.03 to 0.97 dropped; weighted least squares with weights 1 / (se² + tau²), tau = 38 Elo (the 2p-adj-r4 value of this document); the classical rungs at 1,000, 5,000, 20,000 and 100,000 nodes fixed at 604, 838, 1000 and 1227 |
| ± | 95 % half-width, 1.96 times the standard error of the fit; it contains sampling and tau, not the uncertainty of the fixed rungs (±116 at 1,000 nodes, ±86 at 5,000, ±94 at 100,000) |
| Result | `models/runs/concession-measurement/result-2p-adj-r4.json`; all units in `result-2p-adj-r4.units.tar.gz`, with the command to re-aggregate in the README |

The values below are copied from the result file, unrounded. One cell is the exception: classic 2,236 nodes is the published fit, where the result file has 670 ± 122.

### Node rungs per style

| Nodes | Classic | Considerate | Cooperative |
|---|---|---|---|
| 50 | 74 ± 64 | 226 ± 73 | 91 ± 71 |
| 100 | 94 ± 63 | 251 ± 79 | 114 ± 78 |
| 150 | not played | 348 ± 86 | 202 ± 83 |
| 200 | 216 ± 61 | 440 ± 77 | 271 ± 73 |
| 500 | 414 ± 60 | 592 ± 75 | 450 ± 75 |
| 707 | 542 ± 88 | not played | not played |
| 1,000 | 604 (fixed) | 650 ± 85 | 541 ± 89 |
| 2,236 | 705 ± 116 (published fit) | 820 ± 97 | 734 ± 97 |
| 5,000 | 838 (fixed) | 1001 ± 95 | 818 ± 88 |
| 20,000 | 1000 (fixed) | 1133 ± 87 | 1001 ± 84 |

The classical rungs below 1,000 nodes are the first ratings of the 4-row classical engine below level 1. 10,000 nodes were not played with the styles. Above 20,000 nodes the adaptive mode always plays the classic style (`CLASSIC_ABOVE_NODES` in `web/src/adaptive/profile-for-rating.ts`), so the styles need no rungs there.

**A considerate rung at N nodes is not the classical rung at N nodes.** At the same node budget, considerate is 46 Elo stronger at 1,000 nodes and 224 Elo stronger at 200 nodes. Cooperative ranges from 63 Elo weaker (1,000 nodes) to 55 Elo stronger (200 nodes). One cause is built in. The chooser analyses every legal move with the full node budget (`Engine.analyse`), and only then the style rule picks among them. A style rung therefore searches far more than N nodes per move. At 20,000 nodes a considerate move took 677 ms and a classic move 10.2 ms. That was measured on 24 positions, on a machine with a load average of 7.6 to 9.3 on 16 CPUs. The style rule gives up points, which works the other way. How much each cause contributes was not measured.

### Error-budget rungs

All at 50 nodes; Elo ± per style, "chain" as defined above:

| L | Classic | Considerate | Cooperative |
|---|---|---|---|
| 3 | 279 ± 84 | 206 ± 79 | 95 ± 79 |
| 5 | 224 ± 80 | 203 ± 77 | 97 ± 77 |
| 8 | 178 ± 80 | 171 ± 76 | 100 ± 75 |
| 10 | not played | 127 ± 75 | not played |
| 12 | 35 ± 80 | 86 ± 77 | 79 ± 76 |
| 16 | −53 ± 84 | −26 ± 80 | 57 ± 76 |
| 20 | −116 ± 87 | −185 ± 85 | 46 ± 76 |
| 25 | −236 ± 96 | −293 ± 101 | −68 ± 79 |
| 30 | −349 ± 103 | −443 ± 108 | −120 ± 82 |
| 35 | −497 ± 116 | −570 ± 125 | −214 ± 83 |
| 38 | −529 ± 130, chain | −691 ± 138, chain | −258 ± 102 |
| 40 | −610 ± 130, chain | −755 ± 139, chain | −327 ± 101 |
| 45 | −760 ± 140, chain | −886 ± 145, chain | −421 ± 110, chain |
| 50 | −953 ± 148, chain | −1032 ± 157, chain | −544 ± 118 |
| 55 | −995 ± 160, chain | −1089 ± 161, chain | −612 ± 134, chain |
| 60 | −1086 ± 160, chain | −1203 ± 168, chain | −712 ± 136, chain |
| 70 | −1153 ± 162, chain | −1333 ± 175, chain | −893 ± 147, chain |

From L = 12 to 25, one point of L costs about 21 Elo for classic, 29 for considerate and 11 for cooperative. Each figure is the difference of the two end rungs, divided by 13. From L = 30 to 50 it costs about 30, 29 and 21 Elo. The cooperative rungs lose strength more slowly. A likely reason follows from the formula in `error-budget.ts`: the chooser spends a drawn budget only when it exceeds the style's tolerance, and that tolerance is 75 points for cooperative (inference). L = 86 (considerate only) and L = 100 won no game against a node rung; classic L = 100 played none. Only their neighbours L = 50 to 70 rate them, at −1325 to −1469 with ±178 to ±297. `rungs.ts` leaves them out, so L = 70 is the weakest rung of every style. `rungs.ts` leaves out the rungs within 40 Elo of a kept rung: classic L = 5, 8 and 38, considerate 3 and 5, cooperative 3, 5, 8, 12 and 16. How often the styles deny hop steps, the purpose of the styles, is measured in the same run and reported in `web/src/concessions/README.md`.

### Origin, rationale and limits of these tables

**Origin:** two decisions of the owner of 2026-12-19. The adaptive mode with the considerate style is the default for new users, and the code keeps the search, the concessions and the learning apart.
**Rationale:** the adaptive mode picks the rung whose rating is nearest to the player's rating, so it needs a rating for every rung of every style. Read the rating of a style rung from the table of its style. The classical table would misplace it by up to 224 Elo at the same node budget. The chooser searches more than the node budget says, and the style rule gives up points.
**Limits:**

- Only 2p-adj-r4 was measured. On 5 rows `rungs.ts` gives every style the classical table of the refit. The style lists are not used on 5 rows. `rungs.ts` moves the classic 4-row error-budget rungs by +31 Elo and flags them `provisional`; 31 is 635, the 5-row rating of 1,000 nodes rounded to 5, minus 604. The 5-row rung at 50 nodes is 285 Elo below the 4-row one. The moved error-budget rungs are therefore probably rated too high (inference, `rungs.ts`, header point 5). Three players, the long hop and the other corner rules were not measured with the styles.
- The fit is not the random-effects fit of this document: no common fit with the published edges, the ladder fixed, z instead of a t quantile. Chain rungs and the ± of every rung leave out the uncertainty of the fixed ladder rungs, so the true intervals are wider.
- The ladder bonus, which lets the engine build hop paths for the weakest players (up to 15 points per step, `MU_MAX` in `web/src/adaptive/profile-for-rating.ts`), was 0 in every game of the measurement. The ratings do not contain its effect.
- The opponents were classical engines, not people. Whether the WebAssembly engine of this run plays the same moves as the Java engine with `tt=16` that rated the fixed rungs was not checked.
- **Expiry:** every change of the search, the evaluation or a style constant makes the tables stale; `RUNG_TABLE_VERSION` in `rungs.ts` must then rise.

## Humans

**The repository holds no human rating, but since 2026-12-19 each browser measures one.** Until then this section could only say what a measured human rating would need: games against rated levels, about 46 well-matched games for ±100 Elo. The adaptive mode of the web UI plays exactly such games and keeps a rating per browser profile and game type ([the adaptive mode as a measurement](#the-adaptive-mode-as-a-measurement)). Its games stay in the browser, so the repository still holds no games of humans against the engines. A table such as "beginner = x, club player = y" would still be invented. Origin of this scope: on 2026-11-26 the owner decided that humans get an estimate only. On 2026-12-19 the owner made the adaptive mode the default for new users and left an upload of games for calibration out of scope.

**What can be said without a model:** a person who wins about half of the games against level k has about the rating of level k. The rated levels:

| Level | Nodes | 2p-adj-r5, refit of 2026-12-19 | 2p-adj-r5, `ratings.json` (2026-11-27) | 2p-adj-r4 | 3p-adj-r4 |
|---|---|---|---|---|---|
| 1 | 1,000 | 634 ± 129 | 484 ± 303 | 604 ± 116 | 742 ± 89 |
| 2 | 5,000 | 920 ± 161 | 826 ± 214 | 838 ± 86 | 784 ± 69 |
| 3 | 20,000 | 1000 | 1000 | 1000 | 1000 |
| 4 | 100,000 | 1233 ± 116 | 1259 ± 126 | 1227 ± 94 | 1238 ± 71 |
| 5 | 500,000 | 1426 ± 142 | 1455 ± 154 | not rated | not rated |

The refit is described in [the extension](#extension-2026-12-19-5-row-rungs-below-1000-nodes); the app uses it.

### The adaptive mode as a measurement

After every counted game, the adaptive mode moves the engine's rating r by r += K·(S − target) (`web/src/adaptive/controller.ts`). S is the human's score. The target is 1/2 with two players and 1/3 with one human against two engines. K is 160, 120, 96, 80 and 64 for the first five counted games and 48 after that. The engine plays the rung whose rating is nearest to r, in the table of the player's style. The rating stops moving when the human's mean score equals the target. With two players the human then scores 0.5 on average against the rungs near r, which alternate as r moves. By the Bradley-Terry model of this document, r is then the human's rating on the scale of that game type. With three players, a score of 1/3 against two copies of one engine means equal strength in the Luce model ([the rating model](#the-rating-model)). The rating lives in `localStorage` under `ml.adaptive.v1` and never leaves the browser. The strength sheet shows it as "Your strength in Elo, measured against the engine levels", with a ± from the tenth counted game on.

The rating is a measurement with these limits:

- **The ± of the app is not the ± of this document.** The app shows one standard deviation of the staircase around its fixed point (`staircaseSpread` in `web/src/strength/manager.ts`). The formula is √(K / (8 · slope)) with slope = ln 10 / 1600 per Elo, derived for two players with wins and losses only. At K = 48 it gives about 64.6 Elo, shown rounded to 10 as "± 60". A 95 % half-width would be about twice that (inference). Neither figure contains the uncertainty of the rung ratings, for example ±129 at 1,000 nodes on 5 rows.
- **The win rate does not depend on the rung table; the number does.** If a rung is rated wrongly, the staircase still finds the score of the target against the engine, but r then carries the error of that rung (`controller.ts`, header). The rating is only as good as the table at the rungs where it settles.
- **The tables are not equally well measured.** On 4 rows the classical rungs from 1,000 nodes up come from the published fit. The weak end and the two styles come from the reduced fit of [play styles on 4 rows](#play-styles-on-4-rows). On 5 rows the classical rungs come from the refit of 2026-12-19, plus the two interpolated rungs at 316 and 707 nodes, but the styles were not measured. There every style uses the classical table while the engine plays its style. On 4 rows a considerate rung was 46 to 224 Elo stronger than the classical rung at the same budget. The 5-row rating of a considerate player (the default style) is therefore probably too low (inference). The 5-row error-budget rungs are the classic ones moved over from 4 rows and probably rated too high ([limits of the play-style tables](#origin-rationale-and-limits-of-these-tables)). Three players, the long hop and the other corner rules use the table of the nearest measured scale and are flagged uncalibrated.
- **The ladder bonus was never measured.** For the weakest ratings the considerate and cooperative styles build hop paths for the human (up to 15 points per step, fading out within 100 Elo above level 1). No rating of this document contains it; at those ratings the engine plays weaker than its rung, and the human's rating is probably too high (inference).
- **Counted games contain help.** Games with undo or move guides count and are only flagged in the game record (`web/src/adaptive/counting.ts`). An abandoned game from ply 30 on counts when the last engine score is at least +200 or at most −200.
- **The rating follows a change of strength slowly:** with K = 48 the lag is about 15 games (`controller.ts`, header).
- **Nothing reaches the repository.** Games of humans against humans and an optional, consented upload of games are planned for later; the game record (`ml.games.v1`) is designed to carry them.

### The skill estimate as an engine equivalent

The skill estimate maps a person's mean loss per move (each loss capped at 200 points, judged by a 20,000-node analysis) to the node budget of the classical engine with the same mean loss. It is calibrated for two players with the adjacent jump and closed corners on 4 rows, and since 2026-12-19 also on 5 rows ([web UI, skill estimate](web-ui.md#skill-estimate)). The 5-row table `web/src/skill/calibration.r5.json` has 13 budgets from 50 to 500,000 nodes, 16 games each, resolved up to 50,000 nodes. Reading the rating of that budget from the scale of the game type gives a "move-quality equivalent", not a measured rating:

| Skill card output | 4 rows (2p-adj-r4) | 5 rows (2p-adj-r5, refit) |
|---|---|---|
| Weaker than anything measured | below 74 ± 64 (50 nodes, reduced fit) | below −211 ± 175 (50 nodes) |
| Below level 1, at 50 nodes or more | 74 to 604 | −211 to 634; below 500 nodes (320) not resolved, see point 4 below |
| At level 1 | 604 (rung ± 116) | 634 (rung ± 129) |
| Between level 1 and 2 | 604 to 838 | 634 to 920 |
| At level 2 | 838 (rung ± 86) | 920 (rung ± 161) |
| Between level 2 and 3 | 838 to 1000 | 920 to 1000 |
| At level 3 | 1000 | 1000 |
| Between level 3 and 4, below 50,000 nodes | 1000 to about 1116 | 1000 to about 1148 |
| At least 50,000 nodes (the top of the estimator) | at least about 1116; the estimator cannot tell level 4 (1227 ± 94) from level 5 | at least about 1148; the estimator cannot tell level 4 (1233 ± 116) from level 5 (1426 ± 142) |

The values at 50,000 nodes are interpolated linearly in log(nodes) between the rungs at 44,721 and 100,000 nodes.

On 4 rows, the part of the error that can be bounded combines the sampling of the person's moves, the calibration of the estimator and the rating of the rung. It is about ±150 Elo with 1,000 measured moves (the most the app stores per game type, about ten games), ±210 with 300 moves and ±320 with 100 moves. This bound was not computed for 5 rows. The card's own 80 % interval covers only the sampling of the moves. Four sources of error cannot be bounded with the data in the repository:

1. The assumption "same mean move loss, same playing strength" for a human against an engine.
2. The judge is a 20,000-node search with the same evaluation as the rated engine and shares its blind spots.
3. The losses of moves within one game are correlated; the calibration treats them as independent.
4. Below 1,000 nodes the 4-row rungs come from a reduced fit, and the 5-row rungs hang on two informative links. Above 50,000 nodes the estimator is flat. On 5 rows it is also almost flat below 500 nodes and cannot place a person there. In `calibration.r5.json` the smoothed mean losses at 50, 100 and 200 nodes are 20.67, 19.99 and 19.99 points. The smoothing pools the raw means at 100 and 200 nodes, which are in the wrong order (19.90 and 20.07). These three rungs are rated −211, −177 and 46. A mean loss of 19.98 points maps to about 200 nodes, one of 20.67 points to 50 nodes. These two rungs are 257 Elo apart. The 0.69 points between them are about one standard error of a rung's mean loss (0.50 to 0.67).

The planned file export of the skill data is described in [web UI, planned: human data export](web-ui.md#planned-human-data-export).

## Where the data contradict the plan

The study followed a written plan of 2026-11-26, which is not in the repository; this section states each of its assumptions in place. Seven of them did not hold:

1. **Intervals.** The plan expected the cluster bootstrap to give usable intervals of about ±35 Elo pairwise. The sampling error is as planned (±28 to ±60 against the anchor), but the model error is three times larger; honest intervals are ±100 to ±165 for the 5-row networks.
2. **One number per config.** The plan assumed Bradley-Terry fits. The data reject it in all three scales (p ≤ 0.01).
3. **Chains of small steps.** The plan built each scale from chains of adjacent, unsaturated steps to avoid saturated edges. The chains accumulate: sums of steps exceed direct long matches. When additivity fails, a sparse chain is the wrong design; direct matches across families at several distances are needed.
4. **Compare rule.** The plan wanted the pooled pairwise interval for every pair. It is replaced by the head-to-head match where one exists ([results, 2p-adj-r5](#2p-adj-r5-two-players-5-rows)).
5. **Correlation within an opening pair.** The plan assumed a positive correlation, which would make independent resampling too narrow. Measured: the two games of a pair are negatively correlated (variance ratio cluster/binomial 0.85 on 5 rows, range 0.54 to 1.02), because an opening that favours one side gives each player one win. The goodness-of-fit test of `fit.py` is therefore conservative, and the one edge of the Tier 1 Bradley-Terry fit that has totals only (the equal-time match) has an interval slightly too wide, not too narrow as the fit report notes.
6. **Three-player role test.** The plan's rule for "one-dimensional" (a single role swap with |z| > 3) has too little power at 150 openings; the pooled role-swap test rejects ([3p-adj-r4](#3p-adj-r4-three-players-4-rows)). The fit report's verdict "one-dimensional" is therefore not supported.
7. **Tier 0 input.** The plan said every earlier ladder match enters Tier 1. The Bradley-Terry fit of Tier 1 took only 4 of the 19 Tier 0 edges. The published fit uses all 19.

What held: the time and energy estimates (11.3 h against about 12 h, 0.44 against about 0.5 kWh); the expected "separate" bridge verdict (the plan predicted about 400 Elo disagreement, measured 330 to 540); and the equal-time CPU ratio (the largest and smallest CPU time per move of the equal-time configs differ by a factor of 1.16).

## Limits

- The ratings describe this pool of engines. All top-rated networks descend from self-play against their predecessors, and the scale does not predict scores against far opponents.
- The random-effects model assumes a normal disagreement per edge with the same tau for every kind of edge, although part of the disagreement is systematic (inside families, see [method](#why-the-bradley-terry-intervals-were-rejected)). It works on the logit scale and ignores the seat factors of three players.
- The Tier 0 classical engine ran without `tt=16`, with the engine's default table size. Its effect was not examined.
- One machine, the Java player with `batch=1` and F32 weights. The browser engines were not measured.
- 3p-adj-r4 rests on one-against-two tables only; tables with three different players were not played.
- The 5-row rungs at 50 to 500 nodes (2026-12-19) have ±146 to ±175 and rest on 3 to 5 edges each; 3 of their edges score below 0.05. They reach the old ladder through two informative links, one of them to the 1,600-node rung without `tt=16`, and through two saturated ones. 50 and 100 nodes cannot be told apart. `ratings.json` does not contain the refit. Not run: further 5-row rungs between them, and rungs of the three-player scale below 1,000 nodes.
- The 4-row rungs below 1,000 nodes and the rungs of the play styles (2026-12-19) come from a reduced fit with the ladder held fixed. Their ± leaves out the ladder's own uncertainty ([play styles on 4 rows](#origin-rationale-and-limits-of-these-tables)). The styles were rated on 2p-adj-r4 only.
- The bridge analysis has 7 bridge players, of which 6 carry information, from 2 engine families and 1 network. It cannot show the shape of the disagreement, only its size.

## Tier 2: not recommended

The planned Tier 2 run (about 41 h) was not run. The intervals are dominated by the disagreement between matches (tau 38 to 72 Elo per edge), not by sampling (about 20 Elo per edge). Its largest block, 8.3 h of more games on the Tier 1 edges, would shrink only the sampling part and leave ±100 to ±165 almost unchanged. More independent paths help; more games per edge do not. The bridge verdict is already decisive, and 17.5 h of further three-player matches would not change it.

If ratings of the shipped 4-row models or a human table below level 1 are wanted: a reduced run of about 10 h on 2p-adj-r4 only, 150 to 200 pairs per edge, with classical rungs at 50, 200 and 500 nodes, and every network playing at least three classical rungs directly at unsaturated scores (0.25 to 0.75). The measurement of 2026-12-19 rated classical rungs from 50 to 707 nodes on 2p-adj-r4 ([node rungs per style](#node-rungs-per-style)). It does not replace this run: its reduced fit holds the ladder fixed and played no network. For three players, the six tables with three different players come before any further one-against-two matches, because the role asymmetry is the open question. For 2p-adj-r5 a few cheap additions help: S9 at 1,000 simulations and L10 each against two classical rungs near 500,000 nodes or above, and S9 at 1,000 against one more network, so that the two equal-time configs no longer hang on 2 and 3 edges.

## Files and how to rerun

| File | What it holds |
|---|---|
| [`models/ratings/ratings.json`](../models/ratings/ratings.json) | the published numbers: per scale and config Elo, half-width, method and the Bradley-Terry value; tau; pooled and head-to-head pairs; the energy-table rows with display values; the compare rule and caveats; the bridge table and test; the level tables; the human table; the Tier 2 advice |
| [`models/ratings/tier1-bt-ratings.json`](../models/ratings/tier1-bt-ratings.json), [`tier1-bt-fit-report.md`](../models/ratings/tier1-bt-fit-report.md) | the Bradley-Terry fit of Tier 1 and its diagnostics (edges, cycles, leave-one-out, sensitivity, bridge test) |
| [`models/runs/elo-study/`](../models/runs/elo-study/README.md) | the raw match results of Tier 0 and Tier 1, the driver log, the cost data and the energy report |
| [`scripts/elo/fit_re.py`](../scripts/elo/fit_re.py) | the random-effects fit that produces the published numbers |
| [`scripts/elo/fit.py`](../scripts/elo/fit.py) | the Bradley-Terry fit with bootstrap and diagnostics |
| [`scripts/elo/run.py`](../scripts/elo/run.py), [`ingest.py`](../scripts/elo/ingest.py), [`FORMAT.md`](../scripts/elo/FORMAT.md) | the match driver, the import of earlier matches, the common edge format |
| [`scripts/elo/configs.tsv`](../scripts/elo/configs.tsv), [`design-tier1.tsv`](../scripts/elo/design-tier1.tsv), [`design-tier2.tsv`](../scripts/elo/design-tier2.tsv) | the config registry and the designs of the two tiers |
| [`scripts/elo/design-r5-low.tsv`](../scripts/elo/design-r5-low.tsv), [`design-r5-low-link.tsv`](../scripts/elo/design-r5-low-link.tsv), [`configs-r5-low.tsv`](../scripts/elo/configs-r5-low.tsv), [`configs-r5-low-link.tsv`](../scripts/elo/configs-r5-low-link.tsv), [`models/runs/elo-study/r5-low/`](../models/runs/elo-study/r5-low/) | designs, new configs and match records of the 5-row extension of 2026-12-19: run 1 in `edges.jsonl`, run 2 (second link) in `edges-link.jsonl`, `configs-r5-all.tsv` for the fit, `r5-ladder.json` (the final table of all 29 5-row rungs with the values after run 1 and before the extension), gzip'd pairs files, `pilot-dropped/` (pilots of the four edges dropped as saturated), `check-designs-played.txt` (the checker on the played design) |
| [`models/runs/concession-measurement/`](../models/runs/concession-measurement/README.md), [`scripts/web/measure-concessions.md`](../scripts/web/measure-concessions.md) | the result and all units of the play-style measurement of 2026-12-19 on 2p-adj-r4, and the description of the measuring script |
| [`web/src/adaptive/rungs.ts`](../web/src/adaptive/rungs.ts) | the rung tables of the adaptive mode, rounded to 5 Elo: the classical ladders, the 5-row refit, the weak end and the style tables of 4 rows |

The commands that recompute both fits from the committed records are in the [records README](../models/runs/elo-study/README.md#recomputing-the-ratings). The random-effects fit takes about a second and reproduces every number of `ratings.json` within rounding; its tests are `scripts/elo/test/test_fit_re.py`:

```zsh
python3 scripts/elo/test/test_fit_re.py
python3 scripts/elo/test/test_fit.py
```

The numbers of `ratings.json` were first computed by the analysis scripts of the evaluation, outside the repository. `fit_re.py` is a port of those scripts; on the same input it gives the same numbers to within 0.5 Elo before rounding.
