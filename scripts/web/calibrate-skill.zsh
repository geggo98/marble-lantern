#!/bin/zsh
# Calibration of the skill estimate (see calibrate-skill.mts for what it does). Run it through devenv: devenv shell -- scripts/web/calibrate-skill.zsh ...
#
# usage: calibrate-skill.zsh --work DIR [--rungs a,b,c] [--games N] [--seed S] [--opening N] [--rows 4|5] [--shard i/n]
#        calibrate-skill.zsh --aggregate --work DIR --out src/skill/calibration.json [--rows 4|5]   (paths are relative to web/)
#        calibrate-skill.zsh --random-mover --work DIR --games N [--rows 4|5] [--opponent-nodes N] [--max-moves N] [--shard i/n]
#        calibrate-skill.zsh --status --work DIR [same --rungs/--rows/--shard/--random-mover as the run]   is that run active, and since when?
# Needs `devenv tasks run web:engines web:tables` first (web/public/engines, web/public/tables).
#
# Resumable (finished games stay in DIR), abortable (SIGINT/SIGTERM: the running game is dropped), progress with ETA on stderr.
# The lock is held by an open file descriptor (the kernel frees it on any death); it is per set of rungs, so that runs with
# different --rungs can work in parallel in one DIR (one process per CPU core is the intended use).
# Several processes may share one DIR when each has its own --rungs or its own --shard i/n (the lock name carries both, and the rows).
# Exit: 0 = done (--status: not running), 1 = error, 2 = wrong call, 75 = the same rungs/shard run already (also --status while it runs), 130/143 = stopped.
set -eu
setopt pipefail
root=${0:A:h:h:h}
cd $root/web
[[ -d node_modules ]] || { print -u2 "calibrate-skill: web/node_modules is missing; run 'devenv tasks run web:install' first"; exit 1; }

work="" rungs=all aggregate=0 probe=0 rows=4 shard=0/1 random=0
args=("$@")
for (( i = 1; i <= $#args; i++ )); do
  case $args[i] in
    --work) work=$args[i+1] ;;
    --rungs) rungs=$args[i+1] ;;
    --aggregate) aggregate=1 ;;
    --status) probe=1 ;;
    --rows) rows=$args[i+1] ;;
    --shard) shard=$args[i+1] ;;
    --random-mover) random=1 ;;
  esac
done
[[ -n $work ]] || { print -u2 "usage: calibrate-skill.zsh --work DIR ... (see the header of this file)"; exit 2; }
(( probe )) || mkdir -p $work # --status only reads: it creates neither the work dir nor the lock file

# --status is for this wrapper only: the script itself does not know it.
run=(node --import ./bench/register.mjs ../scripts/web/calibrate-skill.mts "${(@)args:#--status}")
if (( aggregate )); then
  exec $run
fi
# flock(1) does not exist on macOS: perl takes the lock and keeps the descriptor open across exec ($^F), then starts node.
# The name of the 4-row default is unchanged; another size, a shard and the random mover add to it.
lock=$work/.lock-${rungs//,/_}
(( random )) && lock=$work/.lock-random
[[ $rows == 4 ]] || lock=$lock-rows$rows
[[ $shard == 0/1 ]] || lock=$lock-shard${shard//\//of}
# Lock probe, then the status file (pid and start time, for display only), then ps etime. perl keeps the lock descriptor open across exec.
exec perl -MFcntl=:flock -e '
  $^F = 1000; my ($lock, $status, @cmd) = @ARGV;
  if ($status) {
    # read-only probe: no lock file means no run ever started here; a shared lock fails only while a run holds the exclusive one
    open(my $fh, "<", $lock) or do { print STDERR "calibrate-skill: not running (no lock file $lock)\n"; exit 0 };
    if (flock($fh, LOCK_SH | LOCK_NB)) { print STDERR "calibrate-skill: not running (lock $lock is free)\n"; exit 0 }
    my $info = do { local (@ARGV, $/) = ("$lock.status"); <> } // "";
    my ($pid) = $info =~ /^pid=(\d+)/m;
    my $since = $pid ? `ps -o etime= -p $pid 2>/dev/null` : "";
    $since =~ s/^\s+|\s+$//g;
    $info =~ s/\n/ /g;
    print STDERR "calibrate-skill: running ($info) for " . ($since || "unknown time") . "\n";
    exit 75;
  }
  open(my $fh, ">>", $lock) or die "lock: $!";
  flock($fh, LOCK_EX | LOCK_NB) or do { print STDERR "calibrate-skill: these rungs already run (lock $lock)\n"; exit 75 };
  if (open(my $st, ">", "$lock.status")) { print $st "pid=$$\nstarted=" . localtime() . "\n"; close $st }
  exec @cmd or die "exec: $!";' $lock ${probe} $run
