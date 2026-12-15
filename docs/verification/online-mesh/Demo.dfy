// Demo.dfy: a small executable run of the tables of Node.dfy, with `expect` checks.
//
// Two sides of a game of two players exchange HELLO/SYNC, ACK, one MOVE, its ACK and a copy of
// the MOVE over two in-memory queues. The board rule of the demo is "a move is legal when it
// differs from the move before it"; the proofs do not use it.
// Run: dafny run Demo.dfy

include "Node.dfy"

module Demo {
  import opened Rules
  import opened Node

  function DemoLegal(): (seq<Move>, Move) -> bool {
    (h: seq<Move>, m: Move) => |h| == 0 || h[|h| - 1] != m
  }

  method Main() {
    var cfg := Config(TwoPlayers, [0, 1], -1, 0, DemoLegal());
    var r := FixedRules(TwoPlayers);
    expect WF(cfg);

    // both sides open the session: HELLO and SYNC
    var ha: Hist := []; var hb: Hist := [];
    var oa := Open(ha); var ea := oa.0;
    var ob := Open(hb); var eb := ob.0;
    var toB: seq<Msg> := oa.1; var toA: seq<Msg> := ob.1;

    // each side merges the peer's SYNC and acknowledges it
    expect |toA| == 1 && |toB| == 1;
    var ra := Receive(cfg, r, 0, 1, ha, ea, toA[0]);
    expect ra.bad.None? && ra.out == [Ack(0)];
    ha, ea, toA, toB := ra.hist, ra.e, [], toB + ra.out;
    var rb := Receive(cfg, r, 1, 0, hb, eb, toB[0]);
    expect rb.bad.None? && rb.out == [Ack(0)];
    hb, eb, toB, toA := rb.hist, rb.e, toB[1..], toA + rb.out;

    // each side reads the peer's ACK: both links play
    expect |toA| == 1 && |toB| == 1;
    ra := Receive(cfg, r, 0, 1, ha, ea, toA[0]);
    ea, toA := ra.e, [];
    rb := Receive(cfg, r, 1, 0, hb, eb, toB[0]);
    eb, toB := rb.e, [];
    expect ea.phase == Playing && eb.phase == Playing;
    print "both links play\n";

    // side 0 moves at ply 0 with the level `targets`
    var mv := Entry(513, 1);
    expect MayMove(ea) && OwnerOf(cfg, |ha|) == 0 && EntryOk(cfg, ha, mv);
    var sent := AfterLocal(ea, |ha|, mv);
    ha, ea, toB := ha + [mv], sent.0, sent.1;
    expect ea.ackQ == [0];

    // side 1 applies it and acknowledges; a copy of the MOVE gets the same ACK and changes nothing
    expect |toB| == 1;
    rb := Receive(cfg, r, 1, 0, hb, eb, toB[0]);
    expect rb.bad.None? && rb.hist == [mv] && rb.out == [Ack(1)];
    var again := Receive(cfg, r, 1, 0, rb.hist, rb.e, toB[0]);
    expect again.bad.None? && again.hist == rb.hist && again.e == rb.e && again.out == [Ack(1)];
    hb, eb := rb.hist, rb.e;
    print "move applied once, copy acknowledged again: ", hb, "\n";

    // side 0 reads the ACK and its copy
    ra := Receive(cfg, r, 0, 1, ha, ea, Ack(1));
    expect ra.bad.None? && ra.e.ackQ == [] && ra.e.hiAck == 1;
    var ra2 := Receive(cfg, r, 0, 1, ra.hist, ra.e, Ack(1));
    expect ra2.bad.None? && ra2.e == ra.e;
    print "ACK queue empty, copy of the ACK ignored\n";

    // the same move with another level at the same ply is a conflict
    var forged := Receive(cfg, r, 1, 0, hb, eb, MoveMsg(0, Entry(513, 0)));
    expect forged.bad == Some(Conflict);
    print "same ply, other level: ", forged.bad, "\n";
  }
}
