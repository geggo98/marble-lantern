#!/bin/zsh
# Test vectors from the start tables of the Dafny model (spec ledger row A12).
#
# Generator command, from the repository root (needs nix; Dafny 4.11.0 from nixpkgs, as docs/verification/online-mesh/README.md says):
#     scripts/online/gen-dafny-start-vectors.zsh [--out FILE]
# which runs, in a scratch copy of the model files:
#     nix shell nixpkgs#dafny -c dafny run --no-verify StartVectors.dfy
#
# Writes web/src/online/game/testing/dafny-start-vectors.json (or FILE): one JSON document, one vector per line. The driver
# docs/verification/online-mesh/StartVectors.dfy enumerates the nodes of one side of a game of three people (phase, and per link the
# flags "first HELLO passed", "LINKED sent", "LINKED arrived") and prints what the tables of Start.dfy (rule set FixedStart) decide:
# start, send LINKED, the start deadline, and the effect of a LINKED, CANCEL or END of each co-player. The file
# web/src/online/game/mesh-start.test.ts feeds every vector to mesh-start.ts. The output is deterministic: a second run gives the same
# bytes. The "generator" field holds the Dafny version and the sha256 of the three model files the driver reads.
#
# Origin: ledger row A12 of docs/verification/online-mesh/LEDGER.md; the same method as scripts/online/gen-dafny-vectors.zsh.
# Why a scratch copy: `dafny run` writes StartVectors.cs, StartVectors.dll and obj/ next to its input file.
# Limits: a case count of 0 or an unparsable document is an error, never an empty success.
# Exit codes: 0 written, 1 the run or a check failed (nothing is written), 2 wrong call.

emulate -L zsh
setopt err_return pipe_fail no_unset

local out_rel=web/src/online/game/testing/dafny-start-vectors.json
local root=${0:A:h:h:h}
local model=$root/docs/verification/online-mesh
local out=$root/$out_rel

case ${1-} in
  '') ;;
  --out) [[ -n ${2-} ]] || { print -u2 "usage: $0 [--out FILE]"; exit 2 }; out=${2:A} ;;
  *) print -u2 "usage: $0 [--out FILE]"; exit 2 ;;
esac

local tmp
tmp=$(mktemp -d "${TMPDIR:-/tmp}/dafny-start-vectors.XXXXXX")
trap 'rm -rf "$tmp"' EXIT

local f
for f in StartVectors.dfy Start.dfy Rules.dfy; do cp -- $model/$f $tmp/$f; done

local version sha
version=$(nix shell nixpkgs#dafny -c dafny --version | perl -ne 'print $1 if /^(\d+\.\d+\.\d+)/')
[[ -n $version ]] || { print -u2 "error: no Dafny version"; exit 1 }
sha=$(cd $model && cat StartVectors.dfy Start.dfy Rules.dfy | shasum -a 256 | perl -ne 'print $1 if /^([0-9a-f]{64})/')

print -u2 "dafny $version: running StartVectors.dfy"
( cd $tmp && nix shell nixpkgs#dafny -c dafny run --no-verify StartVectors.dfy > run.out )

# The run prints a note ("Dafny program verifier did not attempt verification") before the document.
perl -0777 -ne 'print $1 if /(\{"schema".*\}\n)\z/s' $tmp/run.out > $tmp/doc.json
perl -0pi -e 's/^\{"schema":"dafny-start-vectors-v1",/{"schema":"dafny-start-vectors-v1","generator":{"script":"scripts\/online\/gen-dafny-start-vectors.zsh","dafny":"'$version'","inputsSha256":"'$sha'"},/' $tmp/doc.json

# Check: the document parses, the count of vectors is not 0, and every id is unique.
local counts
counts=$(perl -MJSON::PP -0777 -e '
  my $d = decode_json(<STDIN>); my %ids; my $n = 0;
  for my $v (@{ $d->{vectors} }) { $n++; $ids{ $v->{id} }++ }
  die "no vectors\n" if $n == 0; die "duplicate ids\n" if keys(%ids) != $n;
  print "$n vectors\n";' < $tmp/doc.json)
print -u2 $counts

mkdir -p -- ${out:h}
cp -- $tmp/doc.json $out.tmp.$$ && mv -- $out.tmp.$$ $out
print -u2 "wrote $out"
