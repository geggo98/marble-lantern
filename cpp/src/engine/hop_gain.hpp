// The hop gain of a seat: a static, search-free measurement of a position (Java: HopGain). For a seat s, G(s) is the largest value of
// Layout::distance(s, from) - Layout::distance(s, to) over all legal moves (from, to) of seat s, as if it were s's turn; floored at 0
// and not capped. A move is one (from, to) pair, so a whole hop chain counts as one move. The real move generator is used, so every
// variant is covered (adjacent or long hop, 4 or 5 rows, 2 or 3 players, foreign corners).
// This is a measurement for the concessions to weak players (web/src/concessions/); it makes no game decision and the search and the
// evaluation never call it.
#pragma once

#include <array>
#include <expected>
#include <string>

#include "position.hpp"

namespace sh {

// G(s) for the seats 0, 1, 2 of `position` (entries of seats that do not exist are 0). A seat that has finished (full ranking) has no turn
// and gets 0. The seat that is to move is measured like any other. The position itself is not changed: the pieces and the finished
// players are copied into a scratch position, which is the only way to give another seat the turn (Position::set_side_to_move works
// before the first move only). The error is the text of a failed setup (cannot happen for a position that was reached by legal moves).
std::expected<std::array<int, Layout::kMaxPlayers>, std::string> hop_gains(const Position& position);

}  // namespace sh
