package sternhalma.engine;

/**
 * The hop gain of a seat: a static, search-free measurement of a position (C++: {@code hop_gains} in {@code hop_gain.hpp}).
 * For a seat s, G(s) is the largest value of {@code Layout.distance(s, from) - Layout.distance(s, to)} over all legal
 * moves (from, to) of seat s, as if it were s's turn; floored at 0 and not capped. A move is one (from, to) pair, so a
 * whole hop chain counts as one move. The real move generator is used, so every variant is covered (adjacent or long
 * hop, 4 or 5 rows, 2 or 3 players, foreign corners).
 *
 * <p>This is a measurement for the concessions to weak players (web/src/concessions/); it makes no game decision and
 * the search and the evaluation never call it.
 */
public final class HopGain {
    /** The length of the result: the most seats of any game. */
    public static final int SEATS = 3;

    private HopGain() {
    }

    /**
     * G(s) for the seats 0, 1, 2 of {@code position}; entries of seats that do not exist are 0. A seat that has finished
     * (full ranking) has no turn and gets 0. The seat that is to move is measured like any other. The position is not
     * changed: the pieces and the finished players are copied into a scratch position, which is the only way to give
     * another seat the turn ({@link Position#setSideToMove} works before the first move only).
     */
    public static int[] gains(Position position) {
        int players = position.rules().players();
        Position scratch = Position.empty(position.rules());
        for (int p = 0; p < players; p++) {
            for (int cell : position.pieces(p)) {
                scratch.put(p, cell);
            }
        }
        // The same finished players in the same order, so that the generator sees the same goals as blocked or free.
        for (int p : position.finishers()) {
            scratch.finish(p);
        }
        int[] gains = new int[SEATS];
        int[] moves = new int[Position.MAX_MOVES];
        Layout layout = scratch.layout();
        for (int seat = 0; seat < players; seat++) {
            if (position.isFinished(seat)) {
                continue;
            }
            scratch.setSideToMove(seat);
            int n = scratch.generate(moves);
            int best = 0;
            for (int i = 0; i < n; i++) {
                int gain = layout.distance(seat, Move.from(moves[i])) - layout.distance(seat, Move.to(moves[i]));
                if (gain > best) {
                    best = gain;
                }
            }
            gains[seat] = best;
        }
        return gains;
    }
}
