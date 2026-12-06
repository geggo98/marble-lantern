#!/bin/zsh
# usage: run-dev.zsh <base|js|wasm> <port>   (wrangler dev --local, logs to $TMPDIR/spike-<t>.log)
set -eu
cd ${0:A:h}
t=$1; p=$2
echo $$ > ${TMPDIR:-/tmp}/spike-$t.pid
exec ./node_modules/.bin/wrangler dev --local -c wrangler.$t.toml --port $p --persist-to .wrangler/state-$t --inspector-port 0 --log-level info > ${TMPDIR:-/tmp}/spike-$t.log 2>&1
