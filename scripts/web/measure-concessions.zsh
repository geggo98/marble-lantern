#!/bin/zsh
# Measurement of the concessions (see measure-concessions.mts and measure-concessions.md).
#
# usage: measure-concessions.zsh --out /abs/file.json [--shard K/N] [--games N] [--denial-games N] [--only denial|strength|cost] [--quick]
#        measure-concessions.zsh --out /abs/file.json --status      lock probe over all shards, then the status files
#        measure-concessions.zsh --out /abs/file.json --aggregate   rebuild the result file from the finished units
# Resumable (finished units stay in <out>.units), abortable (SIGINT/SIGTERM: the running game is dropped), progress on stderr.
# The lock of a shard is a file that perl keeps open with flock (flock(1) does not exist on macOS; the kernel frees it on any death).
# Exit: 0 = done, 1 = error, 2 = wrong call, 75 = running (also --status while a shard runs), 130/143 = stopped.
set -eu
setopt pipefail
root=${0:A:h:h:h}
cd $root/web
[[ -d node_modules ]] || { print -u2 "measure-concessions: web/node_modules is missing"; exit 1; }

out="" shard=1/1 want_status=0 aggregate=0
args=("$@")
for (( i = 1; i <= $#args; i++ )); do
  case $args[i] in
    --out) out=$args[i+1] ;;
    --shard) shard=$args[i+1] ;;
    --status) want_status=1 ;;
    --aggregate) aggregate=1 ;;
  esac
done
[[ $out == /* ]] || { print -u2 "usage: measure-concessions.zsh --out /absolute/file.json ... (see the header of this file)"; exit 2; }
mkdir -p ${out:h}
run=(node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./bench/register.mjs ../scripts/web/measure-concessions.mts "$@")

if (( want_status )); then
  # probe every lock file without blocking: held = a shard runs
  held=$(perl -MFcntl=:flock -e '
    my @h; for my $f (glob("$ARGV[0].lock.*")) { open(my $fh, ">>", $f) or next;
      if (!flock($fh, LOCK_EX | LOCK_NB)) { $f =~ /\.lock\.(.+)$/; push @h, $1 } }
    print join(",", @h)' $out)
  exec $run --held "$held"
fi
if (( aggregate )); then exec $run; fi

lock=$out.lock.${shard//\//of}
exec perl -MFcntl=:flock -e '
  $^F = 1000; my $lock = shift;
  open(my $fh, ">>", $lock) or die "lock: $!";
  flock($fh, LOCK_EX | LOCK_NB) or do { print STDERR "measure-concessions: shard already runs (lock $lock)\n"; exit 75 };
  exec @ARGV or die "exec: $!";' $lock $run
