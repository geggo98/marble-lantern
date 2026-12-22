#!/bin/zsh
# Traces of the pairing abort from the Dafny model (ledger row B9 of docs/verification/online-pairing/LEDGER.md).
#
# Generator command, from the repository root (needs nix; Dafny 4.11.0 from nixpkgs, as docs/verification/online-pairing/README.md says):
#     scripts/online/gen-dafny-pairing-traces.zsh [--out FILE]
# which runs, in a scratch copy of the model files:
#     nix shell nixpkgs#dafny -c dafny run --no-verify PairingTraces.dfy
#
# Writes web/src/online/contacts/testing/dafny-pairing-traces.json (or FILE): one JSON document, one trace per line. The driver
# docs/verification/online-pairing/PairingTraces.dfy enumerates every interleaving of the four bounded abort scenarios of its header
# (the user's cancel, optionally a peer's cancel and the deadline, 0 to 2 observer steps, a delete that succeeds or fails; a pass
# that waits inside `w.auth()` and then writes or loses the consent), runs each through PairingAbort.dfy under Code (the current
# code), Mid (commit 77ae02a) and Old (before it) and prints what each observer step must see. The file
# web/src/online/contacts/dafny-pairing-traces.test.ts replays every trace against the real runner. The output is deterministic:
# a second run gives the same bytes. The "generator" field holds the Dafny version and the sha256 of the two model files the driver reads.
#
# Origin: ledger row B9; copied from scripts/online/gen-dafny-vectors.zsh (same steps, other files).
# Why a scratch copy: `dafny run` writes PairingTraces.cs, a .dll and obj/ next to its input file.
# Limits: only as strong as the model (no time, one entry); a trace count of 0 or an unparsable document is an error, never an
# empty success. Exit codes: 0 written, 1 the run or a check failed (nothing is written), 2 wrong call.

emulate -L zsh
setopt err_return pipe_fail no_unset

local out_rel=web/src/online/contacts/testing/dafny-pairing-traces.json
local root=${0:A:h:h:h}
local model=$root/docs/verification/online-pairing
local out=$root/$out_rel

case ${1-} in
  '') ;;
  --out) [[ -n ${2-} ]] || { print -u2 "usage: $0 [--out FILE]"; exit 2 }; out=${2:A} ;;
  *) print -u2 "usage: $0 [--out FILE]"; exit 2 ;;
esac

local tmp
tmp=$(mktemp -d "${TMPDIR:-/tmp}/dafny-pairing-traces.XXXXXX")
trap 'rm -rf "$tmp"' EXIT

local f
for f in PairingTraces.dfy PairingAbort.dfy; do cp -- $model/$f $tmp/$f; done

local version sha
version=$(nix shell nixpkgs#dafny -c dafny --version | perl -ne 'print $1 if /^(\d+\.\d+\.\d+)/')
[[ -n $version ]] || { print -u2 "error: no Dafny version"; exit 1 }
sha=$(cd $model && cat PairingTraces.dfy PairingAbort.dfy | shasum -a 256 | perl -ne 'print $1 if /^([0-9a-f]{64})/')

print -u2 "dafny $version: running PairingTraces.dfy"
( cd $tmp && nix shell nixpkgs#dafny -c dafny run --no-verify PairingTraces.dfy > run.out )

# The run prints a note ("Dafny program verifier did not attempt verification") before the document.
perl -0777 -ne 'print $1 if /(\{"schema".*\}\n)\z/s' $tmp/run.out > $tmp/doc.json
perl -0pi -e 's/^\{"schema":"dafny-pairing-traces-v3",/{"schema":"dafny-pairing-traces-v3","generator":{"script":"scripts\/online\/gen-dafny-pairing-traces.zsh","dafny":"'$version'","inputsSha256":"'$sha'"},/' $tmp/doc.json

# Check: the document parses, the ids are 0..n-1, and n is not 0.
local counts
counts=$(perl -MJSON::PP -0777 -e '
  my $d = decode_json(<STDIN>); my $n = 0;
  for my $t (@{ $d->{traces} }) { die "id $t->{id} at position $n\n" if $t->{id} != $n; $n++ }
  die "no traces\n" if $n == 0; die "no generator field\n" unless $d->{generator}{inputsSha256};
  print "$n traces\n";' < $tmp/doc.json)
print -u2 $counts

mkdir -p -- ${out:h}
cp -- $tmp/doc.json $out.tmp.$$ && mv -- $out.tmp.$$ $out
print -u2 "wrote $out"
