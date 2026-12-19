#include "hop_gain.hpp"

#include <algorithm>
#include <cstddef>

namespace sh {

std::expected<std::array<int, Layout::kMaxPlayers>, std::string> hop_gains(const Position& position) {
    const int players = position.rules().players();
    auto scratch = Position::empty(position.rules());
    for (int p = 0; p < players; ++p) {
        for (const int cell : position.pieces(p)) {
            if (const auto put = scratch.put(p, cell); !put) return std::unexpected(put.error());
        }
    }
    // The same finished players in the same order, so that the generator sees the same goals as blocked or free as in the real game.
    for (const int p : position.finishers()) {
        if (const auto fin = scratch.finish(p); !fin) return std::unexpected(fin.error());
    }
    std::array<int, Layout::kMaxPlayers> gains{};
    std::array<int, kMaxMoves> moves{};
    for (int seat = 0; seat < players; ++seat) {
        if (position.is_finished(seat)) continue;
        if (const auto side = scratch.set_side_to_move(seat); !side) return std::unexpected(side.error());
        const int n = scratch.generate(moves);
        int best = 0;
        for (int i = 0; i < n; ++i) {
            const int move = moves[static_cast<std::size_t>(i)];
            best = std::max(best, scratch.layout().distance(seat, Move::from(move)) - scratch.layout().distance(seat, Move::to(move)));
        }
        gains[static_cast<std::size_t>(seat)] = best;
    }
    return gains;
}

}  // namespace sh
