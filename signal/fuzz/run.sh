#!/bin/zsh
# usage: fuzz/run.sh <target> [seconds] [random seed]    target: parseRaw parseStructured b64 ip bucket turn
# Runs Jazzer.js 4.0.0 (libFuzzer) in a scratch work directory; seeds/ and corpus/ are the starting corpus.
set -eu
here=${0:A:h}
target=$1; secs=${2:-60}; seed=${3:-1}
cd $here/..
[[ -d fuzz/.build ]] || fuzz/build.sh
work=$PWD/fuzz/work/$target-$seed; rm -rf $work; mkdir -p $work/corpus $work/crashes
for d in fuzz/seeds/$target fuzz/corpus/$target; do [[ -d $d ]] && cp $d/*(N) $work/corpus/; done || true
echo "[fuzz] target=$target seconds=$secs seed=$seed node=$(node -v) jazzer=4.0.0 start=$(date -u +%FT%TZ) work=$work" >&2
cd $work
sync=--sync; [[ $target == turn ]] && sync=--no-sync
exec gtimeout $((secs + 60)) $here/../node_modules/.bin/jazzer $here/targets.cjs --fuzzEntryPoint=$target $sync \
  --includes=.build/ --excludes=node_modules --excludes=oracles --coverage_reporters=json-summary --coverage_reporters=text \
  --coverage_directory=$work/coverage corpus -- -dict=$here/dict/protocol.dict -seed=$seed -max_total_time=$secs \
  -timeout=10 -rss_limit_mb=2048 -max_len=${FUZZ_MAX_LEN:-4096} -artifact_prefix=$work/crashes/ -print_final_stats=1
