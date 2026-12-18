#!/bin/zsh
# usage: fuzz/coverage.sh <target> <corpus dir>...
# Replays the corpus once under Jazzer's Istanbul coverage (regression mode) and prints the table for the bundle files.
set -eu -o pipefail
here=${0:A:h}
target=$1; shift
dirs=(${@:A})
cd $here/..
[[ -d fuzz/.build ]] || fuzz/build.sh
sync=--sync; [[ $target == turn ]] && sync=--no-sync
out=$PWD/fuzz/work/cov-$target; rm -rf $out; mkdir -p $out; cd $out
gtimeout 300 $here/../node_modules/.bin/jazzer $here/targets.cjs --fuzzEntryPoint=$target $sync --mode=regression \
  --includes=.build/ --excludes=node_modules --excludes=oracles --coverage --coverage_directory=$out \
  --coverage_reporters=text --coverage_reporters=json-summary --coverage_reporters=json $dirs 2>&1 | { grep -v -E "^(INFO|Warning|\(Use)" || [[ $? -eq 1 ]] } # grep's 1 (every line filtered out) is no failure; with pipefail the status of jazzer (a crash, an oracle failure, 124 of gtimeout) is the status of the script

