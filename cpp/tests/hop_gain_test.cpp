// Tests of sh::hop_gains (src/engine/hop_gain.hpp), the static hop-gain measurement. Requirement under test (definition in hop_gain.hpp):
// G(s) = the largest Layout::distance(s, from) - Layout::distance(s, to) over all legal moves of seat s as if it were s's turn, floored at 0,
// a whole hop chain being one move.
// The expected values are derived by hand from the board geometry (axial cells (q, r); player 0 goes down towards r = 5..8, a free step down
// shortens the distance by 1, a hop over an adjacent piece by 2), never from the output of the code under test. Derivations are in the comments.
#include <array>
#include <cstddef>
#include <string>

#include "check.hpp"
#include "geometry.hpp"
#include "hop_gain.hpp"
#include "move.hpp"
#include "position.hpp"
#include "rules.hpp"

using namespace sh;

namespace {

Position make_position(const RuleSet& rules, std::initializer_list<std::array<int, 3>> pieces /* player, q, r */) {
    Position p = Position::empty(rules);
    for (const auto& piece : pieces) CHECK(p.put(piece[0], piece[1], piece[2]).has_value());
    return p;
}

std::array<int, 3> gains_of(const Position& p) {
    const auto g = hop_gains(p);
    CHECK(g.has_value());
    return g ? *g : std::array<int, 3>{-1, -1, -1};
}

RuleSet rules_of(int players, RuleSet::JumpRule jump) { return *RuleSet::defaults(players).with_jump_rule(jump); }

}  // namespace

// Requirement: a lone piece in the centre can only step. Player 0 at (0,0) needs 5 steps down (r = 0 to the goal row r = 5), a step to (0,1)
// leaves 4: G(0) = 1. The opponent has no piece and so no move: 0.
SH_TEST(a_lone_piece_gains_one_with_a_step) {
    const auto p = make_position(rules_of(2, RuleSet::JumpRule::Adjacent), {{0, 0, 0}});
    CHECK_EQ(gains_of(p), (std::array<int, 3>{1, 0, 0}));
}

// Requirement: a whole hop chain is one move, and its gain is the sum of its hops. Player 0 at (0,0) with own pieces at (-1,1) and (-3,3):
// the hop over (-1,1) lands on (-2,2) (distance 5 to 3: gain 2), the second hop over (-3,3) lands on (-4,4) (distance 1: total gain 4).
// (-4,4) is next to the goal cell (-4,5). Every other move gains at most 2 (the single hop) or 1 (a step), so G(0) = 4, not 2.
SH_TEST(a_hop_chain_counts_as_one_move) {
    const auto p = make_position(rules_of(2, RuleSet::JumpRule::Adjacent), {{0, 0, 0}, {0, -1, 1}, {0, -3, 3}});
    CHECK_EQ(gains_of(p)[0], 4);
}

// Requirement: the long hop is covered. Player 0 at (0,0), a blocker at (-2,2) with the empty cell (-1,1) between: one long hop lands on (-4,4)
// (distance 5 to 1: gain 4). Under the adjacent rule the same position has no hop, only steps: G(0) = 1.
SH_TEST(the_long_hop_gains_more_than_the_adjacent_rule_on_the_same_position) {
    const std::initializer_list<std::array<int, 3>> pieces = {{0, 0, 0}, {0, -2, 2}};
    CHECK_EQ(gains_of(make_position(rules_of(2, RuleSet::JumpRule::Long), pieces))[0], 4);
    CHECK_EQ(gains_of(make_position(rules_of(2, RuleSet::JumpRule::Adjacent), pieces))[0], 1);
}

// Requirement: a seat that is not to move is measured as if it were its turn. Player 0 is to move (empty() starts with player 0) but only
// player 1 has a piece: at (0,0) it needs 5 steps up and a step leaves 4: G(1) = 1. Seat 0 has no piece: 0.
SH_TEST(a_seat_that_is_not_to_move_is_measured_too) {
    const auto p = make_position(rules_of(2, RuleSet::JumpRule::Adjacent), {{1, 0, 0}});
    CHECK_EQ(p.side_to_move(), 0);
    CHECK_EQ(gains_of(p), (std::array<int, 3>{0, 1, 0}));
}

// Requirement: three players, every seat. The three-player board is the two-player board rotated by 120 degrees, so a lone piece in the
// centre needs 5 steps for each seat and a step leaves 4: G = 1 for the seat that has the piece, 0 for the two others.
SH_TEST(three_players_each_seat_of_a_lone_piece_gains_one) {
    for (int seat = 0; seat < 3; ++seat) {
        const auto p = make_position(RuleSet::defaults(3), {{seat, 0, 0}});
        std::array<int, 3> expected{};
        expected[static_cast<std::size_t>(seat)] = 1;
        CHECK_EQ(gains_of(p), expected);
    }
}

