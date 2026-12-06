#!/bin/zsh
# usage: stop-dev.zsh <base|js|wasm>   kills the wrangler process of run-dev.zsh and all its descendants (by PID, children first)
t=$1; f=${TMPDIR:-/tmp}/spike-$t.pid
[[ -s $f ]] || exit 0
root=$(<$f)
typeset -a all; all=($root)
for i in 1 2 3 4 5; do
  kids=(${(f)"$(ps -ax -o pid=,ppid= | perl -ane 'BEGIN{%p=map{$_=>1}split " ", shift} print "$F[0]\n" if $p{$F[1]}' "${all[*]}")"})
  all=(${(u)all} $kids)
done
kill ${(Oa)all} 2>/dev/null
rm -f $f
