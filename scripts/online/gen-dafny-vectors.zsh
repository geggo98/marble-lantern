#!/bin/zsh
# Test vectors from the decision tables of the Dafny model (spec ledger row A12).
#
# Generator command, from the repository root (needs nix; Dafny 4.11.0 from nixpkgs, as docs/verification/online-mesh/README.md says):
#     scripts/online/gen-dafny-vectors.zsh [--out FILE]
# which runs, in a scratch copy of the model files:
#     nix shell nixpkgs#dafny -c dafny run --no-verify Vectors.dfy
#
# Writes web/src/online/game/testing/dafny-vectors.json (or FILE): one JSON document, one vector per line, and next to it, with the program argument
# `mesh`, dafny-mesh-vectors.json (the six ordered pairs of sides of `FixedRules(Mesh)`; with `--out FILE` it is FILE with `-mesh` before `.json`). The driver
# docs/verification/online-mesh/Vectors.dfy enumerates small states of one link end exhaustively (plies 0..4, both turn owners,
# held move absent or present, ack queue of up to two plies, histories of up to three entries), sends each state one message
# through `Receive` of Node.dfy with the rule set `FixedRules(TwoPlayers)` and prints state, message and verdict. The file
# web/src/online/game/dafny-oracle.test.ts feeds every vector to match.ts. The output is deterministic: a second run gives the
# same bytes. The "generator" field holds the Dafny version and the sha256 of the three model files the driver reads.
#
# Origin: ledger row A12 of docs/verification/online-mesh/LEDGER.md; style after scripts/online/gen-protocol-vectors.py.
# Why a scratch copy: `dafny run` writes Vectors.cs, Vectors.dll and obj/ next to its input file.
# Limits: only as strong as the model (no board rules, no time); a case count of 0 or an unparsable document is an error, never
# an empty success. Exit codes: 0 written, 1 the run or a check failed (nothing is written), 2 wrong call.

emulate -L zsh
setopt err_return pipe_fail no_unset

local out_rel=web/src/online/game/testing/dafny-vectors.json
local root=${0:A:h:h:h}
local model=$root/docs/verification/online-mesh
local out=$root/$out_rel

case ${1-} in
  '') ;;
  --out) [[ -n ${2-} ]] || { print -u2 "usage: $0 [--out FILE]"; exit 2 }; out=${2:A} ;;
  *) print -u2 "usage: $0 [--out FILE]"; exit 2 ;;
esac

local tmp
tmp=$(mktemp -d "${TMPDIR:-/tmp}/dafny-vectors.XXXXXX")
trap 'rm -rf "$tmp"' EXIT

local f
for f in Vectors.dfy Node.dfy Rules.dfy; do cp -- $model/$f $tmp/$f; done

local version sha
version=$(nix shell nixpkgs#dafny -c dafny --version | perl -ne 'print $1 if /^(\d+\.\d+\.\d+)/')
[[ -n $version ]] || { print -u2 "error: no Dafny version"; exit 1 }
sha=$(cd $model && cat Vectors.dfy Node.dfy Rules.dfy | shasum -a 256 | perl -ne 'print $1 if /^([0-9a-f]{64})/')

# One document for each argument list: none (two players, the AI seat) and `mesh` (three sides).
local mesh_flag target counts
for mesh_flag in '' mesh; do
  target=$out
  [[ -n $mesh_flag ]] && target=${out:r}-mesh.${out:e}
  print -u2 "dafny $version: running Vectors.dfy $mesh_flag"
  ( cd $tmp && nix shell nixpkgs#dafny -c dafny run --no-verify Vectors.dfy $mesh_flag > run.out )

  # The run prints a note ("Dafny program verifier did not attempt verification") before the document.
  perl -0777 -ne 'print $1 if /(\{"schema".*\}\n)\z/s' $tmp/run.out > $tmp/doc.json
  perl -0pi -e 's/^\{"schema":"dafny-node-vectors-v1",/{"schema":"dafny-node-vectors-v1","generator":{"script":"scripts\/online\/gen-dafny-vectors.zsh","dafny":"'$version'","inputsSha256":"'$sha'"},/' $tmp/doc.json

  # Check: the document parses, and the count of vectors is the count of "id" fields, and is not 0.
  counts=$(perl -MJSON::PP -0777 -e '
    my $d = decode_json(<STDIN>); my $n = 0; my %ids;
    for my $g (@{ $d->{groups} }) { for my $v (@{ $g->{vectors} }) { $n++; $ids{ $v->{id} }++ } }
    die "no vectors\n" if $n == 0; die "duplicate ids\n" if keys(%ids) != $n;
    print "$n vectors in ", scalar(@{ $d->{groups} }), " group(s)\n";' < $tmp/doc.json)
  print -u2 $counts

  mkdir -p -- ${target:h}
  cp -- $tmp/doc.json $target.tmp.$$ && mv -- $target.tmp.$$ $target
  print -u2 "wrote $target"
done
