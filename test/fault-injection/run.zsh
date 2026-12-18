#!/bin/zsh
# run.zsh: entry point of the local fault-injection suite (README.md).
#
#   run.zsh up [--three]            build the images if needed and start the stack (signal, web, toxiproxy, players a and b; c with --three)
#   run.zsh down                    stop and remove every container and network of the stack
#   run.zsh build                   build the images only
#   run.zsh smoke                   run the smoke scenarios (starts the stack if it is not up)
#   run.zsh all                     run every scenario
#   run.zsh scenario NAME...        run the named faults only, in a game of two (names: see README.md)
#   run.zsh ai [NAME...]            run the game of three with the AI seat (two browsers plus the host's AI): every AI scenario, or the named ones
#                                   (lossy-5, blackhole-10s+rebuild, duplicate-20, forged-ai-move)
#   run.zsh three [NAME...]         run the game of three people (three browsers a, b and c, a mesh of three sessions): every scenario, or the named ones
#                                   (names: see controller/lib/mesh.ts, `MESH_SCENARIO_NAMES`); starts player c if it is not up
#   run.zsh undo                    run the take-back of a game of two (scenario undo-then-restart: a takes back a move, b is warned, both play on from the original position)
#   run.zsh netem a|b|c apply PROFILE | clear | show | profiles    change the interface of one player by hand
#   run.zsh status                  show the containers
#
# Exit codes: 0 every test behaved as listed; 1 a test failed or an expected failure passed; 2 wrong call; 3 the stack or Docker is not usable;
#             130 and 143 the run was interrupted (SIGINT, SIGTERM).
# Docker: the `orbstack` context unless FI_DOCKER_CONTEXT names another. The script reads no secret and sends nothing outside the machine.
emulate -L zsh
setopt err_return no_unset pipe_fail

readonly SELF=${0:A}
readonly HERE=${SELF:h}
readonly DOCKER_CONTEXT=${FI_DOCKER_CONTEXT:-orbstack}
export DOCKER_CONTEXT

usage() {
  perl -ne 'last if /^emulate/; next if $. == 1; s/^# ?//; print' $SELF >&2
  return 0
}
# die MESSAGE [EXIT-CODE]
die() { print -r -- "run.zsh: $1" >&2; exit ${2:-3} }

dc() { docker compose -f $HERE/compose.yaml "$@" }

need_docker() {
  command -v docker >/dev/null 2>&1 || die "docker is not installed"
  docker context inspect $DOCKER_CONTEXT >/dev/null 2>&1 || die "the Docker context '$DOCKER_CONTEXT' does not exist (set FI_DOCKER_CONTEXT to another one)"
  docker info >/dev/null 2>&1 || die "the Docker engine of the context '$DOCKER_CONTEXT' does not answer"
}

# a player's service names: a and b always, c with --three
typeset -a ENV_SERVICES=(signal web toxiproxy player-a player-b netem-a netem-b)

# $1: the scope of the run; `three` and `all` also need player c and its netem sidecar
stack_up() {
  local -a running need=($ENV_SERVICES)
  [[ ${1:-} == (three|all) ]] && need+=(player-c netem-c)
  running=(${(f)"$(dc --profile three ps --status running --services 2>/dev/null)"})
  local s; for s in $need; do (( ${running[(Ie)$s]} )) || return 1; done
  return 0
}

