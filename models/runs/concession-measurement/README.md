# Concession measurement, 2p-adj-r4

**TL;DR:** `result-2p-adj-r4.json` is the result of the measurement of the play styles and error-budget rungs on 4 rows, run on 2026-12-19 with seed 7000.
`result-2p-adj-r4.units.tar.gz` holds its 14,932 finished units, so the result can be rebuilt.
The numbers feed `web/src/adaptive/rungs.ts` (header, points 3 and 4); the method and the tables are in [measure-concessions](../../../scripts/web/measure-concessions.md).

## Facts of the run

| Item | Value |
|---|---|
| Date | 2026-12-19 |
| Script | `scripts/web/measure-concessions.zsh`, code in `measure-concessions.mts` |
| Seed | 7000 |
| Games | 40 per strength pairing (20 openings, colours swapped), 24 denial games per engine and budget |
| Units | 14,932: 14,640 strength games in 366 pairings, 288 denial games, 4 cost units |
| Fit | classic 1,000, 5,000, 20,000 and 100,000 nodes held at 604, 838, 1000 and 1227 Elo; tau 38 Elo |
| Run | six rounds on the same `--out`, 8 shards each |
| Engine | C++ in WebAssembly, built in the worktree on commit `588b248` with uncommitted changes; the result file records no engine version |

The run was started with this command (`result.json` was the file name of the original run):

```zsh
for k in 1 2 3 4 5 6 7 8; do scripts/web/measure-concessions.zsh --out /abs/result.json --shard $k/8 & done
```

Between rounds the lists in the script changed, and the lists of each round were not stored.
The current lists produce 13,532 units (`units.expected` in the result file), while the run finished 14,932.
The other 1,400 units come from pairings that the current lists no longer generate, such as the error-budget rungs against classic 1,000 and 5,000 nodes.
They stay in the tar, and `--aggregate` includes them, because it reads every unit file in the directory.

## How to rebuild the result

Run both commands from the repository root.
`/abs/work` stands for an empty directory of your choice; the script needs an absolute path for `--out`.

```zsh
mkdir -p /abs/work && tar -xzf models/runs/concession-measurement/result-2p-adj-r4.units.tar.gz -C /abs/work   # creates /abs/work/result.json.units/
scripts/web/measure-concessions.zsh --out /abs/work/result.json --aggregate
```

The second command ends with `measure-concessions: wrote /abs/work/result.json (14932 of 13532 units)`.

On 2026-12-19 the rebuilt file equalled `result-2p-adj-r4.json`, except for two fields: `date`, and `ratingInRungsTs` in each strength entry.
`ratingInRungsTs` copies the rating that `rungs.ts` holds when the result is built, so it changes with that file; the stored result shows the table before the run.

## Limits

- The tar holds 14,933 entries (the units and their directory): 0.66 megabytes (MB) packed and 3.7 MB of file content unpacked, measured on 2026-12-19.
  On the macOS disk of that day they took 59 MB, because each small file fills a whole block.
- The result holds for 4 rows only.
  On 5 rows `rungs.ts` moves the error-budget rungs by the difference of the 1,000-node ratings (+31 Elo) and flags them `provisional`; nobody measured them there.
