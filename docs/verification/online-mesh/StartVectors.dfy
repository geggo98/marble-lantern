// StartVectors.dfy: test vectors from the decision tables of Start.dfy (ledger row A12).
//
// This file is a driver, not part of the proofs. It ENUMERATES the nodes of one side of a game of three people (the phase, the
// three flags per link: "first HELLO passed", "LINKED sent", "LINKED arrived") and asks the tables of Start.dfy for each node:
// may this side start, may it send LINKED, does the start deadline fire, and what does a LINKED, a CANCEL or an END of each
// co-player do to it. It prints one JSON line per case. The vectors are the oracle of web/src/online/game/mesh-start.test.ts.
//
// Run (see scripts/online/gen-dafny-start-vectors.zsh for the whole command):
//   nix shell nixpkgs#dafny -c dafny run --no-verify StartVectors.dfy
// Verify (with the other files, as README.md says): `dafny verify *.dfy`. The tables are proved to be the steps of the model
// (`TablesDecideSteps`, `TableDecidesSendLinked`, `RecvIsTable` in Start.dfy), so a vector is a step of the model.
//
// Rule set: `FixedStart`: LINKED rule, the deadline condition "has sent LINKED on no link", and a CANCEL that ends a started game
// (finding F4 of the spec, "Invitation with two guests", rule 9).
//
// Origin: ledger row A12 of LEDGER.md; the same method as Vectors.dfy for Node.dfy.
// Limits: one node, not a run: the vectors say what one decision does in one state, not which states a run reaches.
// The flags are enumerated freely, also in combinations that no run reaches (for example `got` without `hello`); the tables
// are total, so the oracle test checks them there too.

include "Start.dfy"

module StartVectors {
  import opened Rules
  import opened Start

  function Digit(d: nat): string requires d < 10 { [('0' as int + d) as char] }
  function Itos(n: nat): string decreases n { if n < 10 then Digit(n) else Itos(n / 10) + Digit(n % 10) }
  function JBool(b: bool): string { if b then "true" else "false" }
  function JStr(s: string): string { "\"" + s + "\"" }
  // Three flags as one string of 0 and 1, index 0 first: [false,true,true] is "011".
  function JBools(bs: seq<bool>): string requires |bs| == 3 { "\"" + (if bs[0] then "1" else "0") + (if bs[1] then "1" else "0") + (if bs[2] then "1" else "0") + "\"" }

  function PhName(p: Ph): string {
    match p
    case Starting => "starting"
    case Started => "started"
    case NotStarted => "not-started"
    case Over => "over"
    case Lost => "lost"
  }

  function SigName(s: Sig): string {
    match s
    case Linked => "linked"
    case Cancel => "cancel"
    case End => "end"
  }

  const Phases: seq<Ph> := [Starting, Started, NotStarted, Over, Lost]
  const Sigs: seq<Sig> := [Linked, Cancel, End]

  // The flag vectors of a node of side `x`: the entry of `x` itself is false (the own index is unused); the two others vary.
  function Flags(x: Side, a: bool, b: bool): seq<bool> requires x < 3 {
    if x == 0 then [false, a, b] else if x == 1 then [a, false, b] else [a, b, false]
  }

  function NodeText(x: Side, n: SN): string requires x < 3 && NShape(n) {
    "\"x\":" + Itos(x) + ",\"ph\":" + JStr(PhName(n.ph)) + ",\"hello\":" + JBools(n.hello) + ",\"sent\":" + JBools(n.sent) + ",\"got\":" + JBools(n.got)
  }

  function ResText(n: SN): string requires NShape(n) { "{\"ph\":" + JStr(PhName(n.ph)) + ",\"got\":" + JBools(n.got) + "}" }

  method Main() {
    var r := FixedStart;
    var id := 0;
    var first := true;
    print "{\"schema\":\"dafny-start-vectors-v1\",\"rules\":\"FixedStart\",\"vectors\":[\n";
    for xi := 0 to 3 {
      for pi := 0 to |Phases| {
        for hi := 0 to 4 {
          for si := 0 to 4 {
            for gi := 0 to 4 {
              var n := SN(Phases[pi], Phases[pi] == Started || Phases[pi] == Over,
                          Flags(xi, hi % 2 == 1, hi / 2 == 1), Flags(xi, si % 2 == 1, si / 2 == 1), Flags(xi, gi % 2 == 1, gi / 2 == 1));
              expect NShape(n), "driver built a node outside the shape";
              var nt := NodeText(xi, n);
              var line := "{\"id\":" + Itos(id) + "," + nt + ",\"op\":\"start\",\"res\":" + JBool(CanStart(r, n, xi)) + "}";
              print (if first then "" else ",\n"), line; id := id + 1; first := false;
              line := "{\"id\":" + Itos(id) + "," + nt + ",\"op\":\"send-linked\",\"res\":" + JBool(CanSendLinked(n, xi)) + "}";
              print ",\n", line; id := id + 1;
              line := "{\"id\":" + Itos(id) + "," + nt + ",\"op\":\"deadline\",\"res\":" + JBool(CanDeadline(r, n, xi)) + "}";
              print ",\n", line; id := id + 1;
              for fi := 1 to 3 {
                var from := (xi + fi) % 3;
                for gi2 := 0 to |Sigs| {
                  var after := OnRecv(r, n, from, Sigs[gi2]);
                  line := "{\"id\":" + Itos(id) + "," + nt + ",\"op\":\"recv\",\"from\":" + Itos(from) + ",\"sig\":" + JStr(SigName(Sigs[gi2])) + ",\"res\":" + ResText(after) + "}";
                  print ",\n", line; id := id + 1;
                }
              }
            }
          }
        }
      }
    }
    print "\n]}\n";
  }
}
