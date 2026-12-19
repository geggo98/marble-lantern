package sternhalma.engine;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

import sternhalma.engine.RuleSet.JumpRule;
import sternhalma.engine.RuleSet.Ranking;

/**
 * Tests of {@link HopGain}. Requirement (definition in the class comment): G(s) = the largest
 * {@code distance(s, from) - distance(s, to)} over all legal moves of seat s as if it were s's turn, floored at 0, a whole
 * hop chain being one move. The expected values are derived by hand from the board geometry (axial cells (q, r); player 0
 * goes down towards r = 5..8, a free step down shortens the distance by 1, a hop over an adjacent piece by 2), never from
 * the output of the code under test. The derivations are the same as in cpp/tests/hop_gain_test.cpp.
 */
class HopGainTest {

    private static Position of(RuleSet rules, int[][] pieces /* player, q, r */) {
        Position p = Position.empty(rules);
        for (int[] piece : pieces) {
            p.put(piece[0], piece[1], piece[2]);
        }
        return p;
    }

    private static RuleSet rules(int players, JumpRule jump) {
        return RuleSet.defaults(players).withJumpRule(jump);
    }

    /** Requirement: a lone piece in the centre needs 5 steps, a step leaves 4: G = 1 for its seat, the opponent has no piece. */
    @Test
    void aLonePieceGainsOneWithAStep() {
        assertArrayEquals(new int[] {1, 0, 0}, HopGain.gains(of(rules(2, JumpRule.ADJACENT), new int[][] {{0, 0, 0}})));
    }

    /**
     * Requirement: a whole hop chain is one move, its gain the sum of its hops. Player 0 at (0,0) with own pieces at
     * (-1,1) and (-3,3): hop to (-2,2) (distance 5 to 3), second hop to (-4,4) (distance 1): gain 4, not 2.
     */
    @Test
    void aHopChainCountsAsOneMove() {
        Position p = of(rules(2, JumpRule.ADJACENT), new int[][] {{0, 0, 0}, {0, -1, 1}, {0, -3, 3}});
        assertEquals(4, HopGain.gains(p)[0]);
    }

    /** Requirement: the long hop is covered. One long hop over (-2,2) lands on (-4,4): gain 4; the adjacent rule has only steps: 1. */
    @Test
    void theLongHopGainsMoreThanTheAdjacentRuleOnTheSamePosition() {
        int[][] pieces = {{0, 0, 0}, {0, -2, 2}};
        assertEquals(4, HopGain.gains(of(rules(2, JumpRule.LONG), pieces))[0]);
        assertEquals(1, HopGain.gains(of(rules(2, JumpRule.ADJACENT), pieces))[0]);
    }

    /** Requirement: a seat that is not to move is measured as if it were its turn (player 0 is to move, only player 1 has a piece). */
    @Test
    void aSeatThatIsNotToMoveIsMeasuredToo() {
        Position p = of(rules(2, JumpRule.ADJACENT), new int[][] {{1, 0, 0}});
        assertEquals(0, p.sideToMove());
        assertArrayEquals(new int[] {0, 1, 0}, HopGain.gains(p));
    }

    /** Requirement: three players, every seat: the board is rotated by 120 degrees, a lone piece in the centre gains 1. */
    @Test
    void threePlayersEachSeatOfALonePieceGainsOne() {
        for (int seat = 0; seat < 3; seat++) {
            int[] expected = new int[3];
            expected[seat] = 1;
            assertArrayEquals(expected, HopGain.gains(of(RuleSet.defaults(3), new int[][] {{seat, 0, 0}})));
        }
    }

    /** Requirement: every start position gains 2 for every seat (a piece of the second row hops over a front piece), also 5 rows and long hop. */
    @Test
    void startPositionsGainTwoForEverySeat() {
        assertArrayEquals(new int[] {2, 2, 0}, HopGain.gains(Position.initial(RuleSet.defaults(2))));
        assertArrayEquals(new int[] {2, 2, 2}, HopGain.gains(Position.initial(RuleSet.defaults(3))));
        assertArrayEquals(new int[] {2, 2, 0},
                HopGain.gains(Position.initial(RuleSet.defaults(2, RuleSet.TriangleRows.FIVE))));
        assertArrayEquals(new int[] {2, 2, 0}, HopGain.gains(Position.initial(rules(2, JumpRule.LONG))));
    }

    /** Requirement: a finished seat has no turn and gets 0 although its piece could step (full ranking, three players). */
    @Test
    void aFinishedSeatGetsZero() {
        RuleSet full = RuleSet.defaults(3).withRanking(Ranking.FULL_RANKING);
        Position p = of(full, new int[][] {{0, 0, -2}, {1, 0, 0}});
        p.finish(1);
        assertArrayEquals(new int[] {1, 0, 0}, HopGain.gains(p));
    }

    /**
     * Requirement: the position after a move. Player 0 at (0,1), player 1 at (0,2): both can hop over the other (gain 2 each);
     * with player 0 at (1,1) they are still neighbours (2 and 2); with player 0 at (-1,2) they stand side by side and only step (1 and 1).
     */
    @Test
    void thePositionAfterAMoveIsMeasured() {
        RuleSet rules = rules(2, JumpRule.ADJACENT);
        assertArrayEquals(new int[] {2, 2, 0}, HopGain.gains(of(rules, new int[][] {{0, 0, 1}, {1, 0, 2}})));
        assertArrayEquals(new int[] {2, 2, 0}, HopGain.gains(of(rules, new int[][] {{0, 1, 1}, {1, 0, 2}})));
        assertArrayEquals(new int[] {1, 1, 0}, HopGain.gains(of(rules, new int[][] {{0, -1, 2}, {1, 0, 2}})));
        Position p = of(rules, new int[][] {{0, 0, 1}, {1, 0, 2}});
        p.make(Move.of(Geometry.id(0, 1), Geometry.id(1, 1)));
        assertArrayEquals(new int[] {2, 2, 0}, HopGain.gains(p));
    }

    /** Requirement: the measurement leaves the position as it was (hash, ply, side to move). */
    @Test
    void theMeasuredPositionIsUnchanged() {
        Position p = Position.initial(RuleSet.defaults(2));
        p.make(p.legalMoves()[0]);
        long hash = p.hash();
        HopGain.gains(p);
        assertEquals(hash, p.hash());
        assertEquals(1, p.ply());
        assertEquals(1, p.sideToMove());
    }

    /** Requirement: for the seat to move the scratch route agrees with the real generator, along a game. */
    @Test
    void theSeatToMoveAgreesWithTheDirectGenerator() {
        Position p = Position.initial(RuleSet.defaults(2));
        for (int ply = 0; ply < 12; ply++) {
            int[] moves = p.legalMoves();
            int seat = p.sideToMove();
            int best = 0;
            for (int m : moves) {
                best = Math.max(best, p.layout().distance(seat, Move.from(m)) - p.layout().distance(seat, Move.to(m)));
            }
            assertEquals(best, HopGain.gains(p)[seat]);
            p.make(moves[ply * 7 % moves.length]);
        }
    }
}
