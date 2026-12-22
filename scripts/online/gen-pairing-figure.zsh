#!/bin/zsh
# The data of the pitfall figure of the Info part (figure 8.2), cut from the traces of the Dafny model of the pairing abort.
#
# Generator command, from the repository root (needs the devenv shell for node and npx):
#     devenv shell -- scripts/online/gen-pairing-figure.zsh
#
# Reads web/src/online/contacts/testing/dafny-pairing-traces.json and writes web/src/about/data/pairing-abort.json: ten cases (the delete
# succeeds or fails, the observer reads the view after 0 to 4 of the four steps of an abort), each with the id of a model trace and what
# the observer reads under the code before commit 77ae02a, as of it, and now. It runs PAIRING_FIGURE_WRITE=1 npx vitest run
# src/online/contacts/pairing-figure.test.ts; the same test file, run without the variable, fails when the committed file and the traces
# differ. To renew the traces first, run scripts/online/gen-dafny-pairing-traces.zsh (needs nix). The output is deterministic.
#
# Origin: the task of 2026-12-22 (the figure "proved, and still wrong" must follow the model, not a hand-copied table).
# Limits: it cuts what the traces file holds; whether that file is the model's output is the freshness test of the oracle
# (web/src/online/contacts/dafny-pairing-traces.test.ts). Review the diff of the output before you commit it: it is what the figure shows.
# Exit codes: 0 written, 1 the run or a check failed, 2 wrong call.

emulate -L zsh
setopt err_return pipe_fail no_unset

[[ $# -eq 0 ]] || { print -u2 "usage: $0"; exit 2 }
local root=${0:A:h:h:h}
cd $root/web
PAIRING_FIGURE_WRITE=1 npx vitest run src/online/contacts/pairing-figure.test.ts || exit 1
print -u2 "written: web/src/about/data/pairing-abort.json ($(wc -c < src/about/data/pairing-abort.json | tr -d ' ') bytes)"