cmd_up() {
  need_docker
  local -a profile=()
  [[ ${1:-} == --three ]] && { profile=(--profile three); shift; }
  [[ $# -eq 0 ]] || { usage; die "up takes only --three" 2; }
  dc $profile up -d --build --wait || die "the stack did not come up (docker compose logs: run.zsh status)"
  print -r -- "run.zsh: the stack is up"
}

cmd_down() {
  need_docker
  dc --profile three --profile run down --remove-orphans || die "docker compose down failed"
}

# the names of the faults, read from the library so that a typo stops the run before any container work (exit 2)
known_faults() {
  perl -ne "print \"\$1\\n\" if /^    name: '([^']+)'/ || /^  netemOnAll\\('([^']+)'/" $HERE/controller/lib/faults.ts
}

# the names of the AI scenarios, read from lib/ai-seat.ts (one line: AI_SCENARIO_NAMES = ['a', 'b', ...])
known_ai_scenarios() {
  perl -ne 'if (/AI_SCENARIO_NAMES = \[(.*?)\]/) { my $l = $1; print "$_\n" for $l =~ /\x27([^\x27]+)\x27/g }' $HERE/controller/lib/ai-seat.ts
}

# the names of the scenarios of three people, read from lib/mesh.ts (one line: MESH_SCENARIO_NAMES = ['a', 'b', ...] as const)
known_mesh_scenarios() {
  perl -ne 'if (/MESH_SCENARIO_NAMES = \[(.*?)\]/) { my $l = $1; print "$_\n" for $l =~ /\x27([^\x27]+)\x27/g }' $HERE/controller/lib/mesh.ts
}

# $1 scope (smoke, ai, three or all), $2 comma-separated fault names or empty
run_controller() {
  need_docker
  if ! stack_up $1; then
    if [[ $1 == (three|all) ]]; then cmd_up --three; else cmd_up; fi
  fi
  local id; id=$(date -u +%Y%m%dT%H%M%SZ)
  print -r -- "run.zsh: run $id, scope $1${2:+, faults $2}" >&2
  local rc=0
  FI_RUN_ID=$id FI_SCOPE=$1 FI_FAULTS=${2:-} dc run --rm controller || rc=$?
  print -r -- "run.zsh: results in test/fault-injection/results/$id (summary.txt, playwright.json, one JSON file per scenario)" >&2
  case $rc in
    0) return 0 ;;
    130|143) exit $rc ;;
    125|126|127) die "the controller container did not start (exit $rc)" ;;
    *) return 1 ;;
  esac
}

cmd_netem() {
  need_docker
  local p=${1:-}
  [[ $p == (a|b|c) ]] || { usage; die "netem needs a player: a, b or c" 2; }
  shift
  [[ $# -gt 0 ]] || { usage; die "netem needs a command" 2; }
  local -a profile=()
  [[ $p == c ]] && profile=(--profile three)
  dc $profile exec -T netem-$p /fi/netem.zsh "$@"
}

trap 'exit 130' INT
trap 'exit 143' TERM

[[ $# -gt 0 ]] || { usage; exit 2; }
cmd=$1; shift
case $cmd in
  up)       cmd_up "$@" ;;
  down)     cmd_down ;;
  build)    need_docker; dc --profile three --profile run build || die "build failed" ;;
  smoke)    [[ $# -eq 0 ]] || { usage; die "smoke takes no argument" 2; }; run_controller smoke "" ;;
  all)      [[ $# -eq 0 ]] || { usage; die "all takes no argument" 2; }; run_controller all "" ;;
  scenario) [[ $# -gt 0 ]] || { usage; die "scenario needs at least one fault name" 2; }
            local -a known=(${(f)"$(known_faults)"}) n
            for n in "$@"; do (( ${known[(Ie)$n]} )) || die "unknown fault '$n' (known: ${(j:, :)known})" 2; done
            run_controller smoke "${(j:,:)@}" ;;
  ai)       local -a known_ai=(${(f)"$(known_ai_scenarios)"}) n
            (( ${#known_ai} )) || die "could not read the AI scenario names from controller/lib/ai-seat.ts" 2
            for n in "$@"; do (( ${known_ai[(Ie)$n]} )) || die "unknown AI scenario '$n' (known: ${(j:, :)known_ai})" 2; done
            run_controller ai "${(j:,:)@}" ;;
  three)    local -a known_three=(${(f)"$(known_mesh_scenarios)"}) n
            (( ${#known_three} )) || die "could not read the scenario names from controller/lib/mesh.ts" 2
            for n in "$@"; do (( ${known_three[(Ie)$n]} )) || die "unknown scenario of three people '$n' (known: ${(j:, :)known_three})" 2; done
            run_controller three "${(j:,:)@}" ;;
  undo)     [[ $# -eq 0 ]] || { usage; die "undo takes no argument" 2; }; run_controller undo "" ;;
  netem)    cmd_netem "$@" ;;
  status)   need_docker; dc --profile three ps ;;
  -h|--help|help) usage ;;
  *)        usage; die "unknown command '$cmd'" 2 ;;
esac
