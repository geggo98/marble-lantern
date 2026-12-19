package sternhalma.web;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;
import sternhalma.engine.Position;
import sternhalma.engine.RuleSet;

/**
 * The hop-gain entry point of the facade ({@link WebCore#hopGains}, {@link Web#hopGains}); the value itself is tested in
 * sternhalma.engine.HopGainTest. Needs no race table: a static measurement.
 */
class WebHopGainTest {
    private static final RuleSet.JumpRule ADJ = RuleSet.JumpRule.ADJACENT;
    private static final RuleSet.Ranking FIRST = RuleSet.Ranking.FIRST_WINNER_ONLY;
    private static final RuleSet.ForeignCamps CLOSED = RuleSet.ForeignCamps.CLOSED;
    private static final RuleSet.TriangleRows FOUR = RuleSet.TriangleRows.FOUR;

    /**
     * Requirement: the report of a start position. Every seat starts with G = 2 (a piece of the second row hops over a
     * front piece); the moves are all legal moves in legal order (from the engine, an independent source); a move of
     * player 0 does not touch the start house of the others, so after every move the other seats still have G = 2.
     */
    @Test
    void theStartPositionOfTwoAndThreePlayers() {
        for (int players : new int[] {2, 3}) {
            WebCore.HopGains g = new WebCore().hopGains(new int[0], null, ADJ, players, FIRST, CLOSED, FOUR);
            int[] legal = Position.initial(RuleSet.defaults(players)).legalMoves();
            assertArrayEquals(legal, g.moves());
            assertArrayEquals(new int[] {2, 2, players == 3 ? 2 : 0}, g.before());
            assertEquals(legal.length, g.after().length);
            for (int[] a : g.after()) {
                assertEquals(2, a[1]);
                assertEquals(players == 3 ? 2 : 0, a[2]);
            }
        }
    }

    /** Requirement: a list of moves is measured in the order given; an illegal move is {@code illegal-move}. */
    @Test
    void aMoveListAndTheErrors() {
        WebCore core = new WebCore();
        int[] legal = Position.initial(RuleSet.defaults(2)).legalMoves();
        WebCore.HopGains g = core.hopGains(new int[0], new int[] {legal[2], legal[0]}, ADJ, 2, FIRST, CLOSED, FOUR);
        assertArrayEquals(new int[] {legal[2], legal[0]}, g.moves());
        assertEquals(2, g.after().length);
        WebFailure f = assertThrows(WebFailure.class,
                () -> core.hopGains(new int[0], new int[] {0x7f7f}, ADJ, 2, FIRST, CLOSED, FOUR));
        assertEquals("illegal-move", f.code());
        WebFailure h = assertThrows(WebFailure.class,
                () -> core.hopGains(new int[] {0x7f7f}, null, ADJ, 2, FIRST, CLOSED, FOUR));
        assertEquals("illegal-history", h.code());
    }

    /**
     * Requirement: the wire format {@code ok <moves> <before> <after>}: comma separated lists, three integers per move
     * in {@code after}, and an error is {@code error <code> <text>}.
     */
    @Test
    void theWireFormat() {
        String reply = Web.hopGains("", "", "adjacent", "2", "first", "closed", "4");
        String[] parts = reply.split(" ");
        assertEquals("ok", parts[0], reply);
        assertEquals(4, parts.length, reply);
        int moves = parts[1].split(",").length;
        assertEquals("2,2,0", parts[2]);
        assertEquals(moves * 3, parts[3].split(",").length);
        assertTrue(Web.hopGains("", "32639", "adjacent", "2", "first", "closed", "4").startsWith("error illegal-move "));
    }
}
