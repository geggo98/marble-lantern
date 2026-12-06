#!/bin/zsh
# usage: cold.zsh <base|js|wasm> <port> <runs>
# Per run: fresh wrangler dev (fresh persist dir), wait for "Ready", then time request 1 (cold: loads the module, creates the DO)
# and request 2 (warm) with curl. Prints "<first ms> <second ms>" per run. Local workerd, not the production edge.
t=$1; p=$2; n=$3
for i in {1..$n}; do
  rm -rf .wrangler/state-$t; rm -f ${TMPDIR:-/tmp}/spike-$t.log
  ./run-dev.zsh $t $p &
  until grep -q "Ready on" ${TMPDIR:-/tmp}/spike-$t.log 2>/dev/null; do sleep 0.2; done
  a=$(curl -s -o /dev/null -w "%{time_total}" -f localhost:$p/) || { print "request failed"; }
  b=$(curl -s -o /dev/null -w '%{time_total}' localhost:$p/)
  perl -e 'printf "%s run %d: first %.1f ms, second %.1f ms\n", $ARGV[0], $ARGV[1], $ARGV[2]*1000, $ARGV[3]*1000' $t $i $a $b
  ./stop-dev.zsh $t; sleep 1
done
