#!/bin/zsh
# netem.zsh: network faults on the interface of one player, with `tc netem`. It runs inside a netem container, which shares the network namespace
# of its player (compose.yaml: `network_mode: service:player-X`), so it changes that player's interface and never the host's.
#
#   netem.zsh apply <profile>   set the profile on the player's game-network interface, both directions where the kernel allows it
#   netem.zsh clear             remove every qdisc and filter that `apply` added (safe to run twice)
#   netem.zsh show              print the qdiscs
#   netem.zsh profiles          list the profiles
#   netem.zsh serve-one         read one command per line from stdin, answer `ok ...` or `error ...` per line (the TCP agent that the controller uses)
#
# From the host: `test/fault-injection/run.zsh netem a lossy-5`, `... netem a clear`.
#
# Origin: the fault list of the fault-injection suite (README.md). Rationale: the controller must change faults during a game, and the player image
# has no `tc`; the pinned netshoot image has `tc`, `zsh` and `socat`. Limits: the interface is found by the route to $NETEM_PROBE_HOST (the player's link
# in toxiproxy), so the control network of the controller stays clean. Ingress shaping needs the kernel module `ifb`; where `ifb0` cannot be created
# the profile applies to egress only, and the reply says `egress`.
emulate -L zsh
setopt err_return no_unset pipe_fail

typeset -A PROFILE
PROFILE=(
  lossy-5      'loss 5%'
  jitter-300   'delay 300ms 300ms distribution normal'
  dup-20       'duplicate 20%'
  reorder      'delay 50ms reorder 25% 50%'
  corrupt-1    'corrupt 1%'
  blackhole    'loss 100%'
)

die() { print -r -- "error: $*" >&2; return 1 }

# the interface that carries the traffic of the game network: the one that routes to the probe host
find_if() {
  local host=${NETEM_PROBE_HOST:?NETEM_PROBE_HOST is not set} ip route
  ip=$(getent hosts "$host" | awk '{print $1; exit}')
  [[ -n $ip ]] || die "cannot resolve $host" || return 1
  route=$(ip -o route get "$ip")
  print -r -- ${${route#* dev }%% *}
}

do_clear() {
  local dev; dev=$(find_if) || return 1
  tc qdisc del dev $dev root 2>/dev/null || true
  tc qdisc del dev $dev ingress 2>/dev/null || true
  tc qdisc del dev ifb0 root 2>/dev/null || true
  ip link del ifb0 2>/dev/null || true
  print -r -- "ok clear dev=$dev"
}

do_apply() {
  local name=${1:-} dev args dirs=egress
  [[ -n $name && -n ${PROFILE[$name]-} ]] || die "unknown profile '$name' (known: ${(kj:, :)PROFILE})" || return 1
  args=${PROFILE[$name]}
  dev=$(find_if) || return 1
  do_clear >/dev/null || return 1
  tc qdisc add dev $dev root netem ${=args} || return 1
  if ip link add ifb0 type ifb 2>/dev/null && ip link set ifb0 up 2>/dev/null \
     && tc qdisc add dev $dev handle ffff: ingress 2>/dev/null \
     && tc filter add dev $dev parent ffff: protocol all prio 1 u32 match u32 0 0 action mirred egress redirect dev ifb0 2>/dev/null \
     && tc qdisc add dev ifb0 root netem ${=args} 2>/dev/null; then
    dirs=egress+ingress
  else
    # no ifb: leave nothing half-installed
    tc qdisc del dev $dev ingress 2>/dev/null || true
    ip link del ifb0 2>/dev/null || true
  fi
  print -r -- "ok apply $name dev=$dev directions=$dirs netem=$args"
}

do_show() {
  local dev; dev=$(find_if) || return 1
  print -r -- "dev=$dev"
  tc qdisc show dev $dev
  tc qdisc show dev ifb0 2>/dev/null || true
}

run_one() {
  local cmd=$1; shift
  case $cmd in
    apply)    do_apply "$@" ;;
    clear)    do_clear ;;
    show)     do_show ;;
    profiles) local k; for k in ${(ko)PROFILE}; do print -r -- "$k: ${PROFILE[$k]}"; done ;;
    *)        die "unknown command '$cmd' (apply, clear, show, profiles, serve-one)" ;;
  esac
}

if [[ ${1:-} == serve-one ]]; then
  typeset line
  while IFS= read -r line; do
    typeset -a words; words=(${=line})
    [[ ${#words} -gt 0 ]] || continue
    typeset out
    # a failure becomes one `error: ...` line; stdout and stderr of the command are one reply, newlines folded
    if out=$(run_one ${words[@]} 2>&1); then print -r -- "${out//$'\n'/ | }"; else out=${out#error: }; print -r -- "error: ${out//$'\n'/ | }"; fi
  done
else
  [[ $# -gt 0 ]] || die "usage: netem.zsh apply <profile> | clear | show | profiles | serve-one" || exit 2
  run_one "$@"
fi