// Requirement: the start position of every supported variant. In the start house only the row behind the front row can hop, over a front
// piece to the cell in front of the house: gain 2; no free chain exists and nobody else is near. Two players, three players, 5 rows,
// and the long hop (the house has no empty cell, so no long jump exists either): every seat 2.
SH_TEST(start_positions_gain_two_for_every_seat) {
    CHECK_EQ(gains_of(Position::initial(RuleSet::defaults(2))), (std::array<int, 3>{2, 2, 0}));
    CHECK_EQ(gains_of(Position::initial(RuleSet::defaults(3))), (std::array<int, 3>{2, 2, 2}));
    CHECK_EQ(gains_of(Position::initial(RuleSet::defaults(2, RuleSet::TriangleRows::Five))), (std::array<int, 3>{2, 2, 0}));
    CHECK_EQ(gains_of(Position::initial(rules_of(2, RuleSet::JumpRule::Long))), (std::array<int, 3>{2, 2, 0}));
}

// Requirement: a seat that has finished has no turn and gets 0, although it still has a piece that could step (full ranking, three players).
// Player 1 is declared finished with its piece at (0,0); player 0's piece at (0,-2) steps down: G(0) = 1 (7 steps to 6).
SH_TEST(a_finished_seat_gets_zero) {
    const auto rules = *RuleSet::defaults(3).with_ranking(RuleSet::Ranking::FullRanking);
    auto p = make_position(rules, {{0, 0, -2}, {1, 0, 0}});
    CHECK(p.finish(1).has_value());
    CHECK_EQ(gains_of(p), (std::array<int, 3>{1, 0, 0}));
}

// Requirement: the report in the position after a move. Player 0 at (0,1), player 1 at (0,2) (adjacent in the r direction), player 0 to move.
//  before: P0 hops over (0,2) to (0,3): distance 4 to 2, gain 2. P1 hops over (0,1) to (0,0): distance 7 to 5, gain 2.
//  after P0 steps to (1,1): (1,1) and (0,2) are still neighbours, both hops remain (P0 over (0,2) to (-1,3): 4 to 2; P1 over (1,1) to (2,0): 7 to 5).
//  after P0 steps to (-1,2): the pieces are side by side on r = 2, the hops go sideways and gain nothing; both seats can only step: 1 and 1.
SH_TEST(the_position_after_a_move_is_measured) {
    const auto rules = rules_of(2, RuleSet::JumpRule::Adjacent);
    const auto start = [&] { return make_position(rules, {{0, 0, 1}, {1, 0, 2}}); };
    CHECK_EQ(gains_of(start()), (std::array<int, 3>{2, 2, 0}));
    CHECK_EQ(gains_of(make_position(rules, {{0, 1, 1}, {1, 0, 2}})), (std::array<int, 3>{2, 2, 0}));
    CHECK_EQ(gains_of(make_position(rules, {{0, -1, 2}, {1, 0, 2}})), (std::array<int, 3>{1, 1, 0}));
    // The same through make(): the scratch position must also work on a position that has a history.
    Position p = start();
    p.make(Move::of(geometry::id(0, 1), geometry::id(1, 1)));
    CHECK_EQ(gains_of(p), (std::array<int, 3>{2, 2, 0}));
}

// Requirement: the measurement does not change the position it measures (hash, ply, side to move).
SH_TEST(the_measured_position_is_unchanged) {
    Position p = Position::initial(RuleSet::defaults(2));
    std::array<int, kMaxMoves> moves{};
    p.generate(moves);
    p.make(moves[0]);
    const auto hash = p.hash();
    const int ply = p.ply();
    const int side = p.side_to_move();
    (void)gains_of(p);
    CHECK_EQ(p.hash(), hash);
    CHECK_EQ(p.ply(), ply);
    CHECK_EQ(p.side_to_move(), side);
}

// Requirement: for the seat to move the scratch route agrees with the real generator (both give the maximum over generate()).
SH_TEST(the_seat_to_move_agrees_with_the_direct_generator) {
    Position p = Position::initial(RuleSet::defaults(2));
    for (int ply = 0; ply < 12; ++ply) {
        std::array<int, kMaxMoves> moves{};
        const int n = p.generate(moves);
        int best = 0;
        for (int i = 0; i < n; ++i) {
            const int m = moves[static_cast<std::size_t>(i)];
            const int gain = p.layout().distance(p.side_to_move(), Move::from(m)) - p.layout().distance(p.side_to_move(), Move::to(m));
            if (gain > best) best = gain;
        }
        CHECK_EQ(gains_of(p)[static_cast<std::size_t>(p.side_to_move())], best);
        p.make(moves[static_cast<std::size_t>(ply * 7 % n)]);
    }
}

int main() { return sh::test::run_all(); }
