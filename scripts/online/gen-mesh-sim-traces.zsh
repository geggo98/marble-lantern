#!/bin/zsh
# The traces of the mesh simulator of the Info part, recorded from the real game code.
#
# Generator command, from the repository root (needs the devenv shell for node and npx):
#     devenv shell -- scripts/online/gen-mesh-sim-traces.zsh
#
# Writes web/src/about/data/mesh-sim.json: eight scenarios of a game of three people, each a list of steps with the state of every side
# after the step. The generator web/src/online/game/testing/mesh-sim-trace.ts runs three real instances of the online game on the rig of
# the mesh tests; it needs vitest, because that rig does. The same test file, run without MESH_SIM_WRITE, fails when the committed file
# and the game code differ. The output is deterministic: a second run gives the same bytes.
#
# Origin: the task of 2026-12-21 (the mesh simulator of the in-app documentation must follow the real code).
# Limits: a failed scenario check stops the run with exit code 1 and the file stays as it was, or holds the last good scenarios; review
# the diff of the file before you commit it, because it is what the figure shows.
# Exit codes: 0 written, 1 the run or a check failed, 2 wrong call.

emulate -L zsh
setopt err_return pipe_fail no_unset

[[ $# -eq 0 ]] || { print -u2 "usage: $0"; exit 2 }
local root=${0:A:h:h:h}
cd $root/web
MESH_SIM_WRITE=1 npx vitest run src/online/game/mesh-sim-trace.test.ts || exit 1
print -u2 "written: web/src/about/data/mesh-sim.json ($(wc -c < src/about/data/mesh-sim.json | tr -d ' ') bytes)"
