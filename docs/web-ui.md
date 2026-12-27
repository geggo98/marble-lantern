# Web UI: offline build and server engines build

**TL;DR:** The browser UI of Marble Lantern is one React code base in `web/src/` that is built twice.
The **offline mode** is a static site (Vite build in `web/dist/`, published on GitHub Pages): the engine, the race table and the page all run in the browser, with the engine in a Web Worker.
The **server engines build** is a Vaadin Hilla app (Gradle module `app`) that serves the same UI and adds engines that run on a server. Before 2026-12-19 this document called it the online mode.
Three browser engines play the same moves: Java compiled by TeaVM to WebAssembly GC (the default), C++ compiled to WebAssembly (the fallback for browsers without Wasm GC), and Java compiled by TeaVM to JavaScript.
All engines implement one TypeScript `Engine` interface, and the browser engines speak one worker message protocol.
The engines are compared in [ADR 0002](adr/0002-browser-engines.md), the reasons for the default engine are in [ADR 0003](adr/0003-teavm-default-engine.md), and the speed comparison is in [web benchmark](web-benchmark.md).
The address of the page holds the current game, so a game can be shared as a link ([game URL](#game-url)).
The browser engines can also score moves ([analysis API](#analysis-api)). The UI uses this for optional marks on the board ([move guides](#move-guides)) and for an estimate of the player's strength ([skill estimate](#skill-estimate)). On devices with WebGPU, a neural network can add a second opinion to these marks ([net hints](#net-hints)). In a fresh browser the engine adapts its strength to the player's results and leaves the player's hop chains alone where that costs it little ([adaptive strength and play style](#adaptive-strength-and-play-style)).
The app also plays game variants: the long-hop jump rule, games with three players, with a human or an engine on each seat, and two board sizes, 4 or 5 rows per house ([game variants](#game-variants)). The start dialog offers the board size and the game mode, and a collapsed panel with the rules that can be adjusted ([rules panel](#rules-panel)), with 5 rows as the default for every new game ([start dialog](#start-dialog)); a game that already exists keeps its size; a game link also starts a variant ([starting a variant](#starting-a-variant)).
Two more browser engines play with a neural network instead of alpha-beta search: `net-wasm` computes the network on the CPU, `net-webgpu` on the GPU ([net engines](#net-engines)). The networks they load are described in [models](models.md).
The static site can be installed as an app and plays offline after one visit ([installable app and offline cache](#installable-app-and-offline-cache)).
Playing with contacts, browser to browser, is a separate opt-in feature, the **online mode**; [online play with contacts](online-mode.md) describes it. It exists only in the **network build**, a build of `web/` with a signal URL, also called the network version. In this document an "online game" is a game of the online mode.

## Contents

1. [Terms](#terms)
2. [The two modes](#the-two-modes)
3. [Game URL](#game-url)
4. [Game variants](#game-variants)
5. [The engines](#the-engines)
6. [The engine interface](#the-engine-interface)
7. [The worker protocol](#the-worker-protocol)
8. [Analysis API](#analysis-api)
9. [Move guides](#move-guides)
10. [Distance of the result](#distance-of-the-result)
11. [Skill estimate](#skill-estimate)
12. [Net engines](#net-engines)
13. [Explain this position and live figures](#explain-this-position-and-live-figures)
14. [Small screens and touch](#small-screens-and-touch)
15. [Installable app and offline cache](#installable-app-and-offline-cache)
16. [Loading and checking the race table](#loading-and-checking-the-race-table)
17. [Build, run and test](#build-run-and-test)
18. [Continuous integration](#continuous-integration)
19. [Fading move trail](#fading-move-trail)
20. [Known limits](#known-limits)
21. [Adaptive strength and play style](#adaptive-strength-and-play-style)

The shipped network files have their own document: [models](models.md).

## Terms

- **Race table:** a precomputed table of the exact number of moves one side needs to fill its goal corner (the corner of the star board it must occupy to win, see [rules](rules.md)) when the two sides no longer touch. The engines use it for move choice in the endgame and in their evaluation. `rows2.bin` (13,123,286 bytes) is the small table the browser uses; `rows1.bin` (254,187,064 bytes) is the large one, server only. [Offline mode](offline-mode.md) and [ADR 0001](adr/0001-browser-mode-without-rows1.md) explain why the browser ships only `rows2.bin`.
- **`BROWSER_SPEC`:** the classical alpha-beta player of the browser. It reads `rows2.bin` only. Defined in `search/src/main/java/sternhalma/search/Strategies.java` and, for the C++ port, in `cpp/src/search/player_spec.cpp`.
- **C++ port:** a reimplementation of the Java engine and search in C++ (`cpp/`) that plays the same moves ([C++ comparison](cpp-comparison.md)).
- **`BEST_SPEC`:** the strongest classical player. It reads `rows1.bin`, so it runs on the server only.
- **Node budget:** the number of search nodes an engine may visit for one move.
- **Level:** the strength setting of the engine in the UI. The five preset levels, counted from 1, are the node budgets 1,000, 5,000, 20,000 (default), 100,000 and 500,000. A custom level is any other node budget from 10 to 5,000,000; the [skill estimate](#skill-estimate) sets one.
- **Score:** the value of a move or position that the search reports, in points, from the point of view of the side that makes the move; higher is better. One step of progress towards the goal corner is worth about 30 points ([analysis API](#analysis-api)).
- **Engine card, skill card:** panels of the play screen. The engine card shows the engine and its level. The skill card shows the skill estimate. The engine sheet is the dialog "Engine and strength", opened from the engine card, in which the player chooses engine and level.
- **Ply:** one move of one side.
- **Variant:** a jump rule (`adjacent` or `long`, see [rules](rules.md), "Jump rule") together with a player count (2 or 3), and optionally a ranking rule, a foreign-corner rule and a board size. The default variant is the neighbour jump (`adjacent`) with two players, closed foreign corners and 4 rows; every game link written before the variants existed plays it.
- **House, board size:** a house is the start or goal area of a seat. On the board with **4 rows** (the default variant) a house is a corner triangle of 10 cells, and each seat has 10 pieces. On the board with **5 rows** a house is the corner triangle plus the row of the central hexagon in front of it, 15 cells, and each seat has 15 pieces. Both sizes use the same board of 121 cells ([rules](rules.md#board-size-triangle-rows)).
- **Foreign corner (foreign triangle):** a corner triangle of the star that is neither the start nor the goal of the seat to move. The foreign-corner rule (`closed`, `pass-through` or `open`) says whether a piece may enter it ([rules](rules.md#foreign-corners)).
- **Seat:** the place of one player, numbered from 0. Seat 0 moves first; after `ply` plies, seat `ply % players` is to move. A human or an engine plays each seat. The code and the dialogs also call a seat a side.
- **Hot-seat:** a three-player game with two human seats and one engine seat. The two humans share one device and one board and take turns; the board does not turn.
- **Wasm GC:** WebAssembly with garbage collection. TeaVM 0.16.0 has only this WebAssembly backend.
- **Network player:** the player that searches with Monte Carlo tree search (MCTS) guided by a neural network; its weights are a safetensors file ([network](network.md)). On the server it is `server:net`; in the browser it is one of the two [net engines](#net-engines).
- **Fingerprint:** move checksum and total nodes of a fixed benchmark game. Equal fingerprints mean equal moves and equal search ([web benchmark, the fingerprint](web-benchmark.md#the-fingerprint)).
- **TornadoVM:** a framework that compiles Java methods into GPU kernels at run time ([TornadoVM](tornado.md)).
- **TeaVM:** an ahead-of-time compiler from JVM bytecode to JavaScript and WebAssembly (<https://teavm.org/>).
- **Hilla:** Vaadin's framework for React front ends with typed calls to Spring endpoints (<https://vaadin.com/hilla>).
- **devenv, devenv task:** [devenv](https://devenv.sh) is the Nix-based tool that provides this repository's development shell (`devenv shell`) with pinned tools. A devenv task is a named step in `devenv.nix`, started with `devenv tasks run <name>`. Each web task runs one script in `scripts/web/`.
- **Engine adapter:** the TypeScript code that drives one engine build behind the `Engine` interface (`web/src/engines/cpp/`, `web/src/engines/java/`, `web/src/engines/server/`).

## The two modes

| | Offline build | Server engines build |
|---|---|---|
| Built by | `devenv tasks run web:build` (plain Vite project in `web/`) | `./gradlew -Pvaadin.productionMode=true :app:bootJar` (Hilla's Vite build of `app/src/main/frontend/`) |
| Served by | any static web server; GitHub Pages under `/marble-lantern/` | the Spring Boot jar `app/build/libs/app.jar` |
| Engines | the three browser engines | the three browser engines plus the server engines |
| Badge in the UI | "offline" | "online" (the badge text keeps the old name) |

Both builds compile the same `web/src/`. The Hilla entry `app/src/main/frontend/views/@index.tsx` only mounts the shared `App` component. A third build, the **network build** or **network version** (German "Netzwerk-Version"), is the offline build with a signal URL: it adds the opt-in **online mode**, not server engines ([build, run and test](#build-run-and-test)). These terms are the owner's decision of 2026-12-19, because "online" had named two different things: the Hilla build, which the About page called the "online build" ("Online-Build") and this section the online mode, and the peer-to-peer play between contacts. Since then the Hilla build is the **server engines build** (German "Server-Engines-Build"). This document, [the architecture](architecture.md), [ADR 0002](adr/0002-browser-engines.md) and the About topics of the app use the new terms. The old term remains in these places:

- the badge of the server engines build, which says "online";
- identifiers that are not renamed: keys such as `online.link.*` and `fig.online.*`, the file `web/src/about/data/arch-online.json`, the constant `__ONLINE__` and the variable `ML_ONLINE_APP_URL`;
- the build log line `web:build: link to the online version ok`, in which "online version" means the network version;
- code comments that say "online version" for the network version, for example in `web/src/app/App.tsx` and `web/src/env.d.ts`;
- the file names `web/tooling/online-build-check.ts`, `online-build-guard.ts` and `online-build-guard.test.ts`, whose checks concern the network build;
- the heading of this section, because other documents link to it.

A compile-time constant separates the two builds. `__ONLINE__` is `false` in `web/vite.config.ts` and `true` in `app/vite.config.ts`. The only import of the generated Hilla client is a dynamic `import()` inside `if (__ONLINE__)` in `web/src/engines/server/load.ts`, so Vite removes it from the static build. `scripts/web/build.zsh` checks this: no JavaScript file in `web/dist/assets/` may contain the string `connect/`, the URL prefix of every Hilla endpoint call.

`app/vite.config.ts` also sets `resolve.dedupe: ['react', 'react-dom']`. The shared code and the Hilla entry have separate `node_modules` directories, and two copies of React break React hooks.

In the server engines build, `app/build.gradle.kts` copies `web/public/engines/` and `web/public/tables/` into the jar, so its page also offers the browser engines. If these directories are missing when the jar is built, the jar has no browser engines.

### Directory map

| Path | Content |
|---|---|
| `web/src/engines/` | `engine.ts` (interface), `protocol.ts` (worker messages), `client.ts` (wraps a worker into an `Engine`), `registry.ts` (engine list and feature detection), `tables.ts` (table loading) |
| `web/src/engines/cpp/` | adapter for the C++ WebAssembly module |
| `web/src/engines/java/` | adapter for the TeaVM output, both targets |
| `web/src/engines/server/` | adapter for the server engines (server engines build only) |
| `web/src/board/` | board geometry `cells.generated.json` (121 cells with id and axial coordinates `q`, `r`) and `path.ts` (jump path for the move animation) |
| `web/src/game/` | game state: move history, side to move, undo, new game; `variant.ts` (the variant and its helpers), `setup.ts` (who plays which seat) |
| `web/src/ui/`, `web/src/app/` | screens and components |
| `web/src/guides/` | move guides: bands, marks, advantage text, background analysis (see [move guides](#move-guides)) |
| `web/src/skill/` | skill estimate: statistic, calibration, level encoding, background tracker (see [skill estimate](#skill-estimate)) |
| `web/src/i18n/` | German and English texts |
| `web/src/pwa/`, `web/tooling/` | installable app: service worker and its strategy, page-side controller; the Vite plugin that writes `sw.js` (see [installable app and offline cache](#installable-app-and-offline-cache)) |
| `web/src/bench/`, `web/bench/` | benchmark (see [web benchmark](web-benchmark.md)) |
| `web/e2e/` | Playwright browser tests |
| `web/design/` | design tokens, mock-up and logo |
| `cpp/src/wasm/wasm_api.cpp` | flat C API of the C++ engine for the browser |
| `teavm-web/` | Gradle module: the Java facade `sternhalma.web.Web` that TeaVM compiles |
| `app/` | Gradle module: the Hilla app and the endpoint `GameEndpoint` |

Generated and not in Git: `web/public/engines/`, `web/public/tables/`, `web/dist/`, `web/node_modules/`. Committed although generated: `web/src/board/cells.generated.json` (from `scripts/web/export-board.zsh`) and the npm lock files.

## Game URL

The current game lives in the fragment of the page address, the part after `#`. A browser never sends the fragment to a server, so the game stays private. A fragment also works on GitHub Pages, a static host without server-side routing. The "Copy link" button copies the address, so a game can be shared as a link.

Code: `web/src/app/game-url.ts` (encode, decode and parse, pure functions without DOM or engine), `web/src/app/game-nav.ts` (`NavigationPort`, a thin wrapper around `history` and `location` that tests replace with a fake, and `GameUrlSync`, which writes the game into the address), `web/src/app/App.tsx` (the flow before and during a game), `web/src/ui/StartDialog.tsx` (the dialog before a game).

### Format

```text
#g=v1.<payload>&h=<side>&l=<level>
#g=v1.<payload>&h=<side>&l=<level>&j=long
#g=v1.<payload>&l=<level>&p=3&s=<seats>
#g=v1.<payload>&h=<side>&l=<level>&t=5
#g=v1.<payload>
#g=v1.<payload>&p=3
```

The first line is a game of the default variant (adjacent jumps, two players). The second line is a two-player game with the long-hop rule. The third line is a three-player game; adding `&j=long` gives the long-hop rule there too. The fourth line is a two-player game on the board with 5 rows. The last two lines are addresses without seats: an online game or a game of two players on one device, and an online game of three players ([addresses without seats](#addresses-without-seats)).

- `g=v1.` is the version prefix.
- `h=0` or `h=1` is the side the human plays. Side 0 moves first. The dialogs call side 0 Blue and side 1 Amber.
- `l=<n>` is the level. A number 0 to 4 is an index into the five preset levels (1,000, 5,000, 20,000, 100,000 and 500,000 nodes). A number 10 to 5,000,000 is a custom level, the node budget itself, which the button "Match engine to my strength" sets (see [skill estimate](#skill-estimate)); `l=7300` means 7,300 nodes per move. The numbers 5 to 9 and everything else are invalid. An adaptive game writes `l=r<id>` instead, and a game in a kind play style adds `y=c` or `y=k` ([URL fields and stored data](#url-fields-and-stored-data)).
- `j=long` selects the long-hop jump rule. A link with the adjacent rule has no `j`; the encoder never writes `j=adjacent`.
- `p=3` selects three players. A two-player link has no `p`; the encoder never writes `p=2`.
- `s=<seats>` says who plays each seat: one character per seat in playing order, `h` for a human and `e` for an engine. It is not allowed without `p=3`. With `p=3` it is optional: a three-player link without `s` is the address of an online game of three players. A three-player link has one or two `h`, for example `hee` (one human against two engines) or `hhe` (hot-seat). A two-player link keeps `h=<side>`; a three-player link has no `h`, because `s` already names the human seats.

`h` and `l` are optional for the parser. The app writes both for two players and only `l` for three players, except in an address without seats, which has neither. An empty game at the default strength is `#g=v1.&h=0&l=2`. A three-player game with one human on seat 0 is `#g=v1.&l=2&p=3&s=hee`.

- `c=pass` or `c=open` selects the foreign-corner rule `pass-through` or `open` ([rules](rules.md#foreign-corners)). A game with closed foreign corners has no `c`; the encoder never writes `c=closed`. `c` may appear with every player count and jump rule and comes last, as in `#g=v1.<payload>&h=0&l=2&c=open`. These are broken links with the reason `field` (`GameUrlReason` in `web/src/app/game-url.ts`): `c=closed`, `c=pass-through`, `c=OPEN`, an empty `c=` and a repeated `c`. Code: `web/src/app/game-url.ts`; tests: `web/src/app/game-url.camps.test.ts`. Origin: the owner's decision of 2026-11-20 to make the rule selectable. Rationale: the moves of such a game are illegal under closed corners, so a link without the rule would be a broken link.
- `r=full` selects the ranking rule "full ranking": after the first win the other seats play on for 2nd place (see [rules](rules.md#playing-on-for-second-place)). It follows the seats, as in `#g=v1.<payload>&l=2&p=3&s=hee&r=full`. A game under first-winner rules has no `r`. `full` is the only value, and only with `p=3`. These are broken links with the reason `field`: `r=full` with two players, `r=first`, an empty `r=`, `r=FULL`, `r=1`, and a repeated `r`. The encoder `formatGameFragment` throws `GameUrlError('field')` for a two-player variant with full ranking. With `r=full` the moves after a win are legal, because the engine replays the history under full ranking; without it they stay illegal. A link gets `r=full` from the [rules panel](#rules-panel) of the start dialog (three-player modes) or from the button "Play on for 2nd place" (see [Board and play screen for three seats](#board-and-play-screen-for-three-seats)). Code: `web/src/app/game-url.ts`; tests: `web/src/app/game-url.ranking.test.ts`. Origin: the owner's wish of 2026-11-19, "when an engine wins in the 3-player game: an option to play on for second place".

- `t=5` selects the board with 5 rows ([rules](rules.md#board-size-triangle-rows)). A game on 4 rows has no `t`; the encoder never writes `t=4`. `t` may appear with every other field and comes last, as in `#g=v1.<payload>&l=2&p=3&s=hee&t=5`. These are broken links with the reason `field`: `t=4`, `t=6`, an empty `t=`, a repeated `t`, `t=5x` and the upper-case key `T=5`. The payload is the same as on 4 rows, because both boards have the same 121 cells. Code: `web/src/app/game-url.ts`; tests: `web/src/app/game-url.rows.test.ts`. Origin: the owner's request of 2026-11-20 for the 5-row board. Rationale: the moves of a 5-row game are illegal on 4 rows (the start position differs), so a link without the size would be a broken link. The letter `t` stands for triangle; `r` was already taken by the ranking rule.

Origin: a decision of the project owner when the game variants were added. Rationale: a link written before the variants has none of the new fields, so it keeps its meaning, and the new fields appear only where they differ from the default. Limit: the format has no field for a network player; an online game writes an address without seats.

#### Addresses without seats

Some games have no engine seat and no single person to name, so their address holds only the moves and the variant: `#g=v1.<payload>`, followed by `j`, `c`, `t` and, for three players, `p=3`, as in any link. `h`, `l`, `s` and `r` never occur.

| Game | Address | Its history entries |
|---|---|---|
| online game of two players | `#g=v1.<payload>` and the variant fields | one entry for the whole game ([history](#history)) |
| online game of three players, with three people or with an AI seat | `#g=v1.<payload>&p=3` and the variant fields | one entry for the whole game |
| two players on one device (`hotSeat(variant)` in `web/src/game/setup.ts`) | `#g=v1.<payload>` and the variant fields | one entry per move |

- **Nothing else.** The address never holds a game ID, a contact, a name, a key, a token, a network address or the help level of a move. The seat kind `remote`, the seat of a co-player in an online game, has no letter: `formatGameFragment` throws for a setup with a `remote` seat, and `urlSnapshotOf` in `web/src/app/link-setup.ts` writes the address without seats instead.
- **Opening one.** A two-player link without `h` and a three-player link without `s` always open "Continue this game?" ([start dialog](#start-dialog)), also when this tab wrote the address before a reload. A three-player link without `s` gets a placeholder setup behind the dialog, one human and two engines (`setupFromLink`), until the person chooses how to continue.
- **Ranking.** An online game is played under first-winner rules, so `r=full` never occurs.

Code: `formatOnlineFragment` in `web/src/app/game-url.ts`, `urlSnapshotOf` in `web/src/app/link-setup.ts`, `decideContinuation` in `web/src/game/continuation.ts`; tests: `web/src/app/game-url.online.test.ts` and `web/src/app/online-url.test.ts`. Origin: owner decision R4 of 2026-12-10 ("online games are also encoded in the game URL"; "the seat 'remote' is not written into a URL: opening a link asks how to continue"); the form for three players is a proposal of the [help spec](plans/2026-12-14-online-help-and-three-players.spec.md), "Part E", built in commit `94d5e2e`. Rationale: a link without seats cannot claim that the person who opens it played one of the seats, so the app asks; the same address serves a reload, a shared link and a lesson. Limit: the browser keeps the address of an online game in its history, and "Delete all online data" cannot remove it there ([online mode](online-mode.md#privacy-in-plain-words)).

The payload holds the moves from the start position. Each move is 14 bits: 7 bits for the from-cell and 7 bits for the to-cell, cells 0 to 120. The moves form one big-endian bit stream, zero-padded to whole bytes and encoded as base64url without padding (alphabet `A-Z`, `a-z`, `0-9`, `-`, `_`). 4 moves take 7 bytes, 5 moves take 9 bytes.

Size, measured by the unit test `web/src/app/game-url.test.ts`: 100 plies give 175 bytes and a payload of 234 characters. The move limit of a two-player game is 200 plies (`MOVE_LIMIT` in `web/src/game/board-state.ts`, `moveLimit(variant)` in `web/src/game/variant.ts`, see [rules](rules.md)); that gives 350 bytes and 467 characters, and a fragment of 481 characters with the prefix and both fields. The move limit of a three-player game is 300 plies; that gives 525 bytes and 700 characters, and a fragment of 720 characters with the prefix and `&l=2&p=3&s=hhe` (measured by the unit test `web/src/app/game-url.variants.test.ts`). On the board with 5 rows the move limits are 250 plies for two players and 375 for three; by the same arithmetic that gives 438 bytes (584 characters) and 657 bytes (876 characters) of payload (calculated, not measured). A limit of 1,000 plies would give 1,750 bytes and 2,334 characters by the same arithmetic (calculated, not measured); this shows the cost if the limit were raised. A game at the move limit is short enough to paste into a chat message.

### Routes

`#/bench` and `#/about` open the benchmark and the about screen. Any other fragment that is not a game fragment shows the play screen. When the user goes back from another screen to the play screen during a game, the app writes the current game into the address again. The about screen lists the topics of the Info part, in the order of `ABOUT_TOPICS` in `web/src/about/routes.ts`: architecture, classical, inference, training, tuning, java (high-speed Java), java-web (Java in the browser), network (the network game and its verified model, with the mesh simulator) and the glossary. Each topic is a lazy chunk (`web/src/about/AboutTopic.tsx`).

### History

The app writes one history entry per full turn:

| Event | History call |
|---|---|
| A human moves (any human seat) | `pushState`: a new entry with the position after that move |
| An engine answers (any engine seat) | `replaceState`: the same entry now holds the answer too. While another screen or the dialog "New game" shows: nothing until the player comes back ("A move while another screen shows", below) |
| Undo, new game | `pushState` |
| Only the strength changes | `replaceState` |
| The human swaps sides | a new game, so `pushState`; `replaceState` if no move was played yet |
| The human seat rotates (three players, button "Swap sides") | `replaceState`: the moves stay, the address shows the new seats |
| The first state of a page | `replaceState`, no extra entry |
| Engine-versus-engine demo (two engines play each other; the play screen button "Engine vs. engine") | nothing |
| "Play on for 2nd place" | `pushState`: a new entry with the same moves and `r=full`. Back returns to the won position with its result card and its button |
| An online game loads | `pushState`: one entry with the [address without seats](#addresses-without-seats) |
| A move in an online game, own or a co-player's | `replaceState`: the game keeps its one entry |
| A move in a game of two players on one device | `pushState`, as in hot-seat |

**Online games.** An online game has one history entry, not one per move (`GameUrlSync.observe` in `web/src/app/game-nav.ts`, `seatless: 'online'`). While the game is live, Back and Forward must not change the loaded game, because Back would put an earlier position on the board, a takeback that the co-players never agreed to. After the game is over, its entry holds the whole history, and Back and Forward work as in a local game. Status on 2026-12-16: UI slice 4 of phase P6 plays the online game on the play screen. An online game that loads after an offline game adds its entry after the offline game's entries; a later online game that does not extend the written one, such as a second challenge or a continued game, adds an entry of its own. While the game is live, `App.tsx` answers Back and Forward with `history.go(1)`, so the browser returns to the game's entry; when other entries lie between, the player lands on the Online tab instead. After the game is over, Back loads the offline position from its address, as for a local game. The app keeps the offline game's address entry, not its controller state. The owner has not yet confirmed this reading of the P5 spec ([UI spec](plans/2026-12-15-online-ui.spec.md#open-questions-for-the-owner), open question 11). Two rules of 2026-12-16 (commit `2f71495`): while an online game is live, a game address that is not the app's own entry, such as a pasted link, "Open" in the finished games, a broken link or a three-player link with `s`, changes nothing: the app opens no dialog, loads nothing, writes the live game's address back with `replaceState` and shows the play screen. And a move of the online game writes its address only while the play screen shows, so a co-player's move while the player reads the Online tab, the finished games, the About page or the privacy notice leaves that page's entry alone; the way back to the play screen writes the game's address again. The owner has not confirmed the first rule (UI spec, open question 19). Origin: owner decision R4 of 2026-12-10 and the [P5 spec](plans/2026-12-10-online-game.spec.md#interplay-with-the-offline-default-and-the-app-shell), rule 2. Rationale: one entry keeps the address current for a reload and for "Copy link" without a takeback. Limit: the browser history keeps the address after the game, outside the online database ([addresses without seats](#addresses-without-seats)).

Back loads the previous entry: it cancels a running search (the engine terminates its Web Worker and starts a new one, see [the engine interface](#the-engine-interface)) and loads that position without a dialog. Forward does the same in the other direction. An entry that missed a move is the exception (next paragraph). The app marks its own entries in `history.state`. An address that the user typed or pasted has no marker, so it opens the "Continue this game?" dialog instead.

**A move while another screen shows.** While another screen or the dialog "New game" covers the play screen, the app writes no game address. If an engine moves in that time, the game's entry still holds the position before that move. When the player comes back, the app keeps the move:

- When the player opens the tab "Play" or closes the dialog ("Keep my current game", Escape, a click beside it), the app writes the current position into the browser's current entry (`replaceState`). When the player follows a link of the dialog, the app does this before the browser leaves the play screen.
- When the player goes Back or Forward to an entry that missed a move, the app shows the running game as it stands and writes its position into that entry. This is not a step back, so the app records no undo. The rule holds only while the game stands at the position to which the missed moves led. After a further move, an entry with the same address loads its older position, as any entry does.
- During the engine demo the app writes nothing in these cases either, because the entries belong to the person's own game. Back from another screen to such an entry leaves the demo and loads that game.

Code: `missed` and `lags` of `GameUrlSync` in `web/src/app/game-nav.ts`, `showGameAddress` in `web/src/app/App.tsx` (commit `e259b73` of 2026-12-27). Tests: `web/src/app/game-nav.lag.test.ts`, `web/src/app/App.start-links.test.tsx`, `web/e2e/start-links.spec.ts`. Origin: the owner's requirement of 2026-12-27 that a link or a header tab never discards a running game. Rationale: before, Back to such an entry loaded the older position and recorded an undo. Limit: until the player comes back, only the memory of the page holds the missed move. A reload on the other screen loses it, and Back then leads to the older position.

Origin of one entry per turn: a decision of the project owner. Rationale: with one entry per ply, Back would first show the position in which the engine is to move. The engine would answer at once, so Back would seem to do nothing or to fight the player. The player thinks in turns, and with one entry per turn Back means "take back my last move and the engine's answer". Limit: the rule assumes that the engines answer right after a human. With three players, one entry holds the move of a human and the answers of all engines up to the next human seat. In hot-seat, each human move gets its own entry, because the next move belongs to another person. The demo writes no entries at all. Under full ranking an engine answer replaces the entry as before. Whether the last move came from a human seat (a new entry) or an engine seat (the entry is replaced) is decided with `playState` (see [Game controller](#game-controller)), which skips a seat that is out. The ply number modulo the number of players would name the wrong seat once a seat is out (`web/src/app/game-nav.ts`).

### Strict parsing

The parser is strict. It requires:

- the version prefix `g=v1.`
- a payload whose length is a whole number of moves, with zero padding bits
- only the base64url alphabet, in canonical form: no padding characters and no non-zero spare bits
- every cell between 0 and 120
- at most as many moves as the variant allows: 200 for two players, 300 for three, and 250 and 375 with `t=5` (the player count and the board size come from `p` and `t`, which may come after the payload)
- `h` 0 or 1, and only for two players; `l` 0 to 4 or 10 to 5,000,000, without leading zeros, or `r<id>` with the id of a rung of the link's game type; `y` only as `y=c` or `y=k`; the fields in any order, with `h`, `l` and `y` optional
- `j` only as `j=long`; `p` only as `p=3`; `c` only as `c=pass` or `c=open`; `t` only as `t=5`; `s` as three characters from `h` and `e` with one or two `h`, optional with `p=3` and not allowed without it
- no unknown fields and no repeated fields

Anything else is a broken link, which the app reports and never repairs. Rationale: a repaired link could show a game that nobody sent, and the canonical payload gives each move list exactly one text.

The parser does not check whether the moves are legal; the engine checks them under the rules of the link's variant. `legalMoves(history, variant)` rejects an illegal history with the error code `illegal-history` ([worker protocol](#the-worker-protocol)). For example, a hop that is legal only under the long-hop rule is illegal in a link without `j=long`, so the app reports that link as broken. The app asks the engine as soon as the engine is ready, while the dialog is still open, and again when the player continues the game. A broken link or an illegal history shows a plain message with the choice "Start a new game". A bad link never crashes the app.

### Start dialog

A page without a game link opens the dialog "New game"; the button "New game" opens the same dialog during a game. The engine loads in the background while the dialog is open. Above the buttons the dialog has the two choices that define the game, then the collapsed [rules panel](#rules-panel):

- **Board size** ("Brettgröße"): "4 rows" ("4 Reihen", `data-choice="rows-4"`) or "5 rows" ("5 Reihen", `rows-5`). A line under the group explains the selected size. The dialog preselects 5 rows for a new game unless the person chose 4 earlier ([the last choice is kept](#start-dialog)). Origin: the owner's decisions of 2026-11-20 ([rules](rules.md#board-size-triangle-rows)). Limit: a first game on 5 rows is not the default variant, so it has no race table, no server engine and no net model, and the strength of the classical engine on 5 rows is not measured ([what differs from the default game](#what-differs-from-the-default-game)).
- **Game mode:** "2 players: you against the engine" (default), "3 players: you and a friend on this device (hot-seat) against 1 engine", or "3 players: you against 2 engines". A three-player mode adds the seat group below it (see the buttons).
- **Rules panel** (collapsed): the jump rule, the foreign triangles, the ranking rule, and the rules that the engine fixes.

The buttons depend on the mode. They stand in a footer that sticks to the bottom edge of the sheet (`position: sticky`), so they stay in view while the open panel makes the sheet scroll; "Keep my current game", the language row and the [links at the end](#links-of-the-dialog-new-game) follow below the footer (`.ml-start__tail`). The link dialog and the error dialog keep their stacked buttons.

- **Two players:** the question "Do you want to begin?" with "Yes, I begin" (primary, `data-choice="begin-yes"`) and "No, the engine begins" (`begin-no`) side by side. "Yes" lets the human play seat 0 and move first. The default game is therefore still one click.
- **Three players:** a third radio group chooses a seat ("1st", "2nd", "3rd"; the 1st is seat 0 and moves first). For "against 2 engines" it is the person's seat (default 1st); for hot-seat it is the engine's seat (default 3rd). One button, "Start game" (`begin-start`), starts the game.

`setupOfChoice` in `web/src/app/start-choice.ts` turns the choice into a `GameSetup` with the constructors of [game setup](#game-setup) and the current level.

**The last choice is kept.** The dialog opens with the board size, jump rule, foreign-corner rule, ranking rule, mode and seats chosen last, stored in `localStorage` under the key `ml.start-choice`. A stored choice from before the foreign-corner rule has no field `camps` and opens with "Closed"; an unknown value also reads as "Closed" (`parseChoice` in `web/src/app/start-choice.ts`). The field `ranking` reads `full` as `full` and everything else, including a missing field, as `first`; the choice keeps `full` while the person plays a two-player game, but `setupOfChoice` puts it into the variant of the three-player modes only, because a link `r=full` with two players is broken. The stored text carries a version marker, `"v":2` (`CHOICE_VERSION`), and every Start writes it (`saveChoice`). `rows` counts only in a choice with the marker: there an explicit `"rows":4` or `"rows":5` stays as chosen. A stored choice without the marker, without the field `rows`, or with a value other than 4 or 5 means "no size chosen" and opens with 5 rows, like a browser without a stored choice; all other fields of such a choice are kept. Origin: the owner's decisions of 2026-11-20. The first version of the same day read a missing size as 4 rows. The second kept an explicit 4 without a marker, and the owner reported that a returning player still saw 4. Rationale: before the dialog offered 5 rows, 4 was preselected, so every person who ever pressed Start has `"rows":4` stored, and the file cannot tell that from a deliberate choice. The marker separates the two eras: a 4 written after the change was chosen with 5 in view. Cost, accepted by the owner: a person who chose 4 on purpose before the change sees 5 once, and chooses 4 again; from then on the 4 stays. A stored choice is the state of the dialog, not of a game, so this migration never touches a game that already exists. The board behind the dialog shows the size of the stored or default choice from the first paint.

**Which games stay 4-row games.** Only a game started through the dialog gets the size of the dialog. Every game that already exists keeps the size it was played on, and no path turns it into a 5-row game: a game link without `t=` is a 4-row game (`parseGameFragment` reads a missing `t` as 4 rows), including the board behind the "Continue this game?" dialog and the game that "Continue" starts (`variantOfLink`, `setupFromLink`, `startGame` in `web/src/app/App.tsx` and `link-setup.ts`); the browser history entries of a game carry the link of that game, so Back and Forward restore its size; the stored start choice holds no game, and the app stores no running game anywhere else (`localStorage` keeps the choice, the language, the guide level, the trail time, the skill ledger and the net selection). "New game" from a running 4-row game opens the dialog with the stored choice; the running game stays 4 rows until Start is pressed, and "Keep my game" returns to it. The dialog of a link names the size of the linked game for both sizes ("Board size: 4 rows", `data-testid="link-rows"`), because the preselected size of a new game is 5 and the two could otherwise be confused. Origin not recorded. Rationale: a person who plays the same variant again needs one click. Limits: the store is a per-browser convenience, not game state. Every read and write is guarded, because storage can be missing or blocked; a missing, blocked or invalid value gives the default choice, and a failed write is ignored.

**"New game" always opens the dialog**, also during a variant game. Origin: the project owner changed the requirement when the dialog got the variant choices; before that, "New game" in a variant game restarted the same seats without a dialog. Rationale: the dialog now holds every choice of a game, and the stored choice keeps the same game one click away. 

**"New game" can be cancelled while a game runs.** Three ways close the dialog and leave the running game as it is: the button "Keep my current game" (`data-choice="begin-keep"`, the text `link_keep` of the link dialog), Escape, and a click on the backdrop beside the panel. The moves and the engine stay unchanged, and no history entry is added; a choice changed in the dialog is dropped. The app writes the current position into the current entry, because an engine may have moved while the dialog was open ([history](#history)). A press that starts inside the panel and ends on the backdrop, as when a text selection is dragged out, does not cancel. Following a link of the dialog keeps the game too ([links](#links-of-the-dialog-new-game)). Before the first game there is nothing to keep, so the button is missing and Escape and the backdrop do nothing. The link dialog and the error dialog close the same three ways. Origin: the project owner asked for it on 2026-11-20, because the menu entry "New game" is easy to hit by accident. Rationale: before, only Escape closed the dialog, and a phone has no Escape key.

**Modal behaviour.** The dialog uses `useDialog` (`web/src/ui/useDialog.ts`), like the menu ([small screens and touch](#small-screens-and-touch)): focus moves in, Tab stays inside, focus returns. The radios are native radio inputs, so a group is one Tab stop and the arrow keys change the choice. `useDialog` therefore skips an unchecked radio of a group with a checked one when it finds the first and last element of the Tab loop; otherwise the loop would end on an element that Tab never reaches. `useDialog` itself moves the focus for two kinds of Tab step, forward and backward. The first is a step to a link, because WebKit's own Tab skips links (commit `80765c2` of 2026-12-27). The second is a step from a `<summary>`, because WebKit's own Tab stays on a summary that a mouse click focused (commit `c674ba2` of the same day). Tests: `web/src/ui/useDialog.tab.test.tsx`, `web/e2e/rules-panel.spec.ts`. Each option and button is at least 44 px high. On a phone 320 px wide the dialog panel scrolls inside (`max-height: 92dvh`), and the page does not scroll.

**A game link** opens "Continue this game?" instead, also when it is pasted into the address bar while a game runs. A live online game is the exception: there the link changes nothing, and the address shows the live game again ([history](#history), "Online games"). It shows the ply of the position and the side to move, names the jump rule for a long-hop link ("Jump rule: Long hop"), the foreign-corner rule when it is not closed ("Foreign triangles: Open", `data-testid="link-camps"`) and the board size of the link, 4 or 5 rows ("Board size: 5 rows", `data-testid="link-rows"`), and offers to continue as the side to move, to continue as the other side, or to start a new game. While a game runs, it also offers to keep the current game; Escape does the same. A three-player link with `s` continues at once without this dialog, because it names its seats ([starting a variant](#starting-a-variant)). Every two-player link opens the dialog, with or without `h`. A three-player link without `s`, the address of an online game of three, opens the dialog too; until phase P6 builds its seat choices, the dialog offers only "Start a new game" and, while a game runs, "Keep my current game" for it (`decideContinuation` in `web/src/game/continuation.ts`, `continuesAtOnce` in `web/src/app/App.tsx`).

**Continuing any position.** The dialog is the place for every continuation: of a link, of a finished online game and of a saved online game ([P5 spec](plans/2026-12-10-online-game.spec.md#continuing-a-position)). Built on 2026-12-16 (UI slice 4 for "Continue from here", UI slice 5 for the rest). A two-player link without `h` gets the parts below; such a link is the address of an online game, of a saved game or of a game of two players on one device. A link with `h` keeps the dialog as described above.

- **A step control:** a small board of the chosen position, the value "Ply [k] of [n]" ("Halbzug [k] von [n]") and the buttons Back and Forward ("Zurück", "Vor"). At the first and the last choosable ply, the button that would leave the range is marked `aria-disabled` and ignores a click. It keeps the focus, because a `disabled` button that holds the focus drops it to the page. The text alternative of the board is "Position at ply [k]". A position with an outcome cannot be chosen. The dialog starts at the last position without one, so after a win on the board it starts one ply before the end (`choosablePlies` and `defaultStartPly` in `web/src/game/continuation.ts`, `web/src/ui/StepControl.tsx`). The two buttons against the engine continue from the chosen ply; "Continue as the side on move" means the side on move at that ply.
- **"Two players on this device"** ("Zu zweit an diesem Gerät"): a new local game with two human seats (`hotSeat(variant)`) from the chosen ply. Its address has no seats.
- **The online parts,** in a signal-URL build only. The local tier renders them into the prop `online` of `StartDialog` (`useContinueParts` in `web/src/online-shell/use-continue-parts.tsx`, `ContinueOnline.tsx` in `web/src/online/ui/`), so the dialog itself imports nothing of the online mode. "Challenge a contact" and the reload line read the stored consent themselves, which opens IndexedDB and sends nothing.
  - "Challenge a contact" ("Einen Kontakt herausfordern"), only while the online mode is on with the current consent. It keeps the moves up to the chosen ply in memory and opens the Online tab. There the banner "Continue from ply [k] with a contact" stands above the contacts, with "Cancel". "Challenge" on a contact then sends the challenge, in which the person is the host; from ply 1 on, the challenge is marked as continued and carries the start position. The click itself connects nothing; a tab that is offline shows "Go online" first. Leaving the Online tab drops the request.
  - "From your game with [name]" ("Aus deinem Spiel mit [name]") above the position, with the mark "AI" when the move that led to the shown position was made with AI help. It shows only for a game that "Open" of the finished games or the desync card opened in this page load, because the levels travel in memory, not in the address (`opened-game.ts`).
  - "Was this an online game? Go online to resume it." ("War das ein Online-Spiel? Geh online, um es fortzusetzen.") with the button "Go online". It shows only in the dialog that the page load opened after a reload or a restored tab (navigation type `reload` or `back_forward`), while the online mode is on and the tab is not online. The button is the activation click of owner decision D8 and opens the Online tab, which shows the stopped game with "Resume" and "End game".
- **"Continue from here"** ("Ab hier weiterspielen") opens the same dialog. During a live online game, the card "This position" offers it with a confirmation and opens a new tab, so the live game stays loaded and connected. This step counts as AI help until the person's next move ([guide levels](#guide-levels)). After the game, the button of the result card opens the dialog for the position on the board. After a desync, the result card shows two buttons instead, which open the dialog at the common position or at this side's own position.

The variant stays that of the source, because its moves may be illegal under another. Code: `decideContinuation`, `continueFrom` and `addressAt` in `web/src/game/continuation.ts`, `web/src/ui/StartDialog.tsx`, `web/src/app/App.tsx`. Tests: `web/src/ui/StartDialog.steps.test.tsx`, `web/src/app/App.continue.test.tsx`, `web/src/app/App.continue.online.test.tsx`, `web/src/online/ui/ContinueOnline.test.tsx`, `web/e2e/online-ui-saved.spec.ts`. Origin: owner decisions R4 and R5 of 2026-12-10; the [UI spec](plans/2026-12-15-online-ui.spec.md), flow 11. Rationale: one dialog answers "what would you have done here?" for every source, and a continuation copies moves and never writes into its source. Limits: a link with `h`, such as one that "Copy link" made in a local game, has no step control. The source line and the AI marks need the memory of the page load, so a reload or a pasted link shows neither.

**Saved online games.** Built on 2026-12-16 (UI slice 5). In a signal-URL build the page "Finished games" ("Beendete Spiele", `#/online/games`, `SavedGamesScreen.tsx` in `web/src/online/ui/`) lists the finished online games that this device holds, newest first. It reads the online database only (`readSavedGames()` in `web/src/online/contacts/store.ts`). It sends no request, loads no code of the network tier and needs no "Go online". So it works offline, in a second tab, with the online mode paused, and with the mode off and the data kept. While the device holds a finished game, the lobby shows the row "Finished games" with the count in every state, and "Online privacy" shows the same row while the mode is off.

- Each row names the co-player and how the game ended ("Grandma resigned", "You won", "You left"). It says whether the game was new or continued from a ply, when it ended, and until when the device keeps it ("Kept until"). A game whose contact was deleted with "Keep the games" keeps the name and says "Contact deleted".
- "Open" goes to the game's address without seats in this tab, which opens "Continue this game?" with the step control over every ply and the source line with the AI marks.
- "Copy link" copies the full address of the page with the game in the fragment, which holds the moves and the variant only. A browser that cannot copy shows the link as text instead.
- "Delete" removes the row at once and shows "Game with [name] deleted." with "Undo" in its place. The deletion is written when the person leaves the list, deletes another game or opens one; "Undo" writes nothing. Nothing is written when the page closes, so a page that closes first keeps the game.
- "Delete all finished games" asks first and cannot be undone; links that were copied keep working. When the list is empty afterwards, the app announces "All finished games deleted." ("Alle beendeten Spiele gelöscht.") and moves the focus to the heading "No finished games yet", because the button that held it has left the page.
- The online database keeps a finished game with all its moves for 90 days, at most 200, the oldest first also when the device runs short of storage ([online mode](online-mode.md#saved-games)). The app runs this sweep once per page load, when the code of the online screens loads. If storage pressure deleted games, the first visit of the list says so: "This device ran short of storage, so the app deleted the [n] oldest finished games." Games past 90 days or above 200 go without a notice.

Code: `SavedGamesScreen.tsx`, `saved-rows.ts`, `saved-sweep.ts` and `opened-game.ts` in `web/src/online/ui/`, `gameAddress()` in `web/src/online/game/address.ts`. Tests: `web/src/online/ui/SavedGamesScreen.test.tsx`, `saved-rows.test.ts`, `saved-sweep.test.ts`, `FinishedGames.rows.test.tsx`, `web/e2e/online-ui-saved.spec.ts`. Origin: owner decision R8 of 2026-12-10 (finished games keep all their moves, each available as a game link); the [UI spec](plans/2026-12-15-online-ui.spec.md), flow 12 and "Saved games without the online mode". Rationale: the games are the person's record, and reading them needs no server; an undo protects against a slip without a question before every delete. Limits: only a signal-URL build has the Online tab and so the list. A deletion that waits in memory is lost when the page closes, and the game then stays.

A seat of a `GameSetup` can also be `remote`: the seat of a co-player in an online game, whose moves arrive over the network, and in a game of three also the AI seat that the host's app computes. `humanVsRemote(humanSeat, variant)` in `web/src/game/setup.ts` builds such a setup, and the controller applies a move of that seat only through `play(move, { remote: seat })`. The start dialog does not offer it; an online game starts from a challenge ([online mode](online-mode.md)). The seat kind `neural-network` exists in `setup.ts`, and the controller does not play it yet.

#### Links of the dialog "New game"

The dialog "New game" covers the whole app, the header and the footer included, until a game starts. It holds links to the other screens, so that nobody has to start a game first to reach them. Two of the links stand in every build, the others depend on the build:

| Link | Place | Opens | Build |
|---|---|---|---|
| "About" ("Info") | beside the title | `#/about` | every build |
| "Online: with friends over the internet" ("Online: mit Freunden übers Internet"), with the line "Opens the online lobby. You stay offline until you select “Go online” there." | between the game mode and the rules panel | `#/online` | network build |
| "Open the network version" ("Netzwerk-Version öffnen"), with its notice | below the language row | the online lobby of the network version ([link to the network version](#link-to-the-network-version)) | offline build with `ML_ONLINE_APP_URL` |
| "Benchmark" | last line | `#/bench` | every build |
| "Privacy notice and imprint" ("Datenschutz und Impressum") | last line, after "Benchmark" | `#/privacy-notice` | network build |

- **A running game goes on.** When the person follows a link while a game runs, the app closes the dialog as "Keep my current game" does. Before the browser follows the link, the app writes the current position into the current history entry. Back and the tab "Play" then show the game at its current position, also if an engine moved while the other screen showed. [History](#history), "A move while another screen shows", describes this and the exception for the engine demo. The link to the network version leaves the app. There the app also writes the position first, and it closes the dialog directly after the click. Before the first game, Back and the tab "Play" open the dialog again. A click that opens a new tab or window, for example with Ctrl, leaves the dialog as it is.
- **Focus.** The focus moves to the heading of the target screen (`web/src/ui/useHeadingFocus.ts`), also when the code of that screen loads first. If the screen opens a dialog, such as the consent screen of the lobby, that dialog keeps the focus.
- **Nothing loads early.** The links are plain anchors. Before a click, the dialog loads no code of the online mode and sends nothing to the signalling service or to the host of the network version.

`StartDialog` gets the links that depend on the build as the props `onlineRow`, `appLink` and `privacyLink`, because the file is in every build and imports neither `web/src/online-shell/` nor `web/src/online-link/`. `App.tsx` fills them. The tests are in the table under [tests](#tests).

Origin: the owner could reach neither the online mode nor the documentation without starting a game first. The owner approved the design (variant A) on 2026-12-27; commit `8bed9de` of the same day built it. Limits: "Continue this game?" and the dialog of a broken link hold none of these links.

### Rules panel

The panel is a native `<details class="ml-rules">` (`RulesPanel` in `web/src/ui/StartDialog.tsx`), closed whenever the dialog opens. Origin: the owner's request of 2026-11-20 for a details area in the new-game dialog with all options of the engine, which stays clear despite the many options. The design is in the prototype of that day; the rules table is `web/src/app/start-rules.ts`.

**What it holds.** The engine has twelve rule switches (`RuleSet`). The panel lists eleven; `blockingStates` is left out, because its only usable value is `NONE` and `rules.md` defines no second value. Two families, each a `<section>` with a heading:

| Family | Adjustable (radio group) | Fixed (text row) |
|---|---|---|
| Moves | jump rule, foreign triangles | leaving the goal (not allowed), filling an opponent's goal (not allowed) |
| End of the game | ranking rule, only in a three-player mode: "Game ends" (default) or "Play for 2nd place" (`ranking-first`, `ranking-full`) | move limit, game without a winner (distance decides), repeated position (play goes on), other pieces in the goal (count) |

A fixed rule is a compact row of a `<dl>` (`FixedRule`): name and value on one line, about 33 px high (before: 48 to 110 px per row, 58 % of the panel body at 360 px in German, measured by the reviewers on 2026-11-20). The long explanation sits behind a small info button (`.ml-rules__more`, `aria-expanded`, `aria-controls`, a 44 px hit area that reaches over the row border); Tab reaches it, Enter and Space open and close it, and closed it takes no room. Rationale: the explanations are reference text, and the rules the person can change should stay prominent. A fixed rule has no radio, so nothing about it can be changed. In a two-player mode the ranking rule is a fixed row too, with the reason "Available with 3 players only". The move limit shows the value of the game the choice starts and follows board size and player count (200, 250, 300 or 375 plies; `choiceMoveLimit`, `moveLimit` in `web/src/game/variant.ts`).

**Why the other rules are text.** A rule is adjustable when the browser engines take a value for it. `moveLimit`, `repetition`, `drawHandling`, `blockadeRule` and `suicideMoves` need new plumbing that is not done: a field in `Variant` with `sameVariant`, `isDefault` and `variantKey`, a URL key, one more argument on every `Web.java` export, a new wasm export, rebuilds of the TeaVM and wasm engines, then rule logic in TypeScript (`hasWon`, `outcomeOf`, result texts) and cross tests. `leaveGoal` allowed has no C++ support, and the race table assumes it is forbidden. The panel shows the value in force so that it names every rule, and it is the place where a rule becomes a radio group when its plumbing exists: the rule gets an entry in `RULES`. Origin: the scout report of 2026-11-20 (Java and C++ engines, `Web.java`, `wasm_api.cpp`, `variant.ts`), which rates ranking as small and the others as medium to large. Limit: "all options of the current engine" is met as "all rules are shown", not "all rules can be changed".

**The summary.** The `<summary>` is at least 3.25rem high and has two lines or more. Line 1: a chevron, "Adjust rules" and, when a rule differs from its default, a count ("2 rules changed"). Line 2: "Standard rules", or one entry "Rule: value" per differing rule in panel order, joined with " · " ("Jump rule: Long hop · Foreign triangles: Open"), wrapped over as many lines as it needs (no line clamp: a returning player sees every changed rule from the closed panel; before, the third rule was cut off). Beyond `SUMMARY_MAX_ITEMS` (4) rules the rest is counted as "+N more" (`summaryItems` in `web/src/app/start-rules.ts`), in the text, so a screen reader reads it. There are three editable rules today, so the count does not show yet. `aria-describedby` points the summary at line 2, so a screen reader reads the current rules after the title. A ranking choice counts only while the mode has three players. The default option of a group carries the tag "default"; the legend of a group that differs carries "changed". The tag is text, not only colour.

**Reset.** "Reset to standard rules" (`data-choice="rules-reset"`) sets jump rule, foreign triangles and ranking back to their defaults and keeps board size, mode and seats. While nothing differs it is `aria-disabled="true"`, not `disabled`, so it keeps focus; a polite live region announces the reset.

**Options an engine cannot play.** The panel reads two sources, once per option value, with the variant that has that value. (1) The registered engines: an option that no engine declares to play (`supportsVariant` in `web/src/engines/registry.ts`; no declaration means every variant) is unavailable. It has a dashed border and `aria-disabled="true"` (not `disabled`, so the radio stays in the arrow-key sequence and its reason stays reachable), `aria-describedby` points at the reason line "No engine in this build plays ...", and a change event does nothing. No option is unavailable today: the three classical engines play every value. Without any registered engine (tests, start-up) every option is available. (2) The selected net engine: `evaluateSelection` (`web/src/engines/net/selection.ts`), the function behind the warning under the panel. An option is marked with a warning icon when the selected net engine or model warns for the variant with that value, but not for the variant with the default of the same rule, so the option is the cause. The condition is the same as the notice "the engine moves at random" of the play screen (`evaluation.usable` is false), so a warning that leaves the net playing (the CPU instead of the GPU) never marks an option. The option stays selectable; while it is selected, the reason line names the cause that the engine sheet names, from the same resolution (`resolveModel` in `web/src/engines/net/selection.ts`): "No model plays this rule" when nothing was chosen and no model fits (`no-model`), "The model you chose does not play this rule" when the person's model cannot play it and no other can (`model-variant-mismatch`). Before 2026-11-20 one text said "the model of the selected net engine" in both cases, although a net engine without a stored model has none; the review found that the dialog and the sheet then disagreed. The warning under the panel stays as it is.

**Where the choice goes.** `StartChoice` has the field `ranking`; `setupOfChoice` puts the three rules into the `Variant`, from there into the game link (`j=long`, `c=pass|open`, `r=full`), the net notices (`variantText` names "play for 2nd place") and the skill ledger (`variantKey`), as the jump rule and the foreign triangles did before. The start net warning and the panel take the variant from `variantOfChoice`.

**Keyboard and screen reader.** Tab order is DOM order: the link "About", board size, mode, seat group, the online row (network build), summary, the rule groups, reset, the buttons, "Keep my current game", the language row, the links at the end. Each group is one Tab stop and the arrow keys move inside it. Opening the panel leaves focus on the summary; the sheet then scrolls the panel to its top (`scrollIntoView`, no animation under `prefers-reduced-motion`), and the initial render does not scroll. Every target is at least 44 px high. With forced colours the panel and footer borders use `CanvasText`.

**Opening position.** The first focus goes to the primary button, which is sticky at the bottom edge. `useDialog` focuses it with `preventScroll` and sets the sheet's `scrollTop` to 0, so the sheet opens with its title and the board size in view (before, the focus scrolled the sheet down at 844 x 390 and 360 x 640 and hid the title).

**Option labels.** A label that is wider than its button ("Durchspringen" at 360 px, also next to the warning icon) breaks at a syllable (`hyphens: auto`; the page has `lang`) or, failing that, anywhere (`overflow-wrap: anywhere`) in `.ml-start__text`; the button grows in height, never below 44 px, and never wider than its column. Limit: automatic hyphenation depends on the browser's dictionary; without one the word breaks anywhere.

**Short landscape window** (`orientation: landscape` and height up to 32rem, a phone on its side). The footer is one row: the question stands left of the two buttons, with less padding, and takes under 20 % of the sheet at 844 x 390 (before: 28 %). Both buttons keep 44 px.

**Layout.** Below 40rem the sheet is a bottom sheet, from 40rem a centred dialog of at most 35rem; both have one column. Measured on 2026-11-20 with Playwright (Chromium and Firefox), `web/e2e/rules-panel.spec.ts`: collapsed, the Start button is inside the window without scrolling at 360 x 740, 390 x 844 and 1280 x 800; open, the footer stays inside the window at both ends of the scroll; no target is under 44 px, and nothing scrolls sideways. Limit: not measured on a real phone, and the new texts have had no review by a second agent.

Tests: `web/src/app/start-rules.ts` is covered through `web/src/app/start-choice.test.ts` (ranking), `web/src/ui/StartDialog.test.tsx` (panel, summary, reset, fixed rows and their explanation button, unavailable and warned options, the reason line against the sheet's evaluation), `web/src/app/App.variants.test.tsx` (the choice reaches the address) and `web/e2e/rules-panel.spec.ts`. `web/e2e/review-fixes.spec.ts` measures the review fixes at 360 x 640, 390 x 844, 844 x 390 and 1280 x 800 in German and English: opening position, option labels with and without the warning icon, compact fixed rows, the footer on a short landscape window, the full summary.

### Copy link

The button calls `navigator.clipboard.writeText`, which browsers offer only in a secure context (HTTPS or `localhost`). If that call fails or is missing, the button shows a read-only text field with the address selected, for copying by hand. The button is disabled during the engine-versus-engine demo and while the dialog is open.

## Game variants

The app plays two jump rules, two player counts, three foreign-corner rules and two board sizes, and each seat can be a human or an engine. In code, a **variant** is `{ jump: 'adjacent' | 'long'; players: 2 | 3; ranking?: 'first' | 'full'; camps?: 'closed' | 'pass-through' | 'open'; rows?: 4 | 5 }` (`web/src/game/variant.ts`). A missing `rows` means 4 rows; `rowsOf` reads it and `withRows` sets it, and `withBoardRows(setup, rows)` in `web/src/game/setup.ts` sets the size of a game setup. `variantKey` appends `-rows5` for 5 rows. The start and goal houses of each size come from `startHouses` and `goalHouses` in `web/src/board/cells.ts`. A missing `camps` means `closed`; `campsOf` reads it, `withCamps` sets it and drops the field for `closed`, so a variant without the field and one with `camps: 'closed'` are the same variant (`sameVariant`, `isDefault`). `variantKey` appends `-pass-through` or `-open` and leaves the keys of closed variants as they were. `withForeignCamps(setup, camps)` in `web/src/game/setup.ts` sets the rule of a game setup. `DEFAULT_VARIANT` is adjacent jumps with two players. The helpers are `isDefault`, `sidesOf`, `sameVariant`, `sideAt(ply, variant)`, `moveLimit(variant)` (200 plies for two players and 300 for three, on 5 rows 250 and 375) and `variantKey`. [Rules](rules.md) defines both jump rules and the three-player game. How the engines play the variants is described under [analysis API](#analysis-api) and in the [C++ README](../cpp/README.md), sections "Jump rule: the Halma long hop" and "Three players".

**Status.** The engine layer, the game controller, the game URL, the skill tracker (`web/src/skill/tracker.ts`, see [skill estimate](#skill-estimate)), the [start dialog](#start-dialog) and the play screen support the variants. The default game looks and plays as it did before the variants.

### Game setup

`GameSetup` (`web/src/game/setup.ts`) is `{ seats: Seat[]; variant?: Variant }`, with one seat per player. A missing `variant` means the default variant. Three constructors build the three game modes, and one level applies to all engine seats:

| Constructor | Game |
|---|---|
| `humanVsEngine(side, level, jump = 'adjacent')` | two players, one human, one engine |
| `hotSeatVsEngine(level, engineSeat = 2, jump = 'adjacent')` | three players, two humans on the same device, the engine on `engineSeat` |
| `humanVsTwoEngines(humanSeat, level, jump = 'adjacent')` | three players, one human, two engines |
| `hotSeat(variant)` | two players, two humans on the same device, no engine; its address has no seats ([addresses without seats](#addresses-without-seats)) |
| `humanVsRemote(humanSeat, variant)` | an online game of two or three players: one human, every other seat `remote` |

`engineVsEngine(level, jump)` builds the two-player demo. Functions that read a setup: `humanSeatsOf`, `engineSeatsOf`, `humanSeatOf` (the one human seat, or `null`), `humanSideOf` (two players only), `isDemo`, `isHotSeat`, `levelOf`, `variantOf` and `isSupported`. Functions that change a setup: `withLevel`, `withHumanSeat(setup, seat)` and `withAllEngines`. `controllerSeats(setup)` returns the list of `'human' | 'engine' | 'remote'` that the game controller takes; it accepts `remote` seats only beside exactly one human seat with no engine seat, and it refuses `neural-network` seats.

### Game controller

`GameController` (`web/src/game/game.ts`) holds the game and calls the engine. It takes `{ engine, nodes, seats?, variant?, enginePauseMs?, mode?, humanSide? }`. `mode` and `humanSide` are the older two-player options; `seats` and `variant` replace them. The state `GameState` holds `history`, `owner` (cell to seat: 0 to 2, or -1 for an empty cell), `sideToMove` (0 to 2), `legal`, `outcome`, `thinking`, `lastEngine`, `error`, `variant`, `seats` and `canSwap`.

- **Turns.** The side to move is `ply % players`. (Under full ranking a seat that is out is skipped; see the entry on the ranking rule below.) On a human seat the controller accepts `play(move)`; on an engine seat it calls `choose`. `isHumanTurn()` and `isEngineTurn()` tell which case applies. When two engine seats follow each other, they play one after the other.
- **Pause.** Between two engine moves in a row, the controller waits `enginePauseMs` so that the person can follow the board. The default is 350 ms for three players and 0 for two, so the two-player demo runs at engine speed. `cancel()` ends the pause. Tests pass 0.
- **Hot-seat.** When two human seats follow each other, the controller makes no engine call and no pause. The board does not turn; that is a matter for the UI, because the controller only reports `sideToMove`.
- **End of the game.** After each move the controller asks `Engine.outcome`. A win names the seat (`{ kind: 'win', winner }`). An end without a winner is `{ kind: 'move-limit' }` at the move limit, `{ kind: 'no-moves', side }` when the side to move has no legal move, and `{ kind: 'draw' }` otherwise (a repeated position). The controller also computes a win and the move limit directly from the board (`outcomeOf` in `web/src/game/board-state.ts`), so the result card (the notice at the end of a game) does not wait for the engine. The unit tests in `web/src/game/` and the cross-engine test `web/src/engines/variants.cross.test.ts` check that the board and the engines agree on every win.
- **Undo.** `undo()` takes back the last move and then every further move until a human seat is to move:
  - two players with one human: the human move and the engine answer;
  - one human and two engines: the human move and both engine answers;
  - hot-seat: one ply if the previous seat is human; otherwise the engine move and the human move before it, so that the same human is to move again;
  - no human seat: one move.

  Origin: the project owner asked for "undo to the previous human turn". Rationale: after an undo that stops on an engine seat, the engine would play the same move again at once, so the undo would seem to do nothing.
- **Ranking rule.** Under full ranking ([rules](rules.md#playing-on-for-second-place)), the seat to move and the seats that are out come from `playState(history, variant)` in `web/src/game/board-state.ts`, not from `ply % players`. `sideAt` in `web/src/game/variant.ts` assumes `ply % players` and holds only for games without finished seats. `playState` follows the engine (`Position.recordFinishers` and `nextActive`): after every move, each seat whose goal is filled under Definition 1 ([rules](rules.md), `blockadeRule`) finishes, checked in turn order from the seat after the mover up to the mover, while fewer than `players - 1` seats are out. The next seat to move is the first seat after the mover that is not out. Finished seats keep their pieces on the board, and these pieces block. `web/src/engines/ranking.cross.test.ts` compares `playState` with the C++ and the Java engine over whole seeded three-player games in both jump rules: the same seat to move and the same finished seats at every ply, and the same ranking. `GameState` adds three fields: `finished` (the seats that are out, by rank), `ranking` (all seats by rank once a full-ranking game is over, else `null`) and `canPlayOn`. The outcome of a full-ranking game is `{ kind: 'ranking', ranking: [a, b, c], reason }`. The reason is `'complete'` when two seats are out, `'move-limit'` when the move limit ended the game (the finished seats keep their ranks, the others are ranked by distance), and `'stalled'` after a repeated position or when a seat has no move.
- **Play on.** `continuePlay()` is allowed when `state.canPlayOn` is true: three players, ranking `'first'`, a win as outcome, a history shorter than the move limit, and no `remote` seat. Otherwise it rejects. The last condition exists since commit `57e1f47` of 2026-12-16: `continuePlay()` already refused every game with a remote seat, but `canPlayOn` did not say so, and the result card of an online game of three showed a "Play on for 2nd place" that did nothing (`web/src/game/remote.test.ts`). It switches the variant to ranking `'full'` and keeps the history and the seats. It tells the engine `newGame` with the new variant and replays the history, so the first winner keeps rank 1. Engine seats then play on at once, with the usual 350 ms pause; a human seat gets its turn as usual, and a finished human seat never gets one. Undo keeps `'full'` as long as the winning move stays in the history (the move after which the first seat finished). Taking back the winning move or an earlier move returns the game to `'first'`, because the game then has no winner. `newGame` without an explicit variant starts under `'first'`; `loadGame` takes the ranking from the variant of the link. The controller tests are in `web/src/game/game.ranking.test.ts`: a scripted engine for the verdicts and for undo, and the real C++ engine for a whole game from the fixture `PLAY_ON_WIN` in `web/e2e/fixtures.ts`.

- **Swap.** `canSwap` is true when the game has at most one human seat, so it is false in hot-seat; `swapSides` throws when `canSwap` is false. Two players: the human takes the other side. Three players with one human: `swapSides()` moves the human to the next seat, and `swapSides(seat)` moves the human to the named seat. The board stays as it is, and the engines continue from the position on their new seats.
- **Loading.** `loadGame(history, { humanSide?, seats?, variant? })` asks the engine whether the history is legal under the variant; if it is not, the current game stays unchanged. `newGame({ seats?, variant?, humanSide?, mode?, nodes? })` starts a game with other seats or another variant.

### Starting a variant

A variant game starts in one of three ways:

- **From the [start dialog](#start-dialog).** It offers every variant and game mode.
- **From a game link.** `#g=v1.&p=3&s=hee` starts a three-player game with the human on seat 0 at once, without a dialog, because the link names the seats. `#g=v1.&p=3` names no seats and opens "Continue this game?" ([addresses without seats](#addresses-without-seats)). A two-player long-hop link (`...&j=long`) opens the usual "Continue this game?" dialog and keeps the long-hop rule. A link whose moves are illegal under its variant is a broken link.
- **From the `initialSetup` property of the `App` component** (`web/src/app/App.tsx`). It takes a `GameSetup` and starts that game as soon as an engine is ready, without the start dialog. A game link in the address takes precedence. Tests use it.

During a variant game, "New game" opens the start dialog, the swap button is shown only when `canSwap` is true (at most one human seat), and the engine-versus-engine demo makes every seat an engine.

### What differs from the default game

- **Engines.** Only the browser engines play the variants ([the engines](#the-engines)). If a server engine is in use, `EngineSession` (`web/src/app/session.ts`, the object that chooses, loads and switches the engine of the play screen) loads a browser engine instead.
- **Analysis.** Move guides and the advantage indicator work for two and three players ([move guides](#move-guides)). The skill estimate is for two players only: in a three-player game the skill card is hidden and the skill tracker measures nothing. With the long hop, and with `pass-through` or `open` foreign corners, the skill estimate works, with the caveat under [skill estimate](#skill-estimate): `skillCalibrated` in `web/src/skill/estimate.ts` is true only for the adjacent two-player game with closed corners, so the card shows the note that the estimate is not calibrated. Limit: the skill tracker keeps one ledger of losses (see [skill estimate](#skill-estimate)) per jump rule, not per foreign-corner rule, so the losses of games under different foreign-corner rules mix. `web/src/app/App.variants.test.tsx` checks that a three-player game sends analysis requests only for the guides, with the guide node budget and three players.
- **Board size.** On 5 rows the engines play without race table and race play (`needsTable` in `web/src/engines/variant-args.ts` is true only for the adjacent two-player game on 4 rows), the server engines are unavailable, and no net model fits ([choosing a net engine](#choosing-a-net-engine)). The classical browser engines play the 5-row specs `BROWSER_ROWS5_SPEC` and its long-hop and three-player forms ([search and evaluation](search-and-evaluation.md#five-row-boards)). Their strength on 5 rows is not measured. At the same level a 5-row move takes 1.2 to 1.9 times as long as a 4-row move. The level node budgets are the same for both sizes (owner decision, 2026-11-20).
- **Board and play screen.** Three players get a third marble, seat names, a seats card and a result card that ranks three seats ([board and play screen for three seats](#board-and-play-screen-for-three-seats)). A long-hop game for two players looks like the default game.

### Board and play screen for three seats

Code: `web/src/ui/seat-view.ts` (marble and name of each seat, pure functions), `web/src/app/PlayScreen.tsx`, `web/src/ui/Board.tsx` and `web/src/ui/Panels.tsx`.

**Three marbles.** A is amber and plain, B is blue with a ring, C is pearl with a diamond. The pearl colours are the tokens `--ml-piece-c-*` in `web/design/tokens.css`. Colour is never the only cue: the marks differ in shape, and the lightness of pearl differs from amber and blue. `web/src/ui/seat-tokens.test.ts` computes the contrast from `tokens.css`: the pearl outline reaches 3:1 against the board, the diamond 4.5:1 on the marble, the pearl text colour 4.5:1 on the page, and pearl differs from amber and blue by at least 1.5:1 in lightness. The goal corner of each seat is drawn in the marble of that seat: plain sockets, sockets with a ring, or sockets with a diamond. On 5 rows the whole goal house of 15 cells gets these sockets. With three players on 5 rows, each start house shares its two vertex cells with the goal houses of the two neighbours ([rules](rules.md#three-players-shared-cells)). The board draws goal houses only, and goal houses never overlap, so every marked cell belongs to one seat and no neutral colour is needed. `web/src/ui/Board.rows5.test.tsx` checks 15 marked cells per seat.

**Play on for 2nd place.** After a win in a three-player game under first-winner rules, the result card shows the secondary button "Play on for 2nd place" (`data-play-on`, a text label, a normal `.ml-btn` of 44 px). The owner asked for it when an engine wins; the app also shows it when a person wins, which goes beyond that wish. It does not appear for two players, at the move limit or after a draw. A click closes the card, because the game has no outcome any more, and moves the focus to the main element (`tabindex="-1"`), so that the focus does not fall back to the page body. The status row has `role="status"`, so screen readers announce it; it says whose turn it is and that the game is for 2nd place ("Your move, game for 2nd place", "{player} to move, game for 2nd place", "{player} is thinking, game for 2nd place"). The seats card shows a rank badge ("1st") on each seat that is out (`data-rank-text`), and the move list shows the badge after the move that finished a seat. At the end, the result card lists the ranking from 1st to 3rd, each row with marble, name and the rank as text, so colour is not the only cue. Its headline is the win headline when two seats have finished, the move-limit headline at the move limit (the seats still playing then show their distance), and "No legal move" otherwise. The card is a status region, not a dialog; on a small screen it lies over the board and has the close button, as before. Tests: `web/src/app/App.playon.test.tsx` and `web/e2e/play-on.spec.ts`.

**Which seat gets which marble** (`seatViews`):

| Game | Marbles |
|---|---|
| two players | unchanged: the person amber, the engine blue; in the demo seat 1 is amber |
| three players, one person | the person amber; the engines blue and pearl, in seat order |
| hot-seat, and the three-player demo ("Engine vs. engine" pressed in a three-player game, so all three seats are engines) | seat 0 amber, seat 1 blue, seat 2 pearl |
| online game of three players, with three people or with an AI seat (P6 slice 7, 2026-12-18) | the local person amber; the two co-players, the AI seat included, blue and pearl, in seat order |

Rationale: the one person always finds their own pieces in amber, as in the two-player game. In hot-seat the marble follows the seat, so each of the two people keeps one marble through the game.

**Online games of three (planned, phase P6).** The help spec adds three things to this screen ([help spec](plans/2026-12-14-online-help-and-three-players.spec.md), "What each side shows"):

- **Badges.** The seats card shows next to each name, the person's own included, the help level in force: "No help", "Targets" or "AI help" ("Ohne Hilfe", "Zielfelder", "KI-Hilfe"). While the link to a co-player is down, that badge shows the last level received, marked "last known". The AI seat shows "AI player" with its strength instead of a level. A polite live region announces a co-player's change once.
- **The AI mark in the move list.** Every move made at the help level `ai` gets the mark "AI" ("KI") after its move text, with the accessible name "made with AI help"; moves at `targets` or `none` get no mark. The moves of a continued game's start position show as the start position. The same marks appear in a saved game, and the result card counts each person's moves with AI help.
- **The marbles** of the row above.

The same badges and marks apply to an online game of two players. Status on 2026-12-15: the levels travel and are stored with each move (`web/src/online/game/levels.ts`), but `Panels.tsx` and `seat-view.ts` show no badge and no mark yet. Origin: owner decisions R11 and R12 of 2026-12-14; the badge on the own name, the marks on `ai` moves only and the marbles are proposals of the help spec. Rationale: the person sees what the co-players read about them, before it surprises anyone.

**No board rotation.** In a two-player game the board turns so that the person's corner is at the bottom. A three-player game never turns the board. Rationale: in hot-seat two people share one board, so no orientation suits both. Limit: the game with one person against two engines is not turned either; no reason was recorded for that case.

**Names.** Seats are numbered 1 to 3 in the texts. The one person is "Player 2 (you)", an engine "Player 1 (engine)", and a person in hot-seat plain "Player 1". The accessible names of pieces follow: "player 3 piece", "your piece, player 2", "player 3 piece, engine". In the three-player demo the names are the colours ("Amber", "Blue", "Pearl").

**Status bar** (the row above the board that says whose turn it is). The one person sees "Your move" on their turn. Every other turn shows "{player} to move", and while an engine searches "{player} is thinking", with the marble of that seat pulsing. On an engine seat's turn the board takes no input. Between two engine moves in a row the controller pauses 350 ms ([game controller](#game-controller)).

**Seats card.** A list of the three seats with marble and name; the seat on move is marked "to move". In hot-seat the card adds "Pass the device on after each move." The move list shows three moves per row, one round of the game.

**Keyboard.** The board has one Tab stop. After every change of the legal moves, the Tab stop returns to the first movable piece of the seat to move, unless the cell used last can still move. If the keyboard focus is inside the board when the turn comes back to a person and the focused cell cannot move, the focus moves to the Tab stop. Rationale: in hot-seat the piece that moved last belongs to the other person and cannot move, so a Tab stop left there would point at nothing useful.

**Result card.** A win names the seat: "Player 3 (engine) wins", "You win" for the one person, and the colour in a demo ("Pearl wins"). At the move limit (200 plies for two players, 300 for three; on 5 rows 250 and 375) the card names no winner and lists the seats by an approximate distance to the goal, closest first. The distance of a seat is the sum of the hex distances of its pieces to the tip of its goal corner (`approximateDistance` in `web/src/ui/board-model.ts`). The marker "closest" goes to the single leader; on a tie no seat gets it. For two players the card lists amber first and puts the marker "ahead" on the side with the smaller distance. Rationale for the approximation: the engine measures the distance with its own code, which the `Engine` interface does not expose, so this figure only orders the seats; it is not the figure the engine scores with. The engines name no winner at the move limit either ([three players (TeaVM engines)](#three-players-teavm-engines)).

**Controls.** The swap button appears only when `canSwap` is true, so not in hot-seat. In a three-player game the move guide levels and the advantage indicator are available ([move guides](#move-guides)), and the card adds, at the level "With evaluation", a note on how to read the scores ("With three players, each mark compares a move of the player to move with the best move. …", key `guides_note_three`). The skill card is hidden, because the skill estimate is for two players only. With the long hop (two players) the skill card stays and shows the note that the estimate is not calibrated ([skill estimate](#skill-estimate)).

Tests, with paths relative to `web/src/`: `game.variants.test.ts`, `setup.variants.test.ts`, `variant.test.ts` (in `game/`: controller, setup, board state), `app/game-url.variants.test.ts`, `app/App.variants.test.tsx`, `engines/variants.test.ts` and `engines/variants.cross.test.ts` (whole games on all three browser engines). The tests of the start dialog and the three-seat screen are listed under [tests](#tests). The browser tests are `web/e2e/variants.spec.ts` and `web/e2e/start-dialog.spec.ts`.

## The engines

| Engine id | Language, compiler | Shipped files | Size raw (gzip) | Browser needs |
|---|---|---|---|---|
| `cpp-wasm` (fallback without Wasm GC) | C++, Emscripten 6.0.9 | `engines/cpp/engine-cpp.js`, `engine-cpp.wasm` | 332,585 bytes (119,979) | WebAssembly; no threads, no `SharedArrayBuffer` |
| `java-wasmgc` (default) | Java, TeaVM 0.16.0, Wasm GC target | `engines/java/engine-java.wasm`, `engine-java.wasm-runtime.js` | 609,221 bytes (208,705) | Wasm GC and the final version of WebAssembly exception handling, which TeaVM's output uses: Chrome 137, Firefox 131, Safari 18.4 according to MDN |
| `java-js` | Java, TeaVM 0.16.0, JavaScript target | `engines/java/engine-java.js` | 337,073 bytes (123,277) | any current browser |
| `net-wasm` | Java search (TeaVM) with a C++ forward pass, Emscripten | `engines/net/engine-net.wasm`, `engine-net.wasm-runtime.js`, `engine-net.js`, and `engine-net-nn-<flavour>.js`, `.wasm` for the flavours `relaxed`, `simd` and `scalar` | 1,342,075 bytes (473,920); a typical load fetches 228,475 bytes gzip, plus the model | WebAssembly and Web Workers; see [net engines](#net-engines) |
| `net-webgpu` | as `net-wasm`, forward pass in WebGPU | the same files as `net-wasm` | the same as `net-wasm` | WebGPU for the GPU; without it the CPU forward pass plays |
| `server:browser` | Java on the server | none | | server engines build |
| `server:best` | Java on the server, `BEST_SPEC` | none | | server engines build, and the server has `rows1.bin` |
| `server:net` | Java on the server, network player (MCTS) | none | | server engines build, and the server has a weights file |

The sizes come from `web/public/engines/engines.json` of the build of 2026-11-19 (the sizes grew with the long-hop and three-player code). `scripts/web/engines-manifest.zsh` writes this file with raw size, gzip size and SHA-256 of every shipped file, and the UI and the benchmark read the sizes from it.

All three browser engines and `server:browser` play `BROWSER_SPEC` with the node budget appended (`BROWSER_SPEC,nodes=N`). The full player specification is fixed inside each engine, not in the UI, because a different transposition-table size changes the search and with it the moves.

`web/src/engines/registry.ts` checks for Wasm GC with `WebAssembly.validate` on a 13-byte module that declares one struct type. If the check fails, the engine picker shows `java-wasmgc` as unavailable and the session starts with `cpp-wasm`; `java-js` stays selectable. The session starts with the first available engine in the order `java-wasmgc`, `cpp-wasm`, `java-js` ([ADR 0003](adr/0003-teavm-default-engine.md)). An engine definition in the registry may also declare `supportsVariant(variant)`. `describeEngines(manifest, variant)` then marks an engine that cannot play the variant as unavailable with the reason `variant`, and the engine sheet says "This engine plays only the standard game." The three browser engines play every variant; the server engines play only the default variant. Before the next game starts, `EngineSession.setVariant()` (`web/src/app/session.ts`) lists the engines again for that game's variant; if the engine in use cannot play it, the session loads the first engine that can.

The two net engines are described in [net engines](#net-engines). Their search is the Java MCTS compiled by TeaVM; the C++ port supplies only the forward pass of the network.

### The server engines

`app/src/main/java/sternhalma/app/GameEndpoint.java` has three methods, each called as `POST /connect/GameEndpoint/<method>`:

- `engines()`: the list of server engines. `browser` always; `best` when the server finds `rows1.bin`; `net` when the property `sternhalma.app.weights` names a readable safetensors weights file.
- `legalMoves(history)`: the legal moves after the history.
- `choose(engineId, history, nodes)`: replays the history, creates a fresh player, searches and returns the same fields as `ChooseResult` ([the engine interface](#the-engine-interface)). The node budget must be between 1 and 5,000,000. A semaphore limits concurrent searches to the number of CPU cores.

The server engines play only the default variant (adjacent jumps, two players, closed foreign corners, 4 rows), because `GameEndpoint` has no field for the jump rule, the player count or the board size. In `newGame`, `legalMoves`, `choose`, `analyse` and `outcome`, the adapter (`web/src/engines/server/client.ts`) rejects every other variant with the code `unsupported` before it calls the server. For the default variant, the adapter computes `outcome` itself from the board rules (a win, the move limit, no legal move).

The server is stateless: no transposition table carries over between calls. The `net` player turns the node budget into `nodes / 100` simulations, at least one.

## The engine interface

`web/src/engines/engine.ts` defines it:

```ts
export interface Engine {
  readonly info: EngineInfo;
  init(onProgress?: (p: Progress) => void): Promise<LoadReport>;
  newGame(setup: GameSetup): Promise<void>; // setup: { nodes: readonly number[]; variant?: Variant }
  legalMoves(history: readonly number[], variant?: Variant): Promise<number[]>;
  choose(history: readonly number[], signal?: AbortSignal, variant?: Variant): Promise<ChooseResult>;
  analyse(history: readonly number[], moves: readonly number[] | null, nodes: number, signal?: AbortSignal, variant?: Variant): Promise<AnalysisResult>;
  outcome(history: readonly number[], variant?: Variant): Promise<EngineOutcome>;
  dispose(): void;
}

// EngineOutcome = { kind: 'ongoing' } | { kind: 'win'; winner: 0 | 1 | 2 } | { kind: 'draw' }
```

A move is one number: `from | (to << 8)`, with cell ids 0 to 120 as in `engine/src/main/java/sternhalma/engine/Move.java`. The C++ port uses the same ids.

Rules behind the interface:

- **The move history is the game state.** `choose` and `legalMoves` take every move since the start position, and the engine replays them. The search needs the earlier positions to handle repetitions, and a game has at most 200 plies (300 with three players), so the replay is cheap. Between calls of one game the engine keeps one player per seat, so the transposition table carries over. `newGame` drops the players. After an undo the UI calls `newGame` and continues.
- **Switching the engine keeps the game.** `web/src/app/switchable-engine.ts` swaps the engine behind the game controller (`GameController` in `web/src/game/game.ts`, which holds the history and calls the engine); the new engine replays the history on its next call.
- **The variant is an argument.** `legalMoves`, `analyse` and `outcome` replay the history under the `variant` they receive (default: adjacent jumps, two players), so they do not depend on a running game. `newGame(setup)` takes `setup.variant` and one node budget per seat in `setup.nodes`: two entries for two players, three for three; a missing entry repeats the one before it. `choose` plays for the side to move under the variant of the last `newGame`; a `variant` argument that differs from it is an error with the code `internal`. After it restarts its worker, `WorkerEngine` (`web/src/engines/client.ts`) calls `newGame` again with its variant. `outcome` says whether the game after the history goes on, was won (by seat 0, 1 or 2) or ended without a winner (`draw`: the move limit, a repeated position, or a side without a legal move); it rejects an illegal history with `illegal-history`. An engine that cannot play a variant rejects the call with the code `unsupported`.
- **Only one variant uses the race table.** Only the adjacent two-player game reads it. Long-hop and three-player games have no race play, so `newGame`, `legalMoves`, `choose` and `outcome` work for them before a table is installed, and ignore an installed one. The adjacent two-player game still fails with `internal` ("the race table is not installed") until `installTable` has run.
- **Cancel means terminate.** No engine can stop a search early. When the `AbortSignal` fires, `web/src/engines/client.ts` terminates the worker and starts a new one. The main thread keeps the table bytes, so the restart does not download them again.
- **The board does not come from the engine.** The UI draws the board from `web/src/board/cells.generated.json` before any engine has loaded. A browser test compares this file with the cell coordinates of the C++ module.
- **Jump paths are for display only.** `web/src/board/path.ts` finds the chain of jumps for the move animation by a breadth-first search over the board. Which moves are legal always comes from `legalMoves`.

`ChooseResult` reports the move, score, search depth, nodes, wall time, whether the move came from race play (the race table, without search), and `rows1Requests`. `rows1Requests` must stay 0: it counts requests for `rows1.bin`, which the browser engines must never make (ADR 0001).

## The worker protocol

`web/src/engines/protocol.ts` defines it. Each request carries an `id`; the worker answers with exactly one reply with the same `id`. Progress events during `init` carry the `id` of the running request.

| Request `type` | Fields | Reply `result` |
|---|---|---|
| `init` | `assets` (URLs of engine files, table manifest, table), `table` (bytes the main thread already holds, transferred, or `null`) | `LoadReport` |
| `newGame` | `setup.nodes`: node budget per seat (two or three entries); `setup.variant` (optional) | `null` |
| `legalMoves` | `history`, `variant` (optional) | `number[]` |
| `choose` | `history`, `variant` (optional: the variant of the last `newGame`) | `ChooseResult` |
| `outcome` | `history`, `variant` (optional) | `EngineOutcome` |
| `bench` | `plies`, `nodes`, `variant` (optional) | `BenchResult` (the benchmark game, played inside the worker) |

A failed request replies with `ok: false` and an `EngineError` with an English message for logs and one of these codes, which the UI maps to a translated text:

| Code | Meaning |
|---|---|
| `table-checksum` | the table bytes do not match the SHA-256 in the manifest or in the table header |
| `table-truncated` | the table or its manifest is shorter than expected |
| `table-trailing` | the table has extra bytes at the end |
| `table-magic` | the bytes are not a table file (for example an HTML error page) |
| `wasm-gc-unsupported` | the browser cannot run the Wasm GC engine |
| `illegal-history` | the history contains an illegal move |
| `rows1-requested` | the engine asked for `rows1.bin` |
| `unsupported` | the engine cannot do this: a server engine asked for a variant other than the default, or analysis for three players |
| `aborted` | the request was cancelled |
| `internal` | anything else |

## Analysis API

`Engine.analyse(history, moves, nodes, signal?, variant?)` scores candidate moves after a history and returns an `AnalysisResult`:

- `moves`: the scored moves. If the call passes `null`, these are all legal moves in the order of `legalMoves`; otherwise the given subset.
- `scores`: one score per move, in the order of `moves`.
- `position`: the best of `scores`, so the value of the position for the side to move (the best of the subset if a subset is given).
- `nodes`: the nodes searched for all moves together; `ms`: the wall time inside the worker.

The worker request has the type `analyse` with the fields `history`, `moves` and `nodes`; the reply is an `AnalysisResult`. Error codes, in addition to those of [the worker protocol](#the-worker-protocol): `illegal-move` (a move is not legal, or the list is empty), `illegal-history` (the game is over or the history is invalid) and `internal` (`nodes` is less than 1). An abort works as for `choose`: the client terminates the worker and starts a new one. The server engines reject the call with the code `unsupported`, because `GameEndpoint` has no analysis method yet. `rows1Requests` stays 0 as for `choose`.

**Method.** For each move, the engine makes the move, searches the resulting position with the full node budget and negates the score. The budget therefore applies per scored move. The search runs in a separate analysis player, not in the game players. It has its own transposition table of 2^16 entries, which the engine clears before every move, so a score depends neither on earlier calls nor on the order of the moves. Its specification is `BROWSER_SPEC` without race play (`race=1,racerows=2` removed), plus `tt=16`. A player specification is a comma-separated list of options: `race=1` turns on race play, `racerows=2` selects the table `rows2.bin`, `tt=N` sets a transposition table of 2^N entries, and `nodes=N` sets the node budget. Because the game players stay untouched, `choose` results and the benchmark fingerprint do not change; a test runs an analysis between every two moves and checks this. The three browser engines return identical scores for the same position and budget. The code is in `shw_analyse` in `cpp/src/wasm/wasm_api.cpp`, in `WebCore.analyse` in `teavm-web/`, and in `web/src/engines/cpp/core.ts` and `web/src/engines/java/core.ts`.

**Jump rule (TeaVM engines).** `WebCore` and the `Web` facade in `teavm-web/` play either jump rule of [docs/rules.md](rules.md) ("Jump rule"): `adjacent` (default) or `long` (Halma long hop). Every facade entry point that replays a history or searches takes the rule as a string argument: `newGame(nodes0, nodes1, jump, players, nodes2)`, `legalMoves(history, jump, players)`, `choose(history, jump, players)`, `analyse(history, moves, nodes, jump, players)`, `bench(plies, nodes, jump, players)` and `outcome(history, jump, players)`. The `players` argument is described under [Three players](#three-players-teavm-engines). `"adjacent"`, `""` and `null` mean `adjacent`, `"long"` means `long`, and any other text fails with `error internal`. The TeaVM JavaScript target does not turn a missing argument into `null` (it arrives as `undefined` and fails), so the caller always passes the argument. The rule applies to the whole call: the history is replayed under it, so a move that is legal only with a long hop, sent with `adjacent`, gives `error illegal-history`. A game plays one rule: `choose` with a rule other than the one of the last `newGame` gives `error internal`; call `newGame` again.

For `long`, the game players use `BROWSER_LONG_SPEC` and the analysis player uses `BROWSER_LONG_SPEC,tt=16`. Both have no race play and no race evaluator, because the race table counts single jumps only. `long` therefore needs no table: it works before `setTable` and ignores an installed one, and `choose` always reports `raceMove` 0 and `rows1Requests` 0. `adjacent` is unchanged and still fails with `error internal` ("no table installed") before `setTable`. `analyse` does not depend on the rule of the current game. Scores of `long` use the same scale and mate bounds as above, but they come from the weaker evaluator `linear-r3`, so they are not comparable with `adjacent` scores. The C++ engine plays both rules through `shw_game_new2(jump, players)` and `shw_player_new(nodes, jump)` ([C++ README](../cpp/README.md), section "Jump rule: the Halma long hop"). For long-hop games, the three browser engines give the same moves, scores, node counts and outcome; `web/src/engines/variants.cross.test.ts` checks this by playing whole games on all three engines without a race table.

#### Three players (TeaVM engines)

**Foreign-corner rule.** After `ranking`, every entry point of the Java facade takes one more String argument `camps`: `"closed"` (also `""` and `null`), `"pass-through"` or `"open"` ([rules](rules.md#foreign-corners)), for example `legalMoves(history, jump, players, ranking, camps)`. Pass it always: the TeaVM export fails on an omitted String argument. A game keeps its rule: `choose` with another rule than the one of the last `newGame` gives `error internal`. The net facade `WebNet` (`teavm-net/src/main/java/sternhalma/webnet/WebNet.java`) takes it as the last argument of `create`, `legalMoves` and `outcome`. The C++ engine offers `shw_game_new4(jump, players, ranking, camps)` with `camps` 0 closed, 1 pass-through, 2 open, and `shw_foreign_camps()`; `shw_game_new3` and the older entry points start closed games. Race play is off under `pass-through` and `open`, so those games ask the race table nothing; the adjacent two-player game still needs the table to start, because its players are built with race play. Tests: `web/src/engines/camps.cross.test.ts` (the C++, TeaVM Wasm GC and TeaVM JavaScript engines and the TypeScript move generator of the tests (`tinyLegalMoves` in `web/src/engines/testing/tiny-moves.ts`) give the same move lists on seeded random games of both rules, both jump rules and both player counts; the engines choose the same moves with the same scores and node counts), `cpp/wasm/test/camps.mjs`, `teavm-web/src/test/java/sternhalma/web/WebForeignCampsTest.java`.

**Board size.** After `camps`, every entry point of the Java facade takes one more String argument `rows`: `"4"` (also `""` and `null`) or `"5"` ([rules](rules.md#board-size-triangle-rows)); any other text fails with `error internal`. Pass it always, as for `camps`. A game keeps its size: `choose` on a board other than the one of the last `newGame` gives `error internal`. On `"5"` the game and analysis players are the 5-row specs without race play, so a 5-row game needs no table. The net facade `WebNet` takes `rows` as the last argument of `create`, `legalMoves` and `outcome`. A search runs only with a network that lists the board size of the game: `setWeightsInfoRows(planes, valueWidth, rows)` names the sizes of the network (the value of its metadata key `triangle_rows`), and `setWeightsInfo`, a 4-row network, fails with the code `unsupported` after `create` on `"5"`. The C++ engine offers `shw_game_new5(jump, players, ranking, camps, rows)`, `shw_triangle_rows()`, `shw_move_limit()`, `shw_player_new_rows` and `shw_player_new3_rows` ([C++ README](../cpp/README.md), section "Search and the wasm API on 5-row boards"); its adapter in `web/src/engines/cpp/core.ts` starts every game with `shw_game_new5`, and a legal-move buffer holds 1,815 moves. The TypeScript cores pass the size with `rowsArg(variant)` (`web/src/engines/variant-args.ts`). Tests: `web/src/engines/houses.cross.test.ts` (the start owners of the C++ engine equal the house sets of `web/src/board/cells.ts`), `cpp/wasm/test/rows5.mjs`, and the Java tests of `teavm-web` and `teavm-net`.

**Ranking rule.** Every facade entry point takes a String argument `ranking`, the last one before `camps`: `newGame(nodes0, nodes1, jump, players, nodes2, ranking)`, `legalMoves(history, jump, players, ranking)`, `choose(history, jump, players, ranking)`, `analyse(history, moves, nodes, jump, players, ranking)`, `evaluate3(history, jump, ranking)`, `bench(plies, nodes, jump, players, ranking)` and `outcome(history, jump, players, ranking)`. The value is `"first"` (also `""` and `null`) or `"full"` (play on for 2nd place, see [rules](rules.md#playing-on-for-second-place)); pass it always, as for `jump`. The other signatures in this document omit it. A game keeps its ranking rule: `choose` with another rule than the one of the last `newGame` gives `error internal`. `outcome` answers as before under `"first"` and with two players: `ok ongoing`, `ok win <side>` or `ok draw`. Under `"full"` with three players it answers `ok ongoing` while nobody has finished, `ok ongoing finished <mask>` after the first finisher (`mask` is a decimal bit set, bit p set for seat p; while the game runs, one bit is set), and `ok ranking <a> <b> <c>` when the game is over, the seats by rank. Such a game never ends in `draw`. The C++ engine offers the same through `shw_game_new3(jump, players, ranking)`, `shw_ranking_rule()`, `shw_rank(i)` and `shw_finished_mask()`; `shw_legal_moves` returns no moves once the game is over ([C++ README](../cpp/README.md)). On the TypeScript side `Variant.ranking` is an optional `'first' | 'full'`, with the helpers `rankingOf`, `playsOn` and `withRanking` in `web/src/game/variant.ts`; the engine outcome `ongoing` carries `finished`, and a new kind `ranking` carries the seats by rank. The [game URL](#format) carries the rule as `r=full`, and the [game controller](#game-controller) switches to it with `continuePlay`. `sideAt` assumes `ply % players` and is wrong under full ranking; use `playState`.

The `players` argument of every entry point above is the string `"2"` or `"3"`; `""` and `null` mean `"2"`, any other text fails with `error internal`. Pass it always, as for `jump`. Two-player behaviour and the benchmark fingerprint do not change.

- **`newGame(nodes0, nodes1, jump, players, nodes2)`** returns `ok`. For `"3"` it creates one `ThreePlayerPlayer` per seat (spec `BROWSER_3P_SPEC` or, for `long`, `BROWSER_3P_LONG_SPEC`, with `nodes=` set per seat), each with its own transposition table. A `nodes2` of 0 or less means `nodes1`. For `"2"`, `nodes2` is ignored; pass 0.
- **`choose`, `legalMoves`, `bench`** replay the history on the default rules for that player count (300 plies for three players) and the given jump rule. For three players `choose` returns the same fields as for two, with `raceMove` 0 and `rows1Requests` 0; the score is the paranoid score from the mover's view. Three players need no table. A game keeps its player count: `choose` with another count than the one of the last `newGame` gives `error internal`.
- **`analyse(history, moves, nodes, jump, "3")`** works for three players and replies with the same fields as for two (`ok <nodes> <ms> <rows1Requests> <moves> <scores>`). Each requested legal move is made, and a dedicated `ThreePlayerPlayer` searches the resulting position with `nodes` nodes. Its specification is `BROWSER_3P_SPEC`, or `BROWSER_3P_LONG_SPEC` for `long`, with nothing that depends on the machine. Its table of 2^16 entries is cleared before every move, so a score depends only on the position, the move and the budget. The search takes the mover as root player (paranoid: the mover maximises, both others minimise; `ThreePlayerSearch.searchAfter` and `searchAs`), so the score is the mover's paranoid score and is not negated. Mate scores count from the position before the move: a move that wins at once scores 999,999 (depth 0, 1 node), and a move after which the next seat wins at once scores -999,998. The scores have the same units as for two players: the mean over both opponents of the linear "own minus opponent" evaluation. The logistic scale `score / 80` of the [scores](#analysis-api) below is not calibrated for three players: no fit was made, and with three seats a random winner wins 1 time in 3, so only the differences between moves and their ranking carry meaning. In TypeScript, `position` is the best score. Three players need no table. Error codes are as for two players. The net and server engines still reject `analyse` with `unsupported`; for the net engines the app asks a classical engine instead ([analysis for the net engines](#analysis-for-the-net-engines)). Move guides and the advantage indicator use `analyse` and `evaluate3` for three players; the skill estimate stays off.
- **`evaluate3(history, jump, ranking)`** is new. It replies `ok <e0> <e1> <e2>`: three integers, one per absolute seat (the index is the seat number), higher is better for that seat. Each is the static leaf evaluation of the three-player search for that seat: the mean over both opponents of the linear evaluation, by integer division by 2, without the tempo term (the side-to-move bonus of the linear evaluation, see [search and evaluation](search-and-evaluation.md#three-player-browser-player)). There is no search and no table, and the side to move plays no part. Under full ranking a finished seat holds a rank constant (1,000,000 for first, 500,000 for second, -1,000,000 for the seat left last). The C++ engine has `shw_evaluate3(int32_t* out3)`, which returns 0, or -1 for a two-player game. In TypeScript, `Engine.evaluate3?(history, variant)` exists on `cpp-wasm`, `java-wasmgc` and `java-js`; it rejects with `unsupported` for two players and on the net and server engines (the app routes the net engines' calls as described in [analysis for the net engines](#analysis-for-the-net-engines)).

  Why a static evaluation and not a search: `ThreePlayerEvaluationStudy` (`search/src/test/`) measured how well each predicts the winner. Per jump rule it played 60 games: 12 random plies, then three three-player players (`ThreePlayerPlayer`, spec prefix `ab3`, see [Three-player browser player](search-and-evaluation.md#three-player-browser-player)) with 1,000 nodes each. At plies 45, 75 and 105 it took the vector and checked whether the seat with the best value won. Chance level is 1 in 3 (0.333).

  | Rule | Ply | Static: winner predicted | Static: mean rank of the winner | Depth-2 search: winner predicted | Depth-2 search: mean rank of the winner |
  |---|---|---|---|---|---|
  | adjacent | 45 | 0.500 | 1.633 | 0.567 | 1.567 |
  | adjacent | 75 | 0.600 | 1.450 | 0.550 | 1.550 |
  | adjacent | 105 | 0.683 | 1.383 | 0.683 | 1.400 |
  | long | 45 | 0.650 | | 0.617 | |
  | long | 75 (55 games) | 0.818 | | 0.727 | |
  | long | 105 (3 games) | 0.667 | | 0.667 | |

  Few long-hop games last 105 plies, so the last row rests on 3 games. The static evaluation is equal or better at 5 of 6 checkpoints and costs no nodes.
- **TypeScript and C++.** `analyse` works for three players on `cpp-wasm`, `java-wasmgc` and `java-js`, and on the fake engine of the tests (its fake scores give 30 points per row gained). The C++ module answers `shw_analyse` for three players as for two, with the codes -1 illegal move, -2 game over, -3 capacity too small, -4 player not created and -5 `nodes` < 1; the former -3 for three players is gone. `web/src/engines/variants.cross.test.ts` checks that the three engines give identical `analyse` scores and nodes and identical `evaluate3` values for three players, adjacent and long, at plies 0, 1, 7, 30 and 75, and for a subset of moves in another order. Java writes the golden file `search/src/test/resources/three-player-analyse-golden.tsv` (26 positions, 2,000 and 5,000 nodes, every legal move), and the C++ test `three_player_search_test` reproduces it bit for bit.
- **`outcome(history, jump, players)`** returns `ok ongoing`, `ok win <side>` (side 0, 1 or 2) or `ok draw`. A `draw` is every end without a winner: the move limit, repetition and a side without a legal move. At the move limit the rules score the game by distance, which names no winner, so the facade does not either. A history that is illegal gives `error illegal-history`.
- The call with a finished game: `legalMoves` returns an empty list, `choose` gives `error illegal-history`.

The code is in `WebCore.newGame3`, `WebCore.outcome` and the `Web` facade in `teavm-web/`; the player is described in [Three-player browser player](search-and-evaluation.md#three-player-browser-player).

**Scores.** The unit is the same as for `ChooseResult.score`. A score is always seen from the side that makes the move, and higher is better. A move that wins at once scores 999,999 (the mate value 1,000,000 minus one); a move that allows the opponent to win with the next move scores -999,998. In race positions, `choose` reports 0 for a move from race play, because race play does not search. The analysis player has no race play and searches such positions like any other, so its scores there are meaningful.

| Band | Range of \|score\| | Source of the leaf values |
|---|---|---|
| ordinary | below 5,000 | linear evaluation; about 30 points per step towards the goal corner |
| race | 5,000 to below 999,000 | race table; 200 points per race move |
| win | 999,000 and above | a forced win was found |

In the ordinary band, a logistic fit gives the probability that the side to move wins as 1 / (1 + exp(-score / 80)): 100 points are 78 %, 200 points 92 %, 300 points 98 %. The fit comes from 4,407 positions of 60 self-play games with 1,000 against 20,000 nodes, so the strength gap inflates these rates. Scores of one position vary by about 20 points between budgets. `web/src/engines/analysis.ts` exports `SCORE` (the band constants), `scoreScale = 80`, `advantage(score)` (tanh(score / 160), which equals 2 × win probability − 1, a value from -1 to 1), `scoreBand`, `scoreLoss`, `GUIDE_NODES = 4000` and `SKILL_NODES = 20000`.

**Speed.** On `cpp-wasm`, all 68 legal moves of a mid-game position take about 0.1 to 0.2 s at `GUIDE_NODES` (4,000 nodes per move, for the [move guides](#move-guides)) and about 0.7 s at `SKILL_NODES` (20,000 nodes per move, for the [skill estimate](#skill-estimate), which runs in the background). These figures come from the comments in `analysis.ts`; the measurement setup is not recorded.

For three players, all legal moves of a mid-game position at `GUIDE_NODES` take 67 to 106 ms on `cpp-wasm` from ply 15 to 105 (47 to 66 moves), and 157 to 337 ms on the TeaVM engines at plies 20 to 60. These figures were measured on 2026-11-20 in Node on a developer machine, so a browser may differ. The guide budget is therefore the same for three players.

**Tests.** `web/src/engines/testing/analysis-suite.ts` runs against the C++ engine and both TeaVM targets; `web/src/engines/analysis.cross.test.ts` and `web/src/engines/variants.cross.test.ts` compare the engines; further tests are `WebFacadeTest` in `teavm-web/` and `cpp/wasm/test/analyse.mjs`.

### Analysis for the net engines

The net engines (`net-wasm`, `net-webgpu`) cannot analyse: their worker rejects `analyse` and `evaluate3` with the code `unsupported`. While a net engine plays, the app therefore takes these two calls to a second engine, a classical engine of this browser in its own worker. The move guides, the advantage bar, the three-player advantage indicator and the skill estimate then work as with a classical engine. The second engine never plays a move.

Before 2026-11-20 these features stayed off while a net engine played: the guides showed "Move guides need an engine that runs in this browser.", and the advantage indicator disappeared. A user reported this. The other remedy, a greyed-out switch with a reason, was rejected because analysis scores are identical in all classical engines ([method](#analysis-api)), so a classical engine gives the same marks that it would give while it plays.

- **Which engine.** `analysisChoice` in `web/src/app/session.ts`: the first available classical engine in the order of the default engine (`java-wasmgc`, then `cpp-wasm`, then `java-js`). Server engines and net engines never analyse for a net engine. If no classical engine is available in this browser, the net engine answers the calls itself, and the guides show the text of the server engines (see [move guides](#move-guides), "Server engines").
- **Routing.** `SwitchableEngine` (`web/src/app/switchable-engine.ts`) sends `analyse` and `evaluate3` to the engine in use when that is a classical engine, and to the analysis engine when it is a net engine. `EngineSession` supplies the analysis engine through `setAnalysisSource`. The tracker, the guides and the indicator all call the `SwitchableEngine`, so none of them knows about the second engine.
- **Lifetime.** The analysis engine is created and initialised on the first `analyse` or `evaluate3` call while a net engine plays, that is when the guide level is "With evaluation", or when the skill tracker measures its first move. It stays while net engines play (also from `net-wasm` to `net-webgpu`). When a classical engine plays again, or the page closes, its worker is terminated and its table freed. A failed start (for example a damaged table) is not repeated for every position: the calls fail with the same error until the next engine is in use.
- **Abort.** An abort while the analysis engine starts rejects the call at once with an `AbortError`; the start goes on and serves the next call. An abort during an analysis terminates and restarts the worker of the analysis engine, as for any abort ([the engine interface](#the-engine-interface)). The net engine's worker is not touched.
- **Caches.** The guide cache and the three-player indicator key on the engine that computes the scores (`SwitchableEngine.analysisId`), not on the engine that plays. A switch from `net-wasm` to `java-wasmgc` therefore keeps the cached guides, because both scopes name `java-wasmgc`.
- **What the user sees.** While the guides are on and a net engine plays, the guide card adds the note "A neural network plays. The marks and the advantage come from the classical engine {engine}, which runs alongside it in this browser." (key `guides_note_net`, attribute `data-guides-note-net`).

**Cost.** The second engine loads the same files as when it plays: for `java-wasmgc` 208,705 bytes gzip of engine code ([the engines](#the-engines)) and the race table `tables/rows2.bin.gz` (2.3 MB). The app loaded both at its start, because it always starts with a classical engine, so the browser usually serves them from its HTTP cache. The table is inflated and checked again in the main thread, and the worker holds its own copy. Neither the time of this second start nor the memory of the second worker was measured.

**Effect on the net engine's search.** The analysis runs in another worker, so it does not block the net engine's worker. The guides and the skill tracker analyse only while the human is to move and abort when the engine starts to think ([move guides](#move-guides), [skill estimate](#skill-estimate)), so their searches do not overlap the net engine's search. The three-player indicator calls `evaluate3` also during engine turns, but that is a static evaluation of a few milliseconds. The one overlap: if the indicator is the first caller, the analysis engine starts during an engine turn, and the table is inflated in the main thread while the net engine searches. Whether this delays the net engine visibly was not measured.

**Tests.** `web/src/app/switchable-engine.analysis.test.ts` (routing, lifetime, abort, failed start), `web/src/app/session.net.test.ts` (which engine), `web/src/app/App.netguides.test.tsx` (the whole app with a fake net engine that rejects analysis: marks, bar and note appear, the net engine is never asked) and `web/e2e/net-guides.spec.ts` (`net-wasm` with the expert model in Chromium and Firefox).

## Move guides

Move guides are optional marks on the board. Four levels set how much the board shows; the person picks one in the card "Move guides".

### Guide levels

| Level | Text | Stored value | Board | Engine work |
|---|---|---|---|---|
| none | "Off" | `none` | No mark of any kind. The selected piece keeps its highlight. | None |
| legal targets | "Targets" (default) | `targets` | A ring and a dot on each legal target of the selected piece. No rating. | None |
| evaluation | "With evaluation" | `eval` | Everything under "What is shown at the level With evaluation" below: piece badges, rated targets, legend. The [advantage strip](#advantage-strip) is on at every level. | One analysis per human turn |
| net hints | "With net hints" | `net` | Everything of "With evaluation", plus at most two marks of a neural network, the Falle and the Spezialzug ([net hints](#net-hints)). Two players and WebGPU only. | One analysis, one net search of 800 simulations and at most two probes of 100 simulations per human turn |

- **Control.** A group of four native radio buttons named "Move guides", laid out as a 2 x 2 grid at every width (none and targets in the first row, eval and net in the second). The browser gives it one tab stop, the arrow keys move and choose, and a screen reader announces the position ("2 of 4"). Reason for the grid: four equal columns leave about 61 px of text per option on a 375 px phone, and the German labels would break inside a word. The hint of the chosen level describes the group (keys `guides_hint_none`, `guides_hint_targets`, `guides_hint_eval`, `guides_hint_net`). The notes `guides_note_net` and `guides_note_three`, the analysis status line and the legend belong to the levels "With evaluation" and "With net hints" and show only there. When the net level cannot be used, its radio button stays focusable with `aria-disabled="true"`, and a paragraph under the group gives the reason ([net hints](#net-hints), "When the level is available").
- **Level "none".** The board takes the prop `targetMarks={false}` (`web/src/ui/Board.tsx`). It hides the rings and dots of the targets and nothing else: tapping a piece still selects it, tapping or dragging to a legal target still plays the move, and the keys work as before. The accessible name of a target cell still says "target": the name is no mark, and a screen reader user has no other way to find the targets. The line that previews a drag path stays, because the person asks for it by dragging.
- **Level "targets".** This is what the board showed with the old switch off. The board draws no rating and the card shows no status. In a two-player game the analysis of the human's turn still runs, because the [advantage strip](#advantage-strip) needs its value; nothing of it is drawn on the board.
- **Dimming (levels "evaluation" and "net hints" only).** While a piece is selected, the board dims everything else: every other piece, every empty cell (the layer of the sockets) and the badges of the other pieces go to 40 % opacity (`.ml-board__svg[data-dim]` in `web/src/ui/ui.css`; `dimOthers` on `Board`). The selected piece, its ring, the rated targets with their band glyphs and the plate stay at full strength, so the targets stand out. Origin: the owner's wish of 2026-11-20. It fades in 0.2 s; under `prefers-reduced-motion` it switches at once. It changes opacity only: the hit circles, the tab stop, the accessible names and the keys are untouched (a unit test compares them with and without dimming), and Escape or a move ends it with the selection. It does not apply at the levels "none" and "targets" (`dimOthers` is false), while the board is inert, or when target marks are off. Limit: 40 % is a judgment from the screenshots in light and dark; the dimmed pieces keep their outline colour at the same opacity and stay recognisable, but no contrast figure is required for them, since they are no longer the subject. Tests: `web/src/ui/Board.guides.test.tsx` (the cases above), `web/e2e/review-fixes.spec.ts` (computed opacities at four sizes in light and dark, reduced motion, the levels without dimming).
- **Default.** `targets` for a person without a stored choice. Reason: the old default was the switch off, and that showed the legal targets.
- **Storage.** `localStorage`, key `ml.guides` (`web/src/guides/preference.ts`). Every access is guarded: without storage, or with blocked storage, the level lasts for the page only. An unknown stored text gives the default. A stored `net` on a device or in a game without net hints works as `eval` and stays stored (`effectiveGuideLevel`).
- **Migration.** Before 2026-11-20 the key held `on` or `off`. `on` reads as `eval` and `off` as `targets`; the first read writes the new text back. Reason: with the old switch off, the board still showed the legal targets, so `targets` keeps what the person saw, and `eval` keeps what the person had switched on. If the write is blocked, the mapping applies again at the next read, so nothing is lost. Origin: the request of 2026-11-20 for three levels.
- **Online games.** In a live online game against a person every level stays available, and the co-player sees the help level that the chosen level shows: "Off" is `none`, "Targets" is `targets`, "With evaluation" and "With net hints" are `ai` (`helpLevelOf` in `web/src/game/hints-policy.ts`). Each move carries the highest level in force since the player's previous move and goes with that level to the co-player; both move lists mark the moves made at `ai` with "AI", for artificial intelligence (AI); German "KI", for künstliche Intelligenz (KI). Below `ai` the analysis that the advantage strip needs does not run, because the strip does not show ([advantage strip](#advantage-strip)). A line under the level choice says that everyone in the game sees the level. The live game runs from the phase `starting` until `over`; after that, and in a continuation, nothing is reported. Status on 2026-12-16: UI slice 4 of phase P6 wires the rule into the play screen. The play screen reports the help level through the slot `reportHelp`, and the game screen reports the stored level at the moment a game first shows up, so that the first HELLO carries it (`web/src/online/ui/game-bridge.tsx`). Origin: owner decisions R10 (move help is allowed in online games) and R12 (the other players see which help a player uses: none, targets or AI) of 2026-12-14; until then owner decision R9 of 2026-12-10 kept every level with engine work off during a live game, replaced by R10 on 2026-12-14. The mapping is a proposal of the [help spec](plans/2026-12-14-online-help-and-three-players.spec.md#help-levels). Rationale: a level that follows from the board cannot differ from what the person sees. Limit: the level is what this app reports; a changed app can report less.

**What is shown at the level "With evaluation".**

- **Piece badges.** Each piece that can move gets a badge with a ring. It rates the best move of that piece against the best move of the whole position.
- **Target marks.** After the human selects a piece, each of its targets gets a ring and a mark. The mark rates that move on the same scale as the piece badges: the loss against the best move of the position.
- **Advantage strip.** It is not part of the level: it is on the play screen at every level (see [advantage strip](#advantage-strip)).
- **Legend.** "What the marks mean" under the level choice lists the five bands and their marks. It is shown at the levels "With evaluation" and "With net hints"; at "With net hints" it adds a second list with the Falle and the Spezialzug.

The marks appear only while the board accepts input, that is on the human's turn.

**The five bands.** Pieces and targets share one scale and one reference, the best move of the position (`rankBand` in `web/src/guides/bands.ts`). The band of a move is its loss against the best move, in points; one step towards the goal is about 30 points.

| Loss against the best move | Band | Mark | Target text | Piece text |
|---|---|---|---|---|
| up to 30 | top | ▲▲ | "top" | "best move: top" |
| up to 90 | good | ▲ | "good" | "best move: good" |
| up to 180 | fair | = | "fair" | "best move: fair" |
| up to 300 | weak | ▼ | "weak" | "best move: weak" |
| more than 300 | poor | ▼▼ | "poor" | "best move: poor" |

The target texts are the keys `guide_move_*`, the piece texts `guide_piece_*`. A piece is rated by its best move, so the band of a piece equals the best band among its targets. The best move of the position shows as "top", both on its piece and on its target.

The limits are in `web/src/guides/bands.ts`: one step (30 points) is the width of "top", because the scores of one position vary by about 20 points between budgets. The ranks use 1, 3, 6 and 10 steps. Before the comparison, every forced win counts the same and every forced loss counts the same, so that two winning moves are never told apart by the number of plies to the win.

**How the scores are computed.** On the human's turn, while the engine is idle, `web/src/guides/analyser.ts` calls `Engine.analyse(history, null, GUIDE_NODES)`: all legal moves, 4,000 nodes each. One position is analysed at a time. The result is cached by engine and history, so Undo and Back do not repeat the work. A move of the human, an undo or the engine's turn aborts a running analysis; the adapter then restarts its worker, as for any abort. `web/src/guides/model.ts` turns the scores into bands (`buildView`).

**The advantage bar (two players).** It shows the value of the position from the human's side. The text uses the score: below 30 points "Even", below 100 "slightly ahead", below 200 "clearly ahead", from 200 on "far ahead"; in the race band "ahead in the race"; for a forced win "guaranteed to win in N plies" (German: "gewinnt garantiert in N Halbzügen") (`web/src/guides/advantage.ts`). After the human moves, the bar shows the cached score of that move at once. After the engine answers, the bar is dimmed and marked "updating" until the analysis of the new position is ready.

**The reference.** The analysis returns the best score as the value of the position (`AnalysisResult.position`). Every band, of a piece and of a target, is the loss against that value (`buildView(result)`). Before 2026-11-19 a target was rated by the difference between its score and the position value (bands `deltaBand`), while a piece was rated by its loss. That showed "about equal" on the best target of a piece badged "top", and it meant that no target could rate better than the position. Both effects are gone. The former `reference` parameter of `buildView` was removed, because no sound second reference exists: the engine's last `score` is 0 after race play and out of date after an undo. The advantage bar is unchanged.

**Accessibility.**

- Colour is never the only carrier: each band has its own mark and its own ring style (width and dash pattern).
- The accessible name of a cell includes the band, for example "e5, empty, target, top", and of a piece its rank, for example "best move: top".
- The advantage bar is a `role="meter"` with the text as `aria-valuetext` while it shows a value; without a value (pending, unavailable) the track is a `role="img"` named by the text. The state of the analysis ("Analysing the position") is a polite live region.
- The five guide colours reach a contrast of at least 3:1 against the board colours in the light and the dark theme; `web/src/guides/tokens.test.ts` computes the ratios from `tokens.css`. In forced-colours mode the marks use system colours.
- The band marks have no animation. The net marks fade in once when they appear ([net hints](#net-hints)).
- On small screens the marks grow with the other board marks ([small screens and touch](#small-screens-and-touch)).

**Variants.** The guides work for two and three players. With the long hop, the analysis runs under the long-hop rule (`BROWSER_LONG_SPEC` without race play); the app passes the variant with every request, and the cache key includes the variant. The bands were fitted for the adjacent rule. The long-hop evaluator `linear-r3` is weaker, so the same point difference may mean a different move quality there. Nobody has measured this.

**5 rows.** The guides and the advantage indicator work on 5 rows, with the 5-row analysis players. The bands, the advantage words and `scoreScale` were fitted on 10 pieces and are not recalibrated (`web/src/engines/analysis.ts`). The largest ordinary score measured on 5 rows was 925 points ([search and evaluation](search-and-evaluation.md#five-row-boards)), so the scores stay on the same scale; whether a band means the same move quality there is not measured.

**Three players.**

- **Who is guided.** Every human seat on its turn. In hot-seat the guides refer to the seat to move and change with the turn. While an engine seat is to move, the board shows no marks and the app sends no analysis request (`humanTurn` in `web/src/app/PlayScreen.tsx`); a running analysis is aborted when the turn ends.
- **Same scale.** For three players `Engine.analyse` returns paranoid scores from the mover's point of view (the mover maximises, both others minimise), in the same units and with the same mate bounds as for two players. `buildView` and `rankBand` therefore apply unchanged: the band is the loss against the best move of the position, with the limits of [the five bands](#move-guides). The scores are not calibrated as a chance to win for three players: no fit was made, and a random winner wins 1 time in 3. Read the bands as a ranking of the moves. The guide card says so in a note (key `guides_note_three`).
- **Budget.** `GUIDE_NODES` stays at 4,000 per move for three players. Measured on 2026-11-20 on a developer machine in Node, all legal moves of positions from a self-play game with three seats: `cpp-wasm` 7 to 16 ms at ply 0 (14 moves) and 67 to 106 ms from ply 15 to 105 (47 to 66 moves); `java-wasmgc` 55 ms at ply 0 and 157 to 276 ms at plies 20 to 60 (44 to 66 moves); `java-js` 71 ms at ply 0 and 199 to 337 ms at plies 20 to 60. All stay under the limit of 0.5 s, so the budget was not lowered.
- **Setting.** The same levels as for two players, stored under the same key `ml.guides`. The level "With net hints" cannot be chosen in a three-player game; a stored `net` works as "With evaluation" there ([net hints](#net-hints)). The three-player note belongs to the level "With evaluation". The advantage indicator shows at every level, as the [advantage strip](#advantage-strip) says: `useAdvantage3` in `web/src/app/PlayScreen.tsx` runs without a condition on the guide level (corrected on 2026-12-15; the sentence before said that the indicator belonged to "With evaluation").
- **Skill.** The skill tracker measures nothing in a three-player game.

**The advantage indicator for three players.**

- **Source.** `Engine.evaluate3(history, variant)` gives one static evaluation per absolute seat, without a search, in a few milliseconds. `useAdvantage3` (`web/src/guides/useAdvantage3.ts`) asks for it after every move of any seat, also during engine turns. An answer for an older position is dropped once a newer position exists. While the shown value is older than the position, it is dimmed and marked "updating". Results are cached by analysis engine, variant and history. While a net engine plays, the values come from its classical analysis engine ([analysis for the net engines](#analysis-for-the-net-engines)). An engine without `evaluate3` (server) shows no indicator. The indicator is shown only at the guide level "With evaluation", and not in a demo.
- **Maths** (`seatShares` in `web/src/guides/advantage3.ts`). The share of seat i is softmax(e_i / T) over the seats still playing, with T = 1.5 × `scoreScale` = 120 points. The reason for T: `evaluate3` gives each seat its own linear score minus the mean of both opponents, so the difference between the values of two seats is 1.5 times the difference of their own scores. A two-player score is one such difference with the scale 80 (advantage = tanh(score / 160)). With T = 120, the odds of seat i against seat j, exp((e_i − e_j) / 120), equal the odds exp(d / 80) that the two-player bar shows for the same difference d of own scores, so both indicators move equally fast per step of progress. Equal values give 33, 33 and 34 %. The percentages are rounded by the largest-remainder method, so they add up to exactly 100. The unit test checks the odds identity. Limit: like the scores, the shares are not calibrated for three players.
- **Finished seats.** Under full ranking (after "Play on for 2nd place", see [Board and play screen for three seats](#board-and-play-screen-for-three-seats)), `evaluate3` gives a finished seat a rank constant: 1,000,000 for first, 500,000 for second, -1,000,000 for last. Such a seat shows its place ("1st", keys `advantage3_place_1` to `advantage3_place_3`) instead of a share, and the shares are computed over the seats still playing. When at most one seat is left, all seats show places.
- **Look.** A row of fixed height (a 28 px bar; on a small screen the 3.5 rem slot of the two-player bar, so the layout does not shift) with three segments in seat order. Each segment shows the marble of its seat (amber plain, blue with a ring, pearl with a diamond), the seat number and the percentage on a label in the surface colour, so the contrast does not depend on the segment colour. Each seat also has its own background pattern (solid, stripes, dots), so colour is not the only carrier. In forced-colours mode the segments use system colours. A segment is at least 4.5 rem wide, so three segments fit in 288 px.
- **Accessible name.** The row is a `role="img"` with a label such as "Advantage: Player 1 (you) 45 %, Player 2 (engine) 30 %, Player 3 (engine) 25 %", with the seats named as on the play screen (`seatName`). The visible heading is `aria-hidden`.
- **Two players.** The two-player bar is unchanged.

**Net engines.** While a net engine plays, a classical engine of this browser computes the guides in its own worker; see [analysis for the net engines](#analysis-for-the-net-engines).

**Server engines.** The server engines reject `analyse` with the code `unsupported`. The guides then show "Move guides need an engine that runs in this browser." and draw no marks; choosing a browser engine brings them back. Any other error shows "Move guides are not available right now." for that position. A failure never stops the game.

**Tests.** `web/src/guides/*.test.ts` (bands, model with three-seat results, advantage text, three-player shares, marks, preference, analyser, contrast), `web/src/app/App.guides3.test.tsx` (three-player guides and indicator in the app: hot-seat turn changes the guided seat, no request on engine turns, abort when the turn ends), `web/e2e/guides3.spec.ts` (real engine, hot-seat link, desktop and 390 and 320 px), `web/src/ui/Board.guides.test.tsx` (marks and accessible names on the board) and `web/e2e/guides.spec.ts` (the level choice and the marks in a browser) and `web/e2e/guides-levels.spec.ts` (keyboard, the levels none, targets and eval, persistence, migration). The tests of the level "net" are listed under [net hints](#net-hints).

### Advantage strip

The advantage strip shows who is ahead. It is on the play screen in every game, at every guide level (in a live online game only at the help level `ai`, see below), at the bottom edge of the stage, and it has the same height in every state, so nothing moves when its state changes. Origin: the owner's request of 2026-11-20 ("the advantage indicator is mostly not visible, never on mobile: always show it at the bottom edge"). Before that, the strip existed only at the level "With evaluation", and on a wide screen it lay below the board, outside a window of 800 px height (the board ended at about y = 765 px).

| State (`data-state`) | When | Text | Gauge |
|---|---|---|---|
| `value` | an evaluation exists | "Advantage: " and the level text, for example "You: slightly ahead" | the fill grows from the centre towards the side that is ahead; marked "updating" and dimmed while the position is newer than the value |
| `pending` | no evaluation yet: the engine opens, or after undo to the start | "No evaluation yet", muted | empty track with the centre mark |
| `unavailable` | the analysis engine cannot evaluate, the analysis failed, or a demo (engine against engine) runs | "Evaluation not available", muted | empty track with a dashed border, no centre mark |

- **Two players.** The marbles of the two sides stand at the ends of the track, the engine on the left and the person on the right. They name the sides without words and without relying on the colour of the fill. The value comes from the analysis of the human's turn (`useGuides`). That analysis now runs at every guide level in a two-player game, so a game at the default level "Targets" costs one extra analysis per human turn, with `GUIDE_NODES` nodes, in the worker of the engine that analyses. Nothing of it is drawn on the board below the level "With evaluation". The skill estimate keeps its own analysis. Limit: not measured against the playing strength of the slowest engine (`java-js`); if the extra analysis shows up there, the strip can use a smaller budget.
- **Three players.** The three-segment bar (`AdvantageBar3`) takes the static evaluation `evaluate3`, which needs no search, so it runs at every level too. Before the first value the bar shows three equal empty segments with "…" (`data-state="pending"`). An engine without `evaluate3` gives the state `unavailable` (`useAdvantage3` reports `failed`; the flag stays until an answer arrives, so the strip does not flicker between the two states).
- **Small screens.** The strip is the grid row `adv` between the board and the bottom bar, `--ml-size-adv` (3.25 rem, 52 px) high: up to two text lines and the gauge. The text wraps; it has no ellipsis, so the number of plies of a guaranteed win and the "updating" marker are never cut off (before: one line with an ellipsis in a 40 px strip, which cut both on phones). The height is the same in every state, so the longer text moves nothing. The strip is 12 px higher than before, and the board 12 px lower. The bar stays the lowest element, and the strip never enters the home-indicator zone, because `.ml-play` already pads below the bar with `env(safe-area-inset-bottom)`. In landscape phones the strip sits directly above the actions in the right column. That column is only 12 to 17 rem wide, so there the heading word ("Advantage:") is visually hidden (the gauge keeps it as its accessible name); otherwise the longest text, a guaranteed win with 250 plies and the "updating" marker, needs three lines in a wide fallback font such as Verdana or DejaVu Sans (CI runners use the latter) and the third line would be cut off. The plies and the marker always stay visible. E2e specs run with `E2E_WIDE_FONT=1` to stress every spec with Verdana. Three players: the bar alone, centred in the row.
- **Wide screens (from 60 rem).** `.ml-play__stage` is a flex column: status bar, the board in the space that is left, the strip as the last row. The stage sticks to the top of the window (`position: sticky; top: var(--ml-space-4)`) and is as high as the window (`min-block-size: calc(100dvh - header - space-5 - space-4)`), so the strip stays about 16 px above the bottom edge while the side column scrolls. The strip is a card like the status bar, at least `--ml-size-adv-wide` (3.5 rem) high, so a text of two lines fits without growing the card. The board height cap is `100dvh - 15.5rem` (before the strip: `100dvh - 11rem`), which shrinks the board of a 1280 x 800 window from 545 x 625 px to 496 x 564 px (a prototype measurement, 2026-11-20, about 9 %). Limit: below a window height of 36 rem the stage is not sticky; the board has a minimum width of 22 rem, and a sticky stage that is shorter than its content would cut it off. The strip then follows the board in normal flow.
- **The gauge.** The track is a flex item that takes all the width the marbles leave (before: a grid column `auto` that collapsed to a 2 px sliver when no marbles stood at the ends, as in a demo). The fill has the colour of the marble it grows towards: the person's marble on the right for a lead of "you", the engine's on the left (before it took the colour of the guide bands, which was the colour of the other side's marble when the person played amber). `data-fill` carries the style of that marble, `--ml-piece-a/b/c` the colour, and a 1.5 px inset line in the edge colour of the marble (`--ml-piece-*-edge`) keeps the fill visible against the track in light and dark (the amber marble alone has 2.3:1 against the light track; the edge colour has more than 3:1, checked by `web/e2e/review-fixes.spec.ts`). Without marbles (no style) a fill keeps the band colours.
- **Online games.** The strip is available in an online game against a person, and it counts as AI help, which the co-player sees. From the phase `starting` until `over`, the strip and its analysis (`evaluate3` with three players) run only at the help level `ai`, that is at "With evaluation" or "With net hints" ([guide levels](#guide-levels)). Below `ai` the row keeps its height and shows one line instead: in an online game the strip and "Explain this position" count as AI help and appear at "With evaluation" (draft text in the help spec, "Draft texts for P6"). In a finished online game and in a continuation the strip shows at every level again. The predicate is `engineOutputAllowed(onlineGame, level)` in `web/src/game/hints-policy.ts`; P6 has not wired it into the play screen (status on 2026-12-15). Origin: owner decisions R10 and R12 of 2026-12-14, which replaced owner decision R9 of 2026-12-10 (the strip hidden in every live game); the strip rule is a proposal of the [help spec](plans/2026-12-14-online-help-and-three-players.spec.md#help-levels), its open question 2. Rationale: at "Off" or "Targets" the strip would hand the person an evaluation that the co-player's report does not show. Limit: the alternative, the strip at every level and counted as AI help for everyone, would make every player `ai`, and the report would say nothing.
- **Open decision.** The strip shows `unavailable` in a demo. A demo has no "you", so a "who is ahead" bar without a side of the person would need its own wording.
- **Tests.** `web/src/ui/AdvantageBar.test.tsx` (the states, the fill colour per side), `web/e2e/review-fixes.spec.ts` (the long text at four sizes, the track in a demo, the fill colours in light and dark), `web/src/app/App.guides.test.tsx` and `App.guides3.test.tsx` (the strip at the levels "Targets" and "None", `unavailable`), and `web/e2e/advantage-strip.spec.ts` (Chromium and Firefox: at 360, 390 and 1280 px, with two and three players, the strip lies inside the window without scrolling, does not move when its value arrives and does not cover the board; at 1280 x 800 it stays inside the window after the page scrolled by 400 px; in a window 500 px high it is reachable).

### Net hints

**TL;DR:** The guide level "With net hints" (stored value `net`) shows everything of "With evaluation" and adds a second opinion of the strongest neural network for the variant. The network marks at most two moves where it disagrees with the classical analysis: the **Falle** (trap), the classically best move when the network values it clearly lower than its own favourite, and the **Spezialzug** (special move), the network's favourite when the classical analysis rates it fair, weak or poor. In a calibration study of 96 games the Falle appeared in 5.5 % of the positions, and its warning held up: played out, the classically best move did worse than the network's favourite. The Spezialzug appeared in 2.1 % of the positions, and a benefit is not proven; it ships under a neutral name by the owner's decision. The level exists for two-player games on devices with WebGPU only. The text of a Falle names no other move; the network's favourite shows only when it carries the Spezialzug mark itself.

**Terms of this section.**

- **Net:** the strongest network for the variant (`bestModel` in `web/src/engines/net/selection.ts`), run by a `net-webgpu` engine of its own that never plays. It searches the position with 800 simulations (`ADVISOR_SIMS` in `web/src/guides/net-advisor.ts`) and gives each move a value v from -1 to 1 for the side to move. The win chance is p = (v + 1) / 2.
- **Net favourite:** the move with the most root visits in that search; ties go to the lowest move code.
- **Classically best move:** the move with the highest score of the guide analysis (4,000 nodes per move, see [guide levels](#guide-levels)); ties go to the move with the most net visits.
- **Probe:** a second, short net search (100 simulations, `PROBE_SIMS`) from the position after one move. The value of the move for the mover is minus the value of the probe's root. A move that ends the game needs no search: it is worth 1 for a win, -1 for a loss and 0 for a draw. A probe in which the net does no search gives no value: the engine reports 0 simulations or no root, or answers with a race move. This happens, for example, when the position after the move has only one legal move. Reason: the score of such an answer is a constant 0, not a value, and read as a value it could make a Falle that the net never found.
- **Balanced position:** a position whose net value lies between -0.5 and 0.5.
- **Counter-move test:** from each marked position, both alternatives are played to the end by equal classical players, and the results are compared ([scripts/guides/README.md](../scripts/guides/README.md), "Counter-move test").
- **Score of an alternative:** 1 when the side that made the move wins the playout, 0 when it loses, 0.5 for a draw or a playout cut at 300 plies; averaged over playouts with 3,000, 4,000 and 5,000 nodes per move.

**The two marks** (`findDivergences` in `web/src/guides/divergence.ts`). In the code the Falle is `trap` and the Spezialzug is `special`; the English UI says "Trap" and "Special move".

- **Falle:** the classically best move, when it is not the net favourite and its net value lies at least 0.25 below the favourite's (`TRAP_DELTA`). 0.25 in v is 12.5 percentage points of win chance. Both values come from the same kind of search: the root values when the classically best move has at least 16 visits (`MIN_VISITS`), else a probe of each of the two moves. Without both probe values there is no Falle; a probe without a value counts as missing.
- **Spezialzug:** the net favourite, when the classical analysis rates it fair, weak or poor (a loss of more than 90 points against the classically best move).
- **No marks** in race positions and forced wins (the best score is outside the band "ordinary" of `scoreBand`, [analysis API](#analysis-api)), when only one move is legal, and in three-player games. Reason: in race positions and forced wins the classical result is exact.
- **At most one of each.** The two marks never fall on the same move: the Falle is the classically best move, and the Spezialzug is a fair move or worse. They can start from the same piece.

**Measured figures.** The calibration and the counter-move test of 2026-11-27 ran 96 games: 24 each on 4 and on 5 rows, in mode `A` (net with 200 simulations against classical with 4,000 nodes; the net mostly leads) and in mode `B` (net with 50 simulations against classical with 102,400 nodes; more balanced games). The study recorded 9,611 positions, 1,661 of them balanced. The net ran on `net-wasm` in Node.js with the shipped models. The intervals are 95 % percentile bootstraps over positions (2,000 resamples, seed 20261127).

| Figure | Value |
|---|---|
| Spezialzug, share of all positions | 204 of 9,611 (2.1 %) |
| Falle at delta 0.25, share of all positions | 533 of 9,611 (5.5 %) |
| Falle at delta 0.25, share of balanced positions | 341 of 1,661 (20.5 %) |
| Falle at delta 0.20, share of all positions | 723 of 9,611 (7.5 %) |
| Falle at delta 0.25: score of the classically best move minus score of the net favourite | -0.058 [-0.095, -0.022] |
| the same, 4 rows only | -0.072 [-0.122, -0.023] |
| the same, 5 rows only | -0.040 [-0.090, +0.010] |
| Falle at delta 0.20: the same difference | -0.060 [-0.092, -0.029] |
| Spezialzug: score of the net favourite minus score of the classically best move | +0.022 [-0.019, +0.063], not proven |

Read the Falle row like this: from a position with a Falle, the classically best move scored on average 0.058 less than the net favourite, about 6 percentage points of result. The interval lies below 0, so the warning is valid on average. On 5 rows alone the interval includes 0. The Spezialzug interval includes 0, so a better result of the Spezialzug is not shown.

The result file `data/nethints/result.json` is not in the repository (`/data/` is in `.gitignore`). The tools and their use are in [scripts/guides/README.md](../scripts/guides/README.md). From the repository root, these commands reproduce the study (`web/node_modules` must exist):

```zsh
scripts/guides/jobs.py --variants r5,r4 --modes A,B --games 24 --out data/nethints/jobs.txt
scripts/guides/run.py data/nethints/jobs.txt --out data/nethints/study --workers 6 --detach
scripts/guides/analyze.py data/nethints/study --json data/nethints/result.json
```

**Why delta 0.25.** Origin: the owner's decision of 2026-11-27, after the calibration. The rule fixed before the study was to take the smallest delta of the sweep 0.20, 0.25, 0.30 and 0.40 at which the Falle is significantly right; that is 0.20. At 0.25 the effect is the same (-0.058 against -0.060), and the mark is rarer (5.5 % against 7.5 % of all positions). A rarer mark keeps its signal. Limit: a delta below 0.15 is not measurable, because a probe deviates from the 800-simulation root value by up to 0.07 to 0.08 in 90 % of the cases (measured in the first, smaller simulation of 2026-11-27 with 20 games and 2,763 positions, which fixed the first thresholds before the calibration study).

**Why only the classically best move can be a Falle.** Origin: the first simulation of 2026-11-27. The first rule took every move of the bands top and good as a candidate. At delta 0.25 that gave a Falle in 57 to 68 % of the positions of the more balanced games; with the band top alone still 26 to 34 %. A mark in most positions marks nothing special. The reason for the spread: the band good reaches a loss of 90 points, which costs much win chance by the classical scale, and the net separates such moves more sharply. With the classically best move as the only candidate, the Falle is at most one move per position.

**Why the Spezialzug ships.** The rule fixed before the study said that the Spezialzug is not shipped if the counter-move test does not confirm it, and the test did not. The owner decided on 2026-11-27 to ship it under the neutral name "Spezialzug" instead of the earlier working name "Geheimtipp" ("secret tip"), which promised a good move. The UI gives it less weight than the Falle: a hollow badge against a solid one, second place in the chip, the legend and the net block, and no number. Expiry: a counter-move test with an interval above 0, or one that shows the mark misleads players.

**When the level is available** (`useNetHints` in `web/src/guides/useNetHints.ts`). The net radio button can be chosen only when all of these hold; otherwise the paragraph under the radio group names the first reason that fails (keys `guides_net_off` with `guides_net_reason_*` or `net.reason.<code>`):

1. The game has two players. Reason: a probe values a move as minus the value of the opponent's search, and that holds for two players only. Expiry: a search that reports a value per seat.
2. The net was not lost earlier in this session (see "Net lost during a session" below); the reason is then the code of the loss.
3. The WebGPU check (`isWebGpuAvailable` in `web/src/engines/net/webgpu-backend.ts`) has answered yes. Until it answers, the reason is "still being checked".
4. The variant has a model (`no-model-id`, `variant-not-supported`).
5. The build has the `net-webgpu` engine (`netEngineFactory` in `web/src/guides/useNetHints.ts`). Until the session has loaded the engine manifest, the reason is "still being checked"; when the manifest lists no usable `net-webgpu` engine, the reason is `net-engine-not-shipped` ("This build does not include the WebGPU net.").

WebGPU only is the owner's decision of 2026-11-27. Reason: the owner wanted the level for capable devices, and WebGPU is the test for that; the net search runs on every human turn beside the guide analysis, and the GPU backend evaluates far more positions per second than the CPU backend ([measurements of the net engines](#measurements-of-the-net-engines)). Limit: fast CPUs without WebGPU are excluded; nobody measured whether they would be fast enough.

**Net lost during a session.** The advisor stops for the rest of the session in two cases:

- A net search or a probe reports a backend other than `webgpu`, or the warning `backend-unavailable` (the GPU was lost).
- A net engine fails to start (`init` throws). The advisor disposes of that engine, so its worker does not stay behind, and records the reason `load-failed`. Reason: a start that failed once would fail again, and a new try on every position would start a worker per turn.

The chip shows "unavailable" with the reason for that position; from the next position on, the level works as "With evaluation", and the radio group shows "With evaluation" as chosen and the net option as unavailable. A session here is one page load: the loss is kept outside the play screen (`web/src/guides/net-loss.ts`), so a new game or a change of the engine, which mount the play screen again, start without net hints too, and the new advisor creates no engine. The first reason recorded stays. The stored value stays `net`, so the level returns after a reload on a working device.

**How a position is judged** (`NetAdvisor` in `web/src/guides/net-advisor.ts`). On the human's turn, after the guide analysis of the position is ready, the advisor searches the position with 800 simulations. If the classically best move is not the favourite and has fewer than 16 visits, a second engine probes it and the favourite with 100 simulations each. `findDivergences` then decides. A move of the human, an undo or the engine's turn aborts the search. Results are cached for the last 32 positions by analysis engine, model, variant and history, so Undo shows the marks at once. A failed search gives the state `failed` for that position, and the next position tries again; the game goes on. A failed start of an engine is not such a failure: it loses the net for the session (see "Net lost during a session").

**What the board shows** (`web/src/ui/Board.tsx`, layer `ml-nethints`).

- **Staged reveal.** At rest only the origin piece of a marked move carries a badge, at the lower right of the piece. The target badge appears when the person selects that piece. A piece with both marks shows only the Falle badge at rest. Reason: the person still has to find which move of the piece is meant; a marked target at rest would give the answer. Limit: for a piece with one legal move the piece badge gives the move away.
- **Why at rest at all.** A Spezialzug is fair or worse, so its piece may carry a weak band and never get touched. The Falle is on the ▲▲ move, the one the person is most likely to play, often in one drag; the warning must be there before the drag starts.
- **Look.** Both marks are a rounded-square plate in the colour token `--ml-guide-net`. The Falle is solid with a zigzag, the Spezialzug hollow with an asterisk, so shape alone tells them apart, also in forced-colours mode. The badge sits above the selection ring, so it stays visible while a piece is dragged onto the Falle. Band rings and band glyphs stay unchanged beside it.
- **Motion.** A badge fades in once when it appears (0.2 s); under `prefers-reduced-motion` it appears at once. Reason: the net result arrives after the bands, and a rare mark that appears without any cue is easy to miss. This is a deviation from the band marks, which have no animation, accepted by the owner on 2026-11-27.
- **Dimming.** With a piece selected, the badges of other pieces dim to 40 % like the band badges; the badge of the selected piece and of its target stay at full strength.
- **Accessible names.** The cell name of the origin gets the text `nethint_piece_trap` or `nethint_piece_special`, and the target the text `nethint_move_*`. A polite live region next to the chip announces the marks when they arrive (key `nethints_live`), with the cell of the piece.
- **Unchanged.** The badges take no pointer events. Hit circles, the tab stop and the keys of the board are the same as without net hints.

**The favourite is not named.** The net block of a Falle shows two rounded win chances, one for the marked move and one for "another move"; the text of the Falle names no other move. Reason: the person's task is to find the better move; naming it would turn the hint into an order. The favourite becomes visible only when it carries the Spezialzug mark itself: a position with both marks shows which move the net favours. The owner accepted this, because the Spezialzug is the net favourite by definition, and hiding it would suppress a mark that is rare already (2.1 % of the positions). The win chances are rounded to 5 % and kept between 5 and 95 % (`netPercent` in `web/src/ui/NetHintBlock.tsx`), because a probe is accurate to about 4 percentage points. The Spezialzug shows no number, because no benefit is proven and a lone percentage would look like proof. Classical win chances are never shown next to the net's, because the two are calibrated differently.

**The chip, the net block and the panel.** One state drives all three (`NetHintState` in `web/src/guides/net-hints-types.ts`):

| State | When | Chip |
|---|---|---|
| `off` | the level in effect is not "net", a demo runs, or the game is over | not rendered |
| `idle` | the engine is to move in a running game | a dash |
| `loading` | first search with this model and variant; the model loads | three dots, `aria-busy` |
| `thinking` | the human is to move, and the guide analysis of the position is not ready yet, or the search or a probe runs | three dots, `aria-busy` |
| `marks` | at least one mark | the badge of each mark, Falle first |
| `none` | the net finished and found nothing | a dash |
| `skipped` | race position, forced win or one legal move | a dash |
| `failed` | the search of this position failed | an alert icon, dashed border |
| `unavailable` | the net was lost on this position (see "Net lost during a session") | an alert icon, dashed border |

Reason for `off` in a demo and after the game: no turn of the person follows, so the dash of `idle`, whose text says that the hints come on the person's turn, would promise something that never comes. This also holds when the net was lost: a demo shows no chip.

- **Chip** (`web/src/ui/NetHintChip.tsx`). A button of at least 44 x 32 px with a hit area at least 44 px high, in the upper inline-end corner of the board; no cell lies there. It grows with its glyphs, so two badges still fit at a larger root font size. It shows the state on every screen size. Reason: on a phone the guide card is inside the menu, so the board needs its own sign that the net looked. `none` and `skipped` look alike on the chip and differ in text. On wide screens a click moves the focus into the net block. On the position where the net was lost, the level in effect is "With evaluation" and the guide card has no net block; the chip is then `aria-disabled`, has no `aria-controls`, and a click does nothing. Reason: an `aria-controls` must name an element that exists, and a button that does nothing must say so.
- **Net block** (`web/src/ui/NetHintBlock.tsx`). Per mark: badge, name, one reason line and one open question; then a caveat sentence and the state text. It is never a tooltip, because touch screens have no hover. On wide screens (from 60 rem) it sits in the guide card under the status line and keeps a minimum height of 5.5 rem, so the cards below do not move; a click on the chip moves the focus into it.
- **Panel (small screens).** A click on the chip opens the net block as a panel over the advantage strip and the action bar; the board stays visible. The panel is as high as its content and scrolls only when the content is higher than the space over the strip and the bar. While it is open, the covered action bar is `inert`: its buttons take neither focus nor clicks. Reason: the buttons are hidden under the panel, and a hidden button must not be reachable with Tab. The panel closes with its close button, with Escape, and when the position changes. The close button and Escape return the focus to the chip. When the position changes while the focus is inside the panel, the focus goes to the chip, or to the page (`main`) when there is no chip, so that it never falls back to the document body. The first mark that ever appears opens it by itself, once; the flag `ml.nethints.seen` in `localStorage` (value `1`) records that. Reason: a panel that opened on every mark would cover the actions several times per game, and one that never opened would leave a rare badge unexplained. Blocked storage only means that it may open by itself again.

**Storage.** The level is the value `net` of the key `ml.guides` ([guide levels](#guide-levels)). Without net hints the level in effect is `eval` (`effectiveGuideLevel` in `web/src/guides/preference.ts`), and the stored value is not changed.

**Cost.** The advisor runs its own `net-webgpu` engine in an extra worker, and a second one for probes when a probe is first needed. On every human turn of an ordinary position: one search of 800 simulations and at most two probes of 100 simulations, beside the guide analysis. The first search also loads the model. Measured in the first simulation of 2026-11-27 on the CPU in Node.js (Apple M3 Max): about 0.23 s for 800 simulations and 0.03 s for a probe. Time on WebGPU in a browser and the memory of the extra workers were not measured.

**Limits.**

- The sample is small: 96 games, two board sizes, one family of opponents. On 5 rows alone the Falle interval includes 0.
- The counter-move test plays out with classical players only. It shows which move scores better against classical play, not against people or the net.
- The study ran the net on `net-wasm` in Node.js; the app runs it on `net-webgpu`. The study compared the probe of the classically best move with the root value of the favourite; the app probes both moves. Whether either difference changes the rates was not measured.
- Nobody has tested the marks with people. The proposed test has five people of mixed strength, about 30 minutes each on a phone and a desktop: whether the badges read without the legend, whether people play the Spezialzug blindly, whether they notice the chip, whether the panel over the action bar annoys, and whether a Falle in every fifth turn of a close game tires strong players.

**Tests.** `web/src/guides/divergence.test.ts` (the delta at its edge, probes, bands, no marks), `web/src/guides/net-advisor.test.ts`, `web/src/guides/useNetHints.test.tsx`, `web/src/ui/Board.nethints.test.tsx`, `web/src/ui/NetHintBlock.test.tsx` and `web/src/app/App.nethints.test.tsx` (the whole app with a fake net engine). The study itself is `web/tooling/nethints-sim.test.ts`, skipped unless `NETHINTS_SIM=1` is set.

## Distance of the result

When a game ends with a win, the result card adds one line that says how far the other side still was. The number is an estimate, and the card labels it as one. The line reads "Estimating the distance …" until the number is ready.

**Terms.**

- **Final position:** the position after the winning move, the one on the board when the game ended.
- **Ply:** one move of one side.
- **Loser:** in a two-player game, the side that did not win.

**Where it shows.** On the result card after a win (`outcome.kind === 'win'`), in a game with a person and in the engine demo, for two and three players. It does not show when the game ended without a winner (move limit, no legal move, a complete full ranking). The cards of those endings already show the distance to the goal by the score of the pieces, and no race is left to play.

**Two players: a solo race** (`soloRace` in `web/src/result/solo.ts`). The winner has filled its goal and makes no more moves. The loser races alone from the final position. The distance is the number of the loser's moves until its goal is full (`hasWon`: every goal cell occupied, at least one by the loser). It is not the number of plies of both sides, because the winner would make none. The line reads "more than 100" when the race is not finished after 100 moves (`SOLO_CAP`).

- **Why not an engine.** A finished two-player game is over for the engines: `analyse` rejects the history with `illegal-history`, and full ranking plays the same game as first-winner rules for two players (`docs/rules.md`). No engine can be asked for a move in the final position. The engines stay unchanged, and the race has no opponent to search against.
- **How the moves are chosen.** A beam search (width 60) keeps, at each ply, the 60 best positions by the sum of the distances of the loser's pieces to the tip of its goal. A piece inside the goal counts a tenth of its distance, so that real progress ranks above shuffling in the goal. The moves are steps and jump chains under the jump rule of the game. A piece stands only in the centre, its start corner and its goal corner, and a piece in its goal does not end a move outside it (`leaveGoal = FORBIDDEN`). `web/src/result/solo.test.ts` compares the move generator with the test generator of the fake engine on random positions.
- **What the number is.** An upper bound on the shortest race: the shortest race that this search found. A wider beam finds shorter races. Measured on 2026-11-20 with the ten pieces of one side in the ten centre cells nearest to its start corner (adjacent jumps, a position far behind): width 6 gave 35 and 41 moves for the two sides, width 20 gave 40 and 34, and width 60 gave 31 and 31. The two sides are mirror images, so equal values are right, and the differences at the smaller widths show the search error. With the long hop the same position gave 20 and 20 at width 60. Nobody has compared the result with a proven shortest race.
- **Cost.** About 0.13 s for a race from a far position (four races took 0.52 s in Node, measured on 2026-11-20). The search hands control back to the page after every ply.

**5 rows.** The method and the caps are the same on 5 rows; the race and the playout read the 15-cell houses. Measured on 2026-11-20 after 368 engine games on 5 rows (`cpp/results/rows5-v1-2026-11-20.txt`): solo races took at most 9 moves with adjacent jumps and, apart from 4 races, at most 17 with the long hop; three-player playouts took at most 17 plies. So `SOLO_CAP = 100` and `PLAYOUT_CAP = 60` stay. The 4 long-hop races cannot end. In each, one piece of the loser is still in its own start house, which is the winner's goal. The winner won with 14 own pieces and that foreign piece in its goal, and the winner's pieces never move again in the race. The trapped piece has no move, so the loser has only 14 pieces for its 15-cell goal, and the race runs to the cap: the line reads "more than 100". Such a race costs about 0.3 s. This is the stated win rule, not a fault of the race.

**Three players: an engine playout** (`estimateDistance` in `web/src/result/distance.ts`). The game goes on under full ranking: the winner is out and its pieces stay on the board, as after "Play on for 2nd place". The engine chooses the moves of both other seats, one ply at a time, until the second seat has filled its goal. The number is the count of plies of the playout, both seats together, so it is the distance of second place. It is not a value for each seat.

- **The engine.** `PlayModel.analyse`: the engine in use, or, while a net engine plays, its classical analysis engine ([analysis for the net engines](#analysis-for-the-net-engines)). That is the engine of the guides. The app does not search for the strongest engine of the browser; it takes the one the person chose. A server engine rejects `analyse`, and the line then does not show.
- **How a move is chosen.** `Engine.analyse(history, null, 500, signal, variant)` scores every legal move with 500 nodes (`PLAYOUT_NODES`). The move with the best score is played; of equal scores, the first in the engine's order. The same position therefore always gives the same playout.
- **Cap.** 60 plies (`PLAYOUT_CAP`), and never beyond the move limit of the game. The line then reads "more than 60".
- **Cost.** Not measured. A ply scores 14 to 66 moves with 500 nodes each, and a playout takes up to 60 plies. The playout runs in the engine's worker, one request at a time.

**What the card shows.** The line carries `data-result-distance="estimating"` or `"done"`. The texts are the keys `result_distance_estimating`, `result_distance_solo`, `result_distance_second`, `result_distance_about` ("about 12") and `result_distance_more` ("more than 100"). The card is a live region, so the finished line is announced.

**When it stops.** `useDistanceEstimate` (`web/src/result/useDistance.ts`) aborts the run when the result goes away: a new game, Undo, "Play on for 2nd place", closing the card on a small screen, or leaving the page. The abort reaches `analyse` as an `AbortSignal`, and the adapter restarts its worker, as for any abort. When the run fails, is aborted or has no answer, the card shows no line and no error. A failure never touches the game.

**Limits.**

- The number is an estimate. Two players: an upper bound from a search with a fixed width. Three players: the choice of one engine at 500 nodes per move, which plays weaker than the strongest levels of that engine.
- The two modes use different methods and count different plies (the moves of one side against the plies of two seats), so their numbers do not compare.
- A game cut by the move limit gets no line.
- Origin: the request of 2026-11-20, which named the engine playout for every case. The two-player case could not follow it, for the reason above.

**Tests.** `web/src/result/solo.test.ts` (races of 0, 1 and 2 moves checked by hand, the cap, abort, the move generator against the test generator), `web/src/result/distance.test.ts` (both modes, the cap, the engine call, abort, failure), `web/src/result/useDistance.test.tsx` (start, abort, stale answer, failure), `web/src/app/App.distance.test.tsx` (the whole app with the fake engine) and `web/e2e/distance.spec.ts` (real engine and solo race in Chromium). The fixed games are `TWO_PLAYER_WIN` and `PLAY_ON_WIN` in `web/e2e/fixtures.ts` and the generators in `web/src/engines/testing/won-game.ts`.

## Skill estimate

While the human plays, the app scores each of the human's moves against the best move of the same position. From these losses it estimates a node budget that plays about as well, and one button sets the engine to it. The estimate is rough, and it is valid only for this scoring.

**What is measured.** After each human move, the position before that move is analysed with `Engine.analyse(history, null, SKILL_NODES)` (all legal moves, 20,000 nodes each, see [analysis API](#analysis-api)). The loss of the move is `scoreLoss(best score, score of the move played)`, in score points (about 30 points per step towards the goal corner). The statistic of a set of moves is the mean of the losses, each capped at `LOSS_CAP = 200` points (`web/src/skill/stats.ts`). The median is shown in the data but not used for the mapping.

- *Why a capped mean.* A good player plays the best move most of the time, so the median is 0 for a wide range of strengths and cannot tell them apart (in the table below it is 0 at every budget from 1,000 nodes on except 2,000). The plain mean fails the other way: race and mate scores reach 1,000,000 points, so one blunder into a lost position would be the whole statistic. The cap limits one move to 200 points, one move of race arithmetic and a swing of about 92 % in win probability.
- *Minimum.* No estimate is shown below 8 analysed moves (`MIN_MOVES`). The skill card shows "N of 8 moves analysed" until then. With 8 moves the interval is wide; the card always shows the number of moves the estimate rests on.
- *Interval.* The card shows an 80 % interval: a seeded percentile bootstrap of the mean of the capped losses (400 resamples), mapped through the same function. It shows the sampling noise of the player's moves only. It does not include the noise of the calibration.

**When it runs.** `web/src/skill/tracker.ts` (`SkillTracker`, framework-free) runs one analysis at a time, newest human move first, in the background of the engine worker.

- It starts only while the engine is not thinking and it is the human's turn, after the legal moves of the position are loaded, and after the game has been quiet for 800 ms. One worker handles one request at a time and an analysis takes about a second. Without the quiet period, an analysis started right after the engine's move delayed the legal-move request of the next turn (found by the browser test `web/e2e/flow.spec.ts`). A player who moves faster than 800 ms after the engine's reply never waits for an analysis; one who moves while an analysis runs waits for it, up to about one second, before the engine starts its search.
- It aborts the running analysis when the engine starts to think, when the history no longer contains the analysed position (undo, new game, a loaded game), and when the engine loads or is replaced. The adapter then restarts its worker, as for any abort. A result that arrives after an abort is dropped.
- Results are cached by position and move. Undo, Back and an engine switch do not repeat finished work. The cache is valid across engines because all browser engines return identical analysis scores.
- Only moves that the person at the board played count. The moves of an opened game link and the moves before a swap of sides are not analysed. The card shows the progress of the current game as "Analysing your moves: n of N".
- While a net engine plays, the moves are measured by its classical analysis engine ([analysis for the net engines](#analysis-for-the-net-engines)); the scores are the same as with a classical engine. The button "Match engine to my strength" still sets a node budget, which a net engine does not use: it searches by simulations.
- A server engine rejects `analyse` with the code `unsupported`. The tracker then stops, and the card says that this engine cannot analyse moves. Choosing another engine tries again. Any other error stops the tracker and the card says so; the next engine switch resets it.

**Kept over many games.** The losses of the measured human moves are kept in this browser, in `localStorage` under the key `ml.skill.v1` (`web/src/skill/ledger.ts`). Each entry holds only a 64-bit hash of the position with the move played, and the loss; no moves are stored. The store keeps at most 1,000 entries (`LEDGER_MAX`), the newest ones. Nothing leaves the browser. The estimate uses all stored moves, over all games on this device. If `localStorage` is blocked, the store lives in memory until the page closes.

Two buttons on the skill card are for the case that another person takes over the device:

- "Pause measuring" stops the analysis and the recording. The pause is stored too, so it survives a reload. Moves played during a pause never count, also not after "Resume measuring".
- "Delete measurements" clears the store and starts counting from the current position; the moves played so far stay out.

**Variants.** The ledger (the stored list of measured moves, `web/src/skill/ledger.ts`) is kept per jump rule. Each entry belongs to the rule under which its move was played, and the estimate uses the entries for the rule of the running game. The `localStorage` key stays `ml.skill.v1`. The entries for the adjacent rule are the `entries` list, which was the only list before the variants; the long-hop entries are an optional second list `long`. Older stored data lack `long`, and the reader accepts that. A damaged `long` list voids the stored data like any other damage. "Delete measurements" clears every list. Three-player games are not measured: the tracker starts no analysis, `TrackerState.enabled` is false, `ledger` is empty, and the skill card shows nothing. `TrackerState` (`web/src/skill/tracker.ts`) carries `variant`, `enabled` and `calibrated`. `estimateForVariant(losses, calibration, variant)` in `web/src/skill/estimate.ts` returns the estimate with a flag `calibrated`, or `null` for three players.

**5 rows.** The ledger also keeps the board sizes apart. The same `ml.skill.v1` store holds two more optional lists: `five` for adjacent jumps on 5 rows and `fiveLong` for the long hop on 5 rows (`listOf` in `web/src/skill/ledger.ts`). Data stored before the board size existed lack both lists, and the reader accepts them. Origin: the owner's decision of 2026-11-20 ("on but uncalibrated, own ledger per jump rule and board size"); the owner's decision of 2026-12-19 added the calibration of 5 rows (paragraph "5-row calibration (2026-12-19)" below). Rationale: a loss in points stands for a different strength with 15 pieces than with 10, so the losses of the two sizes stay apart. Limit: a list holds 1,000 entries, which is about eight full 5-row games (250 plies) and about ten 4-row games.

**Rules without a calibration: the long hop, open and pass-through corners, three players.** Both calibration files come from two-player games with adjacent jumps and closed foreign corners. Nobody has measured which node budget matches a loss statistic under any other rule. A two-player game under the long hop, or with `pass-through` or `open` corners, therefore borrows the table of its board size and carries `calibrated: false`. The skill card then adds the note "This estimate uses the calibration of the classic game on the same board size. For the long hop, and for foreign triangles set to “Jump through” or “Open”, it is only a rough guide." (key `skill_uncalibrated`) A three-player game gets no estimate. `skillCalibrated` in `web/src/skill/estimate.ts` is true only for two players with adjacent jumps and closed corners, on 4 and on 5 rows. A calibration of the long hop needs `scripts/web/calibrate-skill.zsh` to play that rule first; it plays only the adjacent rule.

**5-row calibration (2026-12-19).** The table for 5 rows is `web/src/skill/calibration.r5.json`: the layout of `calibration.json` plus the field `"rows": 5`. `calibrationFor(rows)` in `web/src/skill/data.ts` picks the table of a board size: `calibration.json` for 4 rows (it has no `rows` field, which counts as 4) and `calibration.r5.json` for 5 rows. For a file whose content is malformed or names another size it returns `null` and never throws; the caller then falls back to the 4-row table and marks the estimate as not calibrated. A missing file cannot reach that path, because both files are imported statically and the build fails first. `estimateForVariant` also marks an estimate as not calibrated when the size of its table differs from the game's. Origin: the owner's decision of 2026-12-19 to calibrate 5 rows as well, the default board of a fresh browser. Method, measured on 2026-12-19: 13 budgets from 50 to 500,000 nodes, 16 games each with the seeds 1000 to 1015 and 4 random opening plies, move limit 250. The analysis at 20,000 nodes measured the losses. The engine was built at commit `588b248` with uncommitted changes in the tree. The finished games, the commands and the re-aggregation are in `models/runs/skill-calibration/` and its README. Result, statistic raw / smoothed: 50 nodes 20.7 / 20.7, 200 nodes 20.1 / 20.0, 1,000 nodes 14.3 / 14.3, 5,000 nodes 10.2 / 10.2, 20,000 nodes 8.0 / 8.0, 50,000 nodes 6.0 / 7.5, 500,000 nodes 9.4 / 7.5. As on 4 rows, `resolvedUpTo` is 50,000. The raw ladder rises with the budget at 4 of 12 neighbouring pairs. The largest rise, +1.58 points from 100,000 to 200,000 nodes, is 3.5 to 3.6 standard errors of the difference. The file stores the standard errors rounded to 0.01, so the ratio is known only to that range. The moves of one game are not independent, so the true figure is smaller. 500,000 nodes lose more than 200,000 nodes for the reason given under *Monotonicity* below: the analysis at 20,000 nodes cannot confirm the moves of a much deeper search. Limits: a person who plays 15 pieces may lose points in other ways than an engine (see the limits below); the table rests on one measurement with one engine build.

**Calibration.** The mapping from the statistic to a node budget comes from measurements, not from a model. `scripts/web/calibrate-skill.zsh` (code in `scripts/web/calibrate-skill.mts`; run it inside `devenv shell`, after `devenv tasks run web:engines web:tables`) lets the C++ engine play whole games against itself at each node budget that `--rungs` lists. Both tables use the 13 budgets from 50 to 500,000 nodes in the table below, so `--rungs` must list all 13. Without `--rungs` the script plays only its 10 default budgets from 500 to 500,000 nodes (`DEFAULT_RUNGS` in `calibrate-skill.mts`). The first 4 plies are random legal moves, seeded with 1000 to 1015, the same 16 seeds for every budget (`--games 16`; the default is 12 games). For every engine move after the opening, the script measures the loss with the same analysis as the app (`analyse` at `SKILL_NODES`, same engine code). `web/src/skill/calibration.json` holds the result with the seeds, the number of games and moves, the engine version, the date and the definition of the statistic.

Result (16 games per budget, both sides measured, committed on 2026-11-18, engine built from commit `3ac176f`):

| Budget (nodes) | Moves | Statistic ± standard error | Median | After smoothing |
|---|---|---|---|---|
| 50 | 1,448 | 19.5 ± 0.7 | 7 | 19.5 |
| 100 | 1,489 | 19.0 ± 0.7 | 6 | 19.0 |
| 200 | 1,642 | 18.7 ± 0.6 | 9 | 18.7 |
| 500 | 1,540 | 16.2 ± 0.6 | 5 | 16.2 |
| 1,000 | 1,452 | 13.8 ± 0.6 | 0 | 13.9 |
| 2,000 | 1,553 | 14.0 ± 0.6 | 2 | 13.9 |
| 5,000 | 1,451 | 10.6 ± 0.5 | 0 | 10.6 |
| 10,000 | 1,416 | 10.1 ± 0.5 | 0 | 10.1 |
| 20,000 | 1,533 | 8.7 ± 0.5 | 0 | 8.7 |
| 50,000 | 1,447 | 7.0 ± 0.5 | 0 | 8.0 |
| 100,000 | 1,479 | 6.7 ± 0.4 | 0 | 8.0 |
| 200,000 | 1,532 | 7.8 ± 0.4 | 0 | 8.0 |
| 500,000 | 1,463 | 10.3 ± 0.6 | 0 | 8.0 |

The standard error treats the moves as independent, which they are not (moves of one game share a position type), so it is optimistic.

- *Monotonicity.* The raw ladder is not monotone: 3 of 12 neighbouring pairs increase with the budget (1,000 to 2,000, 100,000 to 200,000, 200,000 to 500,000). The first increase (0.2 points) is within the standard error. The other two are larger than the combined standard error (1.2 points against about 0.6, and 2.5 against about 0.7), and the last shows the effect: 500,000 nodes lose more against the 20,000-node analysis than 100,000 nodes do. A search with much more budget than the analysis sees better moves than the analysis can confirm, so "agreement with a 20,000-node search" stops measuring strength there. The app therefore uses the isotonic fit (pool-adjacent-violators, weighted by the number of moves): the closest fit that never increases with the budget. The column "After smoothing" shows it.
- *The strong end.* From 50,000 nodes on, the smoothed ladder is flat. `resolvedUpTo` in `web/src/skill/calibration.json` (50,000) is the first budget within one standard error of that plateau, and the mapping uses only rungs up to it. A player whose statistic is as low as that or lower gets "at least 50,000 nodes" (the card says the real strength may be higher). Levels 4 and 5 (100,000 and 500,000 nodes) lie on the plateau, so this method cannot tell them apart from each other or from 50,000 nodes. A higher `SKILL_NODES` would move that limit up and make the background analysis proportionally slower.
- *The weak end.* The engine at 10 and 20 nodes gave the same results as at 50 nodes (all 16 games gave the same number of moves and the same statistic), so 50 nodes is the weakest setting. Its statistic, 19.5, is far below that of a random mover: a test on the real engine measured 86.4 for 12 random moves (seed 2). A player who loses more than 19.5 points per move on average is weaker than anything the engine can be set to; the card then says "weaker than anything measured", and the button sets 50 nodes.
- *The mapping* (`nodesForStat` in `web/src/skill/calibration.ts`) is piecewise linear between ladder points on log(nodes) and clamped at both ends. On a plateau it returns the middle of the plateau on the log scale. The card describes the result relative to the five levels ("between level 2 and level 3"), rounds it to two significant figures and shows the interval in nodes. Levels are counted from 1, as in the engine card.

**The button.** "Match engine to my strength" sets a custom level: `level` is then a node budget of 10 to 5,000,000 instead of an index 0 to 4 (`web/src/skill/level.ts`). The engine card shows "Custom" and the budget, and the game URL carries the budget in `l=` (see [game URL](#game-url)). The game stays: `onApply` in `App.tsx` makes a new engine game with the new budget, and the engine replays the history on its next search. "Back to preset level" goes back to the last preset level. The engine sheet shows the default level while a custom level is active; applying it replaces the custom level.

**Limits.**

- Few moves mean a wide interval; 8 moves are a minimum, not a good sample. Games differ in how hard the positions are, and the statistic does not correct for that.
- The estimate says how much your moves lose against this program's own evaluation at 20,000 nodes. It is not a rating, says nothing about other players, and is not comparable with Elo. Different engines give the same numbers, because the analysis scores are identical in all browser engines; the estimate does not depend on which engine you play against.
- The calibration measures engines playing against themselves. A human may lose points in other ways than an engine with a small budget does, so the same statistic can mean a different strength for a human. The mapping is only an approximation of "the engine that loses as much as you do".
- The data come from one engine build. A change to the search or the evaluation makes `calibration.json` and `calibration.r5.json` stale, and both must be measured again. For 4 rows, run `scripts/web/calibrate-skill.zsh --work DIR --games 16 --rungs 50,100,200,500,1000,2000,5000,10000,20000,50000,100000,200000,500000`, then `scripts/web/calibrate-skill.zsh --aggregate --work DIR --out src/skill/calibration.json`. The wrapper changes into `web/`, so a relative `DIR` and the `--out` path are relative to `web/`. For 5 rows, the commands are in `models/runs/skill-calibration/README.md`.

**Tests.** `web/src/skill/*.test.ts` cover the statistic, the interval, the mapping, clamping, the minimum-moves rule, isotonic smoothing, the level encoding and the tracker (with a controllable fake engine). `web/src/app/App.skill.test.tsx` runs the app with the fake engine. `web/src/skill/skill.real.test.ts` plays a simulated player on the real C++ engine: the best mover gets the strongest end of the ladder, the random mover the weakest (skipped when the engine build is missing). `web/e2e/skill.spec.ts` runs the whole flow in a browser.

### Planned: human data export

**Not built.** This subsection describes a planned feature. No code for it exists, and the app today has no way to export or send the measurements.

**Purpose.** A planned Elo study rates the engines of each game type, with the classical engine at level 3 (20,000 nodes) as 1000. For a human it gives only an estimate: the skill estimate names the node budget that loses as much per move as the person does, and the study reads the rating of that budget from its scale. The result is labelled as a move-quality equivalent with a modelling error of unknown size, not a measured rating ([limits](#skill-estimate) above). The study can use a person's losses only if they leave the browser. Today they stay in `localStorage` under `ml.skill.v1` and nothing leaves the browser.

**Origin.** The owner's decision of 2026-11-26: humans get the estimate only, and the plan keeps an export function in the browser for later.

**What the ledger holds today** (`web/src/skill/ledger.ts`, `web/src/skill/tracker.ts`):

- Per list, up to 1,000 pairs `[hash, raw loss]`, oldest first. The raw loss is the loss before the cap of 200 points.
- The lists are `entries` (adjacent jumps, 4 rows), `long` (long hop, 4 rows), `five` (adjacent jumps, 5 rows) and `fiveLong` (long hop, 5 rows). Three-player games are never measured.
- The hash is `hashKey` over the move list of the game up to and including the measured move (`history.slice(0, i + 1).join(',')`), 64 bits as 16 hex characters. The source calls it "not a secret".
- The ledger records no date, no game boundary, no engine version and no foreign-corner rule. A list can therefore mix games with closed and with open foreign corners.

**Two options.**

| | A. Download a file | B. Send to a serverless endpoint |
|---|---|---|
| What the person does | presses a button on the skill card; the browser saves a JSON file; the person decides whether to send it and by which channel | presses a button; the page posts the data to a small function on a cloud host (for example a function URL on AWS Lambda) |
| Offline | works offline; it needs no network | needs the network; offline it must fail or queue the request |
| Server | none; the static site stays static | a function, a store for the results, CORS for the site's origin, logs, an owner who runs it |
| What the receiver learns besides the data | only what the person's chosen channel reveals | the IP address and the time of every request; the cloud host logs them, whatever the function itself stores |
| Privacy law | the app collects nothing; the person sends the file like any other file | the IP address is personal data in the EU (Court of Justice, case C-582/14, Breyer, 2016), so the site needs a privacy notice and a lawful basis |
| Data quality | the person can edit the file | anyone can post invented or repeated data; without accounts the endpoint cannot tell people apart or stop a flood |
| Cost and care | a button and a test | a cloud account, rate limits, monitoring, deletion requests |

**Recommendation: option A, the file download.** Rationale: the published site is a static GitHub Pages site that plays offline after one visit ([the two modes](#the-two-modes), [installable app and offline cache](#installable-app-and-offline-cache)), and the owner's request of 2026-11-26 adds two more goals: no accounts and no tracking. A download keeps all three properties. An endpoint breaks the first and makes the second and third hard to promise, because the host sees the IP address of every request. The study gains little from an endpoint: without accounts it cannot trust a posted result more than a file. Limit: a download depends on each person sending the file by hand, so few files may arrive. If that turns out to be too few, an endpoint can accept the same file format later, behind its own opt-in and privacy notice.

**Planned file content.** A new format, not the raw `ml.skill.v1` text:

- `schema` (`ml.skill.export.v1`), the export date (day only), and the engine id and version of `web/src/skill/calibration.json`, so the receiver knows which analysis measured the losses.
- Per list: the raw losses in their stored order, the count, and the game type it belongs to (`entries` is two players, adjacent jumps, 4 rows).
- No hashes. Rationale: the first entry of a game started in the app is the hash of one or two moves, and trying the few legal opening moves finds them, so the hashes reveal the start of each game. They also let a receiver link two exports of the same person. The study needs only the losses.
- No paused flag, no browser data, no identifier of the person or the device.

The skill card would show the counts before the download and say that the file holds move losses only. The texts for that dialog are not written yet.

**The game record `ml.games.v1`.** Since 2026-12-19 the browser also keeps a record of each finished game ([URL fields and stored data](#url-fields-and-stored-data)). It holds what a later calibration against people needs and the ledger lacks. Each record is one game, with its date and game type. It names the engine of each seat with id, version, style, rung and budgets. It also holds the result, the number of undos, the guide level and, for the newest 50 games, the moves. The seats are generic, so the same format also describes a game of two people. Three things are missing: the person's consent, an export format for game records, and a way to send them. All three are out of scope of the adaptive mode (owner's decisions of 2026-12-19). Like the ledger, the record stays in the browser. The rule "no hashes" above has a counterpart here (inference). The random game id, the date and the move list can link two exports of the same person. A game export therefore needs the same decision for each of them.

**Limits.** The export carries the limits of the ledger: no game boundaries, no dates, no foreign-corner rule, at most 1,000 moves per list. A person who plays on several devices has several ledgers. The losses depend on the analysis engine build; after a change of the search or the evaluation, files of different builds must not be pooled.

## Net engines

**TL;DR:** `net-wasm` and `net-webgpu` play with Monte Carlo tree search (MCTS) guided by a neural network, in the browser. Both run the Java MCTS, compiled by TeaVM, in a Web Worker. They differ in where the forward pass of the network runs: `net-wasm` uses C++ compiled to WebAssembly with SIMD on the CPU, `net-webgpu` uses WGSL (WebGPU Shading Language) kernels on the GPU. The player chooses a **model** (a network file) and a **strength** (50, 200 or 800 simulations per move) in the engine sheet. Without a usable model or backend the engine still answers every move: it plays random legal moves and says why. `net-webgpu` without a working GPU plays with the CPU forward pass instead. The models themselves are described in [models](models.md).

### Terms of this section

- **Model:** one trained network, shipped as a packed safetensors file in `web/models/` and listed in `web/models/models.json` ([models](models.md)).
- **Simulation:** one step of the MCTS: walk down the search tree, evaluate one new position with the network, update the tree. More simulations per move play stronger and take longer.
- **Forward pass:** one evaluation of the network for a batch of positions. It returns the move priors (policy) and the expected result (value).
- **Backend:** the code that runs the forward pass. `wasm` is the C++ WebAssembly backend (`web/src/engines/net/wasm-backend.ts`), `webgpu` the WebGPU backend (`web/src/engines/net/webgpu-backend.ts`). Both implement the interface `NetBackend` (`web/src/engines/net/backend.ts`).
- **Leaf batching:** the search collects several positions to evaluate and sends them to the backend in one forward pass. A GPU needs batches to be efficient, but the search chooses each position in a batch without the result of the others, which costs strength (see [measurements](#measurements-of-the-net-engines)).
- **Flavour:** one build of the C++ backend for one WebAssembly instruction set: `relaxed` (SIMD with the relaxed-SIMD fused multiply-add), `simd` (SIMD, 128 bit) or `scalar` (no SIMD). The loader probes the browser and takes the first that works, in this order.

### Choosing a net engine

The engine sheet ("Engine and strength") lists the two net engines among the browser engines. When one of them is selected, the sheet shows two more groups:

- **Model.** "None" comes first. Below it, the sheet offers only the models that can play the variant of the game (`modelFits` in `web/src/engines/net/model-manifest.ts`); a note says when models are hidden for that reason. A variant in `models.json` has no foreign-corner field and therefore means closed foreign corners; its optional `rows` field is the board size (missing means 4, see "5 rows" below). Each model shows its description, its packed size and the strength figures of its manifest entry for the player count and board size of the game (`strengthFacts` in `web/src/engines/net/model-strength.ts`). The sheet prints only what was measured, with the player count, jump rule, opponent and simulation count of the measurement; a model without a figure for that player count says "Strength not measured for this variant".
- **Strength.** 50, 200 (default) or 800 simulations per move. For the CPU backend each preset shows a typical time per move (15, 58 and 241 ms; see [measurements](#measurements-of-the-net-engines)). The sheet states no Elo per preset, because only the model figures were measured.

Selecting `net-webgpu` starts a WebGPU probe (a real adapter and device request, `isWebGpuAvailable`); the sheet shows "Checking WebGPU …" and then the result. The probe code is not part of the main bundle; it loads on the first probe.

**Which model plays when none was chosen.** `resolveModel` in `web/src/engines/net/selection.ts` decides, for the variant of each game:

| What the person chose | Model that plays |
|---|---|
| nothing yet (also a stored model that is no longer in `models.json`) | the model chosen last, if it is in `models.json` and can play the variant; else the strongest model for the variant (`bestModel`); else none, with the warning `no-model` |
| "None" | none: the warning `no-model` and random moves |
| a model that can play the variant | that model |
| a model that cannot play the variant | the strongest model for the variant; if there is none, the chosen model stays and the engine reports `model-variant-mismatch` |

The sheet checks the model that will play, also when the app picked it. Apply keeps the stored choice when the person did not touch the model list, so a chosen expert model plays again in the next 2-player game. `bestModel` ranks by the figures of `models.json` for the variant: a model with a figure beats one without; between two, the figure against the larger node budget wins, then the higher Elo (2 players) or share of the points (3 players). The figures are not on one scale, so this is a rule of thumb. Without figures the model with more weights wins. The automatic pick keeps the stored strength, which is 200 simulations (the middle preset) unless the person changed it.

The model is read at every new game (`NetSelectionStore.modelFor`, passed as a function to `SwitchableEngine.setNet`), so a new variant in the start dialog gets its own model without a reload of the engine. The start dialog only judges the choice; it does not change the stored selection, so cancelling it changes nothing.

Origin: the project owner reported on 2026-11-20 that a net engine started with the model "None". Rationale: "None" as the default made a net engine play random moves until the person found the model list. "None" stays a choice, because it is the way to see the fallback on purpose.

The sheet judges the selection before the game starts, with the same rules as the engine (`evaluateSelection` in `web/src/engines/net/selection.ts`), and shows the warnings the engine will report. The start dialog and the "Continue this game?" dialog of a game link show the same warnings for the variant they are about to start.

**5 rows.** A variant entry in `models.json` may carry `"rows": 5`; an entry without it means 4 rows. Only `small-2p-adjacent-r5-expert` lists 5 rows, for 2 players with the neighbour jump and closed foreign corners, so a new game (5 rows by default) with a net engine plays that model, and no 4-row model is offered for it. The other three 5-row variants have no model: the sheet hides all models with the note `net.model.hidden` ("Not shown: models that do not play this variant"), and a net engine reports `no-model` (text "No net has been trained for this variant on 5 rows") or `model-variant-mismatch` and plays random legal moves. The engine core plays a network only on a board size that its metadata key `triangle_rows` lists (`WebNetCore.rowsRefused` in `teavm-net/src/main/java/sternhalma/webnet/WebNetCore.java`, code `unsupported`); `NetCore` (`web/src/engines/net/core.ts`) names the sizes of a 5-row model with `setWeightsInfoRows`, and the loader refuses a file whose key differs from the manifest (`model-mismatch`). Its strength figures carry the suffix `_r5` (for example `mcts200_vs_ab102400_adjacent_r5`): they were measured against the classical 5-row player and are shown and compared only for 5-row games (`strengthFacts` in `web/src/engines/net/model-strength.ts`, `bestModel` in `web/src/engines/net/selection.ts`). Origin: the owner's decision of 2026-11-22 to ship a network for the new default board ([training, five-row expert net](training.md#five-row-expert-net)). Rationale: the input planes of a 4-row network mark the 10-cell corners, so it cannot read a 15-cell house. **Old open tabs:** an app built before the `rows` field rejects a variant with three keys, but every app reads only the manifest compiled into its own bundle (`listModels` in `web/src/engines/net/model-manifest.ts`), and the files of the 4-row models keep their names and bytes, so a tab that stays open on the old version keeps playing; the test `keeps the 4-row entries in the shape {jump, players}` in `web/src/engines/net/models.test.ts` pins this. Expiry: models for the other 5-row variants.

**Foreign corners.** Every shipped model was trained with closed foreign corners only. Like a model without an entry for long hops or three players, no model fits a game with `pass-through` or `open` corners: the sheet hides all models with the note that models are hidden for this variant (see "Model." above), and a net engine reports `no-model` (nothing chosen) or `model-variant-mismatch` (a model chosen) and plays random legal moves of the rule. The start dialog shows these warnings as soon as such a rule is chosen with a net engine selected. Origin: the owner's decision of 2026-11-20 to mirror the handling of the other untrained variants. Rationale: a net that was never trained for a rule should not look like it plays it; the classical engines play every rule. Limit: the net code itself can play these rules, because the search masks the policy with the legal moves of the rule (`WebNetCoreTest.playsLegalMovesWithOpenForeignCorners`); a model trained for them only needs a variant entry with the field, which the manifest format does not have yet. Expiry: a model trained under `pass-through` or `open`.

### Warnings and fallbacks

A net engine always answers `choose()`. When it cannot use a network it plays a uniformly random legal move and reports warnings (`EngineWarning` in `web/src/engines/warnings.ts`). The engine computes the warnings again at every `newGame`, so they disappear when the cause is gone.

| Warning code | When | What plays | Action in the UI |
|---|---|---|---|
| `no-model` | the model is "None", or nothing was chosen and no model can play the variant | random legal moves | "Choose a model" opens the engine sheet at the model group |
| `model-variant-mismatch` | the chosen model cannot play the variant of the game and no other model can (else that one plays), or its input planes or player count do not fit | random legal moves | "Choose another model" |
| `backend-unavailable`, fallback `wasm` | `net-webgpu` with a usable model, but WebGPU does not work (no API, no adapter, device failed or lost) | the network, on the CPU backend | none; shown as information, not as an alert |
| `backend-unavailable`, fallback `random` | no backend can run: the CPU backend failed, or no WebAssembly flavour loads | random legal moves | none |
| `model-load-failed` | the model is not in `models.json`, its file cannot be fetched or read, it fails verification, or the backend rejects the weights | random legal moves | "Load again" |
| `fallback-random` | the consequence of one of the causes above | random legal moves | none |

The UI shows `fallback-random` on its own only when it is the only warning; otherwise the text of the cause already says that the engine plays random moves (`describeWarnings` in `web/src/ui/net-warnings.tsx`).

**Rationale for the CPU fallback of `net-webgpu`:** a working network on the CPU plays better than random moves. It is the one case in which a missing backend does not lead to random moves (`web/src/engines/net/core.ts`).

Each warning carries a reason code (`ReasonCode`, for example `webgpu-no-adapter` or `verify-failed`). The UI shows a localised sentence per code (catalog keys `net.reason.<code>` in `web/src/i18n/`) and puts the technical English text in a collapsed "Details" element.

Where the warnings appear:

- **Engine sheet:** the full list with action buttons, in a live region, so a screen reader announces a new warning.
- **Engine card:** the full list with action buttons. The card shows "Simulations", the number, and a tag for what played: "CPU", "WebGPU" or "random moves".
- **Play screen notice:** one line above the board, only while a net engine plays random moves or uses the CPU instead of WebGPU, with a button that opens the engine sheet. The notice takes its own row in the grid layout of the play screen only while it is shown, so the board keeps its position in a classical game and in a net game without warnings (`NetNotice` in `web/src/ui/net-warnings.tsx`).
- **Figures of the last engine move:** for a net engine, the simulations, the time and the backend that computed the move ("Played with").

### Stored selection

The engine, the model id and the simulation count are kept in `localStorage` under the key `ml.net-selection` (`loadSelection` and `saveSelection` in `web/src/engines/net/selection.ts`). This is a per-browser convenience: a blocked or full storage only means that the next visit starts from the defaults.

- **Model and simulations persist** across visits. The model chosen last is also kept apart, under the key `ml.net-last-model`, for the automatic pick ([choosing a net engine](#choosing-a-net-engine)). Choosing "None" does not overwrite it.
- **"Nothing chosen" and "None" are told apart by a version field.** The stored text carries `"v": 2`; a missing `modelId` means nothing chosen, `null` means "None". The earlier format had no `v` and wrote `modelId: null` as its default, so a stored null without `"v": 2` means nothing chosen: the person could not have told the default from an explicit "None" then.
- **The engine does not.** At page start a stored net engine is replaced by the classical default engine (`java-wasmgc`, [ADR 0003](adr/0003-teavm-default-engine.md)) in `web/src/app/App.tsx`. Rationale: `EngineSession` (`web/src/app/session.ts`) always loads a classical engine first. If the stored net engine stayed in the selection, the start dialog and the sheet would show its warnings although a classical engine plays.
- **Invalid values fall back per field:** a damaged text gives the default selection, an unknown engine id the default engine, an unknown model id "nothing chosen", and a simulation count that is not a preset 200.
- The game link (see [game URL](#game-url)) holds neither the engine nor the model.

### Where the code is

| Path | Content |
|---|---|
| `web/src/engines/net/index.ts` | the definitions of `net-wasm` and `net-webgpu` for the engine registry ([the engines](#the-engines)) |
| `web/src/engines/net/core.ts` | the search loop around a backend and the fallback rules |
| `web/src/engines/net/handler.ts`, `worker.ts` | the worker request handler and its `postMessage` glue |
| `web/src/engines/net/wasm-backend.ts` | the CPU backend: flavour probes and loader of the C++ module |
| `web/src/engines/net/webgpu-backend.ts`, `webgpu-shaders.ts` | the GPU backend: probe, WGSL kernels (F32, tiled) |
| `web/src/engines/net/models.ts`, `model-manifest.ts`, `safetensors.ts`, `sha256.ts` | model manifest, download, verification and F16 to F32 widening |
| `web/src/engines/net/selection.ts`, `web/src/app/net-selection.ts` | the selection, its evaluation before a game, and its storage |
| `web/src/ui/NetGroups.tsx`, `web/src/ui/net-warnings.tsx` | the model and strength groups of the sheet, the warnings and the play notice |
| `teavm-net/` | the TeaVM facade `WebNet`: the Java MCTS without the forward pass, built for Wasm GC and JavaScript by `scripts/web/build-teavm-net.zsh` |
| `cpp/src/wasm/net_api.cpp` | the C API of the C++ forward pass, built once per flavour (`sh_net_flavour` in `cpp/CMakeLists.txt`, run by `scripts/web/build-wasm.zsh`) |
| `web/models/` | the packed models and `models.json` ([models](models.md)) |

### Measurements of the net engines

The figures below were measured during the development of the net engines in November 2026. The forward-pass and match figures come from an Apple M3 Max. The logs under `data/` are git-ignored and exist only on that machine; the scripts that produce them are in the repository.

**Forward pass on the CPU.** The C++ WebAssembly backend evaluates about 3,100 positions per second with `simd` and about 4,000 with `relaxed`, at batch 1, in Chrome 156, Firefox 157 and Node.js (Apple M3 Max, median of 5 rounds; `scripts/bench-net-wasm.zsh`). The Java reference network (`sternhalma.nn.Network` in `nn/`, [network](network.md)) compiled by TeaVM reaches only 126 to 163 positions per second in the same benchmark. For this reason the Java code runs only the search, and C++ runs the forward pass.

**Forward pass on the GPU** (`scripts/bench-net-webgpu.zsh`): 0.5 ms per forward pass at batch 1, 0.55 ms at batch 4 (about 7,300 positions per second), 0.64 ms at batch 16. With several batches in flight (pipelined), up to about 60,000 positions per second at batch 16. The largest difference from the Java reference is 2 % of the project tolerance (|fast − ref| ≤ 1e-4 + 1e-3 · |ref|, [network](network.md)), on a real GPU and on SwiftShader (a software GPU that runs on CI machines without one; `web/e2e/webgpu-backend.spec.ts`).

**Time per move** with the expert model on the CPU backend in Node.js, on a fast desktop-class CPU (the code records no machine name next to the figures): 15 ms at 50 simulations, 58 ms at 200 and 241 ms at 800 (`SIMS_MS` in `web/src/ui/NetGroups.tsx`). A phone is slower. There is no such figure for WebGPU.

**Leaf batching costs strength.** Measured in Java by the batch-size sweep (`scripts/b3-batch-sweep.zsh`; "b3" is the internal task name) with the expert model against `BEST_SPEC` at 25,600 and 102,400 nodes, 100 opening pairs per match, seed 3001, as paired differences of the match score (the share of points of the network; 0.5 is even, not the search score of the Terms) against batch 1 (`data/b3/report.txt`, written by `scripts/b3-batch-report.zsh`):

Each cell holds two differences: against 102,400 nodes, then against 25,600 nodes.

| Simulations | Batch 4 | Batch 8 | Batch 16 | Batch 32 |
|---|---|---|---|---|
| 200 | -0.010 / -0.035 | -0.078 / -0.075 | -0.26 / -0.20 | -0.42 / -0.34 |
| 800 | not run | -0.010 / not run (no measurable difference) | not run | -0.16 / not run |

The 800-simulation row is against 102,400 nodes only. Hence the defaults of `defaultBatch` in `web/src/engines/warnings.ts`: batch 1 on the CPU, where batching gains nothing; on WebGPU batch 4 below 800 simulations and batch 8 at 800.

**Race play off costs nothing measurable.** Race play (`race=1`) means that in a position without contact the player takes the move from the race table without searching ([offline mode](offline-mode.md)). In the browser the MCTS runs without the race table (`race=0`). Paired against the same matches with `race=1`, the match-score differences were 0.0000 to -0.005, none significant (200 and 800 simulations, batch 1 and 4, `data/s1/report.txt`, written by `scripts/s1-report.zsh`; "s1" is the internal name of this measurement task, unrelated to the adjudication criterion S1 of [endgame and opening](endgame-and-opening.md#the-criterion-s1-adjudication)).

**Model strength.** The sheet shows only the figures of the `strength` field of `web/models/models.json`; their origin is in [models](models.md#measured-strength).

**Download size.** A typical first load of a net engine fetches 228,475 bytes as gzip (the TeaVM facade for Wasm GC and the `relaxed` flavour; `downloadGzipBytes` in `web/public/engines/engines.json`), plus the model: 114,957 bytes for the expert model and 115,866 bytes for the shared model.

### WebGPU support in browsers

State on 2026-11-19: Chrome and Edge from version 113, Safari 26, Firefox 141 on Windows and Firefox 145 to 147 on macOS with Apple silicon; Linux and Android partly. caniuse counts 86.8 % of users with full and 1.8 % with partial support. In every other browser `net-webgpu` plays with the CPU backend, as described in [warnings and fallbacks](#warnings-and-fallbacks).

The WebGPU backend uses F32 kernels only and does not request the optional features `shader-f16` or `subgroups`. Optional features are not present on every adapter, so using them would need a second set of kernels. Origin of the decision: not recorded.

## Explain this position and live figures

**TL;DR:** The play screen has a card "Explain this position" with five links into the about pages (the Info part, `#/about/<topic>`). A link press copies the current game into memory and opens the page; it starts no engine and downloads nothing. Four figures on those pages then offer a **live switch**, "Example" or "My game (ply N)"; the fifth, Fig. 3.2, offers "My game (ply N)" as a fourth entry of its position selector. Only choosing "My game" starts an engine worker, and that worker computes the figure for the copied position in the reader's browser. The classical figures use a classical browser engine. The net figures use `net-wasm` and may download it and the expert model of the board size on first use, about 345 kB. All five figures work in live mode for the classic game (2 players, neighbour jump, closed foreign triangles) on 4 and on 5 rows; on 5 rows the net figures use the 5-row expert `small-2p-adjacent-r5-expert`. Parts that have no live form keep the precomputed example and say so. Time and memory of a live run are not measured, except one end-to-end timing for Fig. 3.3 (about 0.8 to 1.0 s).

### Terms of this section

- **Example data:** the JSON files in `web/src/about/data/` that the figures show by default. They were computed in advance (in Java or by a Vitest generator) for a mid-game position after 30 plies (`eval-mid.json` `history`) and committed. Fig. 2.1, alpha-beta, has no live mode and uses its own examples: a position after 24 plies (`ab-tree-mid.json`) and the start position (`ab-tree-start.json`).
- **Snapshot:** the copy of the game that a link of the card stores (`LiveSnapshot` in `web/src/about/live/types.ts`): the move history, the variant, the ply count and whether the game was over. It does not follow later moves. It lives in the memory of the page (`App.tsx`, state `explain`), so a reload loses it. Every press makes a new snapshot with a new `id`.
- **Live switch:** the control "Position: Example | My game (ply N)" of a live figure (`LiveSwitch` in `web/src/about/kit/Manipulate.tsx`). Fig. 3.2 has no switch: its position selector gains a fourth entry "My game (ply N)" instead.
- **Example mode, My-game mode:** the two sides of the switch. In My-game mode the figure shows numbers computed in the browser for the snapshot.
- **Info engines:** the engine workers that My-game mode starts, separate from the worker of the game (`LiveEngines` in `web/src/about/live/engines.ts`). There is at most one classical and one net Info engine per open topic page.
- **Data chip:** the line in the foot of a live figure that says where the numbers come from: "Example position, precomputed, ply 30", or "Your game, ply N, computed in your browser". A part that stays the example even in My-game mode carries "Example position (precomputed)".

### The card on the play screen

The card comes directly after "Copy link" in the card list (`web/src/app/ExplainCard.tsx`, placed in `web/src/app/PlayScreen.tsx`), so it is in the wide side column and in the menu of a small screen. Its five links are real `<a href="#/about/...">` elements:

| Link | Opens | Figure |
|---|---|---|
| How deep does the engine see? | `classical/budget` | Fig. 2.2, node budget and search depth |
| How good is each move? | `classical/alpha-beta` | Fig. 2.1b, root scores |
| What the evaluation counts | `classical/evaluation` | Fig. 2.3, evaluation |
| How MCTS chooses a move | `inference/mcts` | Fig. 3.3, MCTS |
| Inside the network | `inference/forward-pass` | Fig. 3.2, forward pass |

The two net links carry the note that the first press of "My game" may download the net engine and a model. The note is the same on both board sizes, because the net figures use the expert model of the board size. The card is disabled, with the reason as text, before the first game starts, when the game is over, and for a variant other than the classic game on 4 or 5 rows (`isClassicAnySize` in `web/src/about/live/classic.ts`, checked in `PlayScreen.tsx`).

**Online games.** The card is available in an online game against a person, and it counts as AI help, which the co-player sees. From the phase `starting` until `over`, the card and its links appear only at the help level `ai` ("With evaluation" or "With net hints", [guide levels](#guide-levels)); below `ai` no snapshot of the live game reaches the about pages. The rules above still apply, so the card stays disabled in every game of three players. The predicate is `engineOutputAllowed(onlineGame, level)` in `web/src/game/hints-policy.ts`; P6 has not wired it into the play screen (status on 2026-12-15). Origin: owner decisions R10 and R12 of 2026-12-14, which replaced owner decision R9 of 2026-12-10 (the card hidden in every live game); the rule is a proposal of the [help spec](plans/2026-12-14-online-help-and-three-players.spec.md#help-levels). Rationale: the figures of "My game" show engine output for the live position. Limit: a copied game link opened in another tab is not reported.

A link does not switch the figure to My-game mode. The reader presses "My game" on the figure. Origin: the project owner's decision for this feature (November 2026). Rationale: a second engine worker costs memory, CPU time and, for the net figures, a download, so it starts only on an explicit press. Limit: this costs one more press; switching on the link press would save it but would start the worker on the link press.

### When workers start and stop

- **Nothing at page load.** Loading the play screen, an about page or pressing a card link starts no worker beyond the game's and requests nothing under `engines/net/` or `models/`. `web/e2e/about-live.spec.ts`, part 1, checks this with `page.on('worker')` and the request log.
- **On the press of "My game".** The figure asks the holder `LiveEngines` for its engine. The first request creates and initialises it; later figures on the same page share it. The classical figures of `#/about/classical` (Fig. 2.1b, 2.2, 2.3) share one classical engine; the two net figures of `#/about/inference` share one `net-wasm`.
- **Stop.** The Stop button fires the run's `AbortSignal`; the engine client then restarts that worker, as for any abort ([the engine interface](#the-engine-interface)). The figure goes back to the example and says "Stopped. The figure shows the example again."
- **Leaving the page.** When the topic page unmounts, the holder terminates its workers. A later press starts a new engine.
- **Results are cached.** A finished result is kept per figure and snapshot `id` (`useLiveRun` in `web/src/about/live/useLiveRun.ts`). Switching back to "Example" and again to "My game" shows it without a new run. A new press of a card link gives a new `id` and a new run.

### Which engines, and what is downloaded

| Info engine | Which build | Download on the first press |
|---|---|---|
| classical | `EngineSession.analysisSource()` (`web/src/app/session.ts`): the first available classical engine in the order `java-wasmgc`, `cpp-wasm`, `java-js` (the same choice as the [analysis for the net engines](#analysis-for-the-net-engines)) | the engine files and the race table `rows2.bin.gz`. The app loaded them at its start, so they come from the precache or the HTTP cache. The worker inflates and holds its own copy of the table. |
| net | `EngineSession.netSource()` (`web/src/app/session.ts`): always `net-wasm` | the net engine, 234,654 bytes gzip in the build of 2026-11-22 (`downloadGzipBytes` of `net-wasm` in `web/public/engines/engines.json`), and the expert model of the board size (`liveModelId` in `web/src/about/live/mcts.ts`): `small-2p-adjacent-expert`, 114,957 bytes, on 4 rows, `small-2p-adjacent-r5-expert`, 115,132 bytes, on 5 rows (`packedBytes` in `web/models/models.json`). Both go into the runtime cache ([what is cached](#what-is-cached)), so a second use works offline. A reader who has played with `net-wasm` already has them. |

The net Info engine is never `net-webgpu`. Rationale: the GPU forward pass rounds differently, so visit counts could differ from the example, and a lost GPU process would add a failure mode that the figures do not need. Origin: the design of this feature in November 2026; the design plan is not in the repository.

### Supported and unsupported games

My-game mode works only for a snapshot of the classic game: 2 players, neighbour jump (`adjacent`) and closed foreign triangles (`isClassicAnySize` in `web/src/about/live/classic.ts`). The board size decides which figures run:

| Figure | 4 rows | 5 rows | Why |
|---|---|---|---|
| Fig. 2.2, node budget and depth | live | live | `newGame` and `choose` ([the engine interface](#the-engine-interface)) play both sizes. On 5 rows the engine is `BROWSER_ROWS5_SPEC` (`search/src/main/java/sternhalma/search/Strategies.java`, C++ `kBrowserRows5Spec`), which plays without the race table, so the note "Your position is a race" (`fig.budget.live.race` in `web/src/about/i18n/en/classical.json`) never shows. |
| Fig. 2.1b, root scores | live | live | `analyse` runs the 5-row analysis player, as for the [move guides](#move-guides). |
| Fig. 2.3, evaluation | live | live | `features` (Java `WebCore.features` in `teavm-web/src/main/java/sternhalma/web/WebCore.java`, C++ `shw_features` in `cpp/src/wasm/wasm_api.cpp`) accepts both sizes. On 5 rows it reports the features of the 15-piece layout, with the feature `dsumPhase` rescaled to 10 pieces ([five-row boards](search-and-evaluation.md#five-row-boards)); that is the evaluation `BROWSER_ROWS5_SPEC` searches with. The page counts the features `inGoal` and `inStart` over the 15-cell houses (`goalHouses`, `startHouses` in `web/src/board/cells.ts`, used in `web/src/about/live/eval.ts`). |
| Fig. 3.3, MCTS, and Fig. 3.2, forward pass | live, 4-row expert | live, 5-row expert | a network reads only the board sizes of its metadata key `triangle_rows` ([network](network.md#input-planes)), so the figures run `small-2p-adjacent-expert` on 4 rows and `small-2p-adjacent-r5-expert` on 5 rows (`liveModelId` in `web/src/about/live/mcts.ts`), and every `newGame` of the run carries the variant of the snapshot. On 5 rows Fig. 3.2 labels planes 3 and 4 "Goal house (15 cells)" and "Start house (15 cells)" and adds the note `fig.forward.live.rows5`: plane 12, the classical evaluation, is 0 there, so the value prior adds nothing. `web/src/engines/net/reference-forward.test.ts` pins the planes of the net facade and the TypeScript forward pass on 5 rows to a golden of the JVM encoder (`testdata/forward-r5.json`, written by `ExplainerDataTest.forwardRows5`). |

On 5 rows the three classical figures show the note `kit.live.rows5` (catalogs `web/src/about/i18n/en/kit.json` and `de/kit.json`) in My-game mode (`LiveRows5Note` in `web/src/about/figures/common.tsx`): the engine plays with the weights fitted on 4 rows with 10 pieces and without the race table, and the weights, the move ratings and the strength levels were not recalibrated for 15 pieces ([search and evaluation](search-and-evaluation.md#five-row-boards)).

Origin: the project owner's request of 2026-11-22, after 5 rows became the default size of a new game, to explain 5-row games wherever the figures stay truthful. Before that, the whole card was disabled on 5 rows. Rationale: the classical engine that plays a 5-row game is the engine the classical figures show, so their numbers describe that game. The net figures first stayed at their example on 5 rows, because a 4-row network has no input for a 15-cell house; that limit ended on 2026-11-22 with the 5-row expert `small-2p-adjacent-r5-expert`, which the net figures use on 5 rows. Three players, the long hop and open or pass-through foreign triangles stay unsupported on both sizes: the evaluation `linear-r3` with its weights `ROUND3` ([search and evaluation](search-and-evaluation.md)) and the expert models were fitted to the classic game, and every example the figures compare with is a classic game. Limit: the classical engines can play these variants; only the explanations are missing.

The switch is disabled, with the reason as text below it (linked by `aria-describedby`), in these cases (`liveBlockedReason` in `web/src/about/live/classic.ts`, checked in this order):

| Case | Key of the reason |
|---|---|
| no snapshot yet | `kit.live.reason.nosnapshot` |
| the snapshot is not the classic game (on 4 or 5 rows) | `kit.live.reason.variant` |
| the game in the snapshot was over | `kit.live.reason.over` |
| net figure, and this browser cannot run `net-wasm` | `kit.live.reason.nonet` |

A run that fails shows its cause in the figure's status line and offers "Try again" (codes `load`, `offline`, `model`, `internal` and `unsupported` in `LiveErrorCode`, texts `kit.live.error.*`). `unsupported` means that the engine file in the browser is older than the page, or that the position has only one legal move, so the net engine has no search to show. A net engine that cannot use its model gives `model`, never the numbers of a random move. `internal` covers a result that fails a check and every other unexpected error (`codeOf` in `web/src/about/live/useLiveRun.ts`).

### How each figure is computed

| Figure | Live computation | What stays precomputed |
|---|---|---|
| Fig. 2.2, node budget and depth (`web/src/about/live/budget.ts`) | for each of the five budgets of the strength slider (the preset [levels](#terms), 1,000 to 500,000 nodes): `newGame({ nodes: [L, L] })`, then `choose(history)`. The completed depth, score and move of each level appear when the level finishes. In a race position the engine plays from the race table without a search; the figure says so and shows no depth markers. | the series "Without enhancements": the browser engines do not offer that search, so it exists for the example only and is hidden in My-game mode. |
| Fig. 2.1b, root scores (`web/src/about/live/root-scores.ts`) | one `analyse(history, null, 4000)`, the same call and the same five bands as the [move guides](#move-guides). | nothing. The example data `root-scores-mid.json` are written by `web/src/about/live/root-scores.data.test.ts` with `ABOUT_DATA_WRITE=1` and verified by it otherwise. |
| Fig. 2.3, evaluation (`web/src/about/live/eval.ts`) | one `features(history)` call: the 13 features of `linear-r3`, its score and the per-cell distances (Java `WebCore.features`, C++ `shw_features`, see `cpp/README.md`). The page derives the marks on the board itself and checks them: per-side sums must match the engine's features, and `round(100 × Σ weight × feature)` must match its score. A failed check gives the error `internal`, never a wrong figure. | the weights: always `ROUND3` from `eval-mid.json`. The caption names `linear-r3`; the engine that plays a 4-row game uses `racelin1-r3`, which adds race-table arithmetic. A 5-row game is played with `linear-r3` itself. |
| Fig. 3.2, forward pass (`web/src/about/live/forward.ts`) | one `netForward(history)` call: the input planes, the activation norm of every layer of the network, the priors with and without the classical residual prior, and the values ([network](network.md)). It runs `referenceForward` (`web/src/engines/net/reference-forward.ts`), a TypeScript copy of the scalar reference (the plain CPU forward pass that serves as the test oracle, [network](network.md)), on the expert model of the board size widened from F16 to F32, in the net worker. | the three example positions stay selectable. |
| Fig. 3.3, MCTS (`web/src/about/live/mcts.ts`) | one `netForward` for the priors and the value of the root, then for k = 1 to 50 a search of its own with `sims: k`, batch 1 and no noise, and `choose(history)`. Such a search is deterministic, so step k shows the same root as the first k simulations of one search. That is 1 + 2 + … + 50 = 1,275 forward passes. The root table fills as k grows; every finished k can be stepped to. | the tree below the root: it needs the trace of single simulations, which the engine does not report, so it carries the note "Example position (precomputed)". An older cached engine file without the mean values Q gives a note in the caption that they are missing. |

### Time and memory

Neither the time of a live run nor the memory of the Info engines was measured, with one exception. `web/e2e/about-live.spec.ts`, part 4, logs the time from the press of "My game" on Fig. 3.3 to "Computed in your browser." for the example history: about 0.8 to 1.0 s in Chromium and Firefox on the development machine on 2026-11-21. This includes the engine start, the model load, one forward pass and the 50 searches. Phones have not been measured; the project owner tests them on real devices.

**Tests.** Unit tests with fake engines for each adapter (`web/src/about/live/*.test.ts`), tests against the real engines in Node.js (`*.real.test.ts`, which need the built engine files; `REQUIRE_ENGINE_ASSETS=1` turns a missing file into a failure), DOM tests of the figures (`live-v7.dom.test.tsx`, `eval.live.dom.test.tsx`, `live-net.dom.test.tsx` and `figfoot.dom.test.tsx` in `web/src/about/figures/`), the card in the whole app (`web/src/app/App.explain.test.tsx`), and the browser test `web/e2e/about-live.spec.ts` in Chromium and Firefox. Part 5 of that test plays a 5-row game: it checks the numbers of Fig. 2.3 and the move count of Fig. 2.1b against the C++ engine run in Node.js, and that Fig. 3.3 and Fig. 3.2 run in My-game mode with the 5-row expert, which the page loads instead of the 4-row expert. The check which snapshots a figure accepts (`isClassicAnySize` and `liveBlockedReason`) is tested in `web/src/about/live/classic.test.ts`. The visual layout of the switch is in `web/design/about/about-notes.md`.

## Small screens and touch

The play screen has two presentations of one set of content. The breakpoint is 60 rem (960 px at the default font size). `useWide()` in `web/src/ui/useMedia.ts` reads it for React, and `web/src/ui/mobile.css` repeats it as `max-width: 59.99rem` for the layout.

**Wide screens (60 rem and up).** Board on the left, side column on the right. The side column holds the notice (the card for loading, result or error), the game buttons (Undo, New game, Swap sides, Engine vs. engine; Swap sides only when the game allows it), the seats card (three players only), the move guide levels, copy link, the install entry (only when the browser offers an install), the engine card, the skill card, the figures of the last engine move and the move list.

**Small screens.** The status bar stays on top, the board fills the space below it, and a bar at the bottom holds Undo, New game and Menu. Everything else sits in the menu, a sheet that opens from the Menu button: Swap sides, Engine vs. engine, move guides, copy link, the install entry, engine card with the engine sheet, skill card, figures, move list, the theme switch, and the footer note. The advantage strip stays outside the menu, directly above the bottom bar. `PlayScreen.tsx` builds that content once (`cards`) and places it in the side column or in the menu.

- **Portrait.** Header (one row from 320 px; the mode badge keeps only its icon below 26 rem), status bar, board, advantage strip, bottom bar. The strip has the height `--ml-size-adv` (2.5 rem) in every state, and the bar stays the lowest element, where the thumb reaches it. The page is exactly as high as the viewport (`100dvh`) and does not scroll; the footer is hidden on this screen because the menu holds its content.
- **Landscape phones** (height up to 32 rem). The header is one row. The board stands on the left. A column 12 to 17 rem wide holds the status bar, free space, the advantage strip and the three actions, stacked; the strip stands directly above the actions.
- **No layout shift.** The board is an SVG that fills a grid cell and scales with `preserveAspectRatio` meet. Loading, result and error cards lie over the lower part of the board (`.ml-play__notice`) and take no room. The result card has a close button here (accessible name "Close the result"). Closing hides only the card; the status bar still says "Game over". The slot of the advantage strip is always reserved.
- **Safe areas.** `viewport-fit=cover` in `index.html`; the app, the footer and the sheets add `env(safe-area-inset-*)` as padding.

**The menu** (`Menu.tsx`). A button with `aria-haspopup="dialog"`, `aria-expanded` and `aria-controls`; the sheet is a `role="dialog"` with `aria-modal`. It uses `useDialog` (`useDialog.ts`), the same hook as the start dialog: focus moves in, Tab and Shift+Tab stay inside, Escape closes (also when focus is outside the sheet, as happens in Safari after a tap), focus returns to the button. `useDialog` also makes every other child of `document.body` inert while the sheet is open. The sheet closes with Escape, the close button, a tap on the backdrop, or a swipe down on its top edge (a pull of 96 px, or 24 px at 0.5 px/ms or faster; `shouldDismissSwipe` in `touch-model.ts`). The engine sheet opens above the menu; Escape closes the engine sheet first. With `prefers-reduced-motion` the sheet has no animation. The reason for the focus return through a ref instead of `document.activeElement`: Safari does not focus a button that is tapped, so the active element at that moment is the page body.

**Touch input on the board** (`Board.tsx`, `touch-model.ts`).

- **Tap and tap.** A tap on a piece selects it, a tap on a target plays the move. The hit circle of each cell is at least 44 CSS px wide (`hitRadiusUnits`): on a board 320 px wide the drawn cell is about 16 px across (23 of the 468 units of the board width), the hit circle 44 px, so neighbouring circles overlap. The nearest cell centre decides, not the topmost circle.
- **Drag and drop** with Pointer Events. A press on a movable piece followed by a move of more than 6 px picks the piece up and selects it. The piece follows the pointer; the nearest legal target within 22 px of the pointer is highlighted. Release there plays the move. Release anywhere else cancels the drop and leaves the piece selected. `pointercancel` cancels without a move. The click that follows a drag is ignored. This works with finger, pen and mouse.
- **Gestures.** `touch-action: none` and `user-select: none` apply to the board only, and its `contextmenu` event is cancelled, so a long press opens no menu. The rest of the page uses `touch-action: manipulation` (no double-tap zoom; pinch zoom stays).
- **Vibration.** A short `navigator.vibrate` on select, move and illegal target, wrapped in `try/catch`. Safari on iOS has no `vibrate`; nothing depends on it.
- **No hover.** The mouse preview of a target is an addition; every action works without it.
- **Keyboard and screen reader** work on every screen size: one tab stop, arrow keys, Enter and Space, Escape.
- **Marks at small sizes.** Below 0.9 px per board unit (a board narrower than about 420 px) the select ring, the target rings and dots, and the guide badges grow by up to 1.5 times (`markBoost`, CSS variable `--ml-boost`). Colour is still never the only carrier: each band has its own glyph.

**Targets.** Buttons, links, the language and theme switches, the sliders and the switch labels are at least 44 px high and wide on small screens. `web/e2e/mobile.spec.ts` measures this.

**Tests.** `touch-model.test.ts` (mapping, snapping, swipe rule, sizes), `Menu.test.tsx` (open, close, focus, Escape, backdrop, swipe, inert), `Board.touch.test.tsx` (tap, drag, snap, cancel, jitter, vibrate, long press, keyboard), `App.mobile.test.tsx` (the play screen with the matchMedia of a phone). `web/e2e/mobile.spec.ts` runs four emulated devices in Chromium and WebKit (320 x 568, 390 x 844, 844 x 390, 820 x 1180) against the real engine: no horizontal scroll, all targets at least 44 px, no board shift while the engine loads, the menu, a move by tap and by drag, and screenshots (directory from `SHOT_DIR`, default `test-results/screens`). Firefox has no mobile emulation in Playwright, so the spec skips it.

**Limits.**

- Playwright's WebKit is not Safari, and an emulated device is not a real one: nobody has tried the screen on a real iPhone or Android phone. The safe-area insets are zero in emulation.
- Dragging is tested with the mouse in both browsers and with real touch events through the DevTools protocol in Chromium only.

## Installable app and offline cache

The static site is a progressive web app (PWA): a browser can install it like an app, and after one visit it starts and plays without network. Two parts make this work. A **web app manifest** (`web/public/manifest.webmanifest`) tells the browser the name, the icons and how the installed app opens. A **service worker** (`web/dist/sw.js`) is a script that the browser keeps for the site; it answers the site's requests from a cache. The online mode (Hilla) has neither: only `web/src/main.tsx`, the entry of the static site, creates the PWA controller.

### Terms of this section

- **Precache:** the files the service worker downloads when it installs, before the page needs them.
- **Runtime cache:** files the service worker stores the first time the page loads them.
- **Revision:** the first 16 hex digits of the SHA-256 of a file in `web/dist/`. A cache entry carries its revision in the response header `x-ml-revision`.
- **Waiting worker:** a new service worker that is installed but does not control the page yet. The browser keeps it waiting while a page of the site is open.

### What is cached

The Vite plugin `web/tooling/pwa-plugin.ts` runs after `vite build`. It hashes every file in `web/dist/`, sorts the files as in the table, and bundles `web/src/pwa/sw.ts` into `web/dist/sw.js` with this list inlined. The build prints the totals; the numbers below are from the build of 2026-11-20.

| Cache | Files | Size |
|---|---|---|
| Precache | `index.html`, everything in `assets/` (code, styles, workers), the manifest, icons and favicons, `engines/engines.json`, the files of the default engine `java-wasmgc` (ADR 0003), `tables/rows2.manifest.json` and `tables/rows2.bin.gz` | 44 files, about 4.7 MB (build of 2026-11-21) |
| Runtime cache | the other engines (`cpp-wasm`, `java-js`, the net engines with all flavours), `models/` | up to 15 files, about 2.3 MB |
| Not cached | `sw.js`, source maps, dot files, any URL with a query string, other origins, POST requests, every path with `/connect/` (the server engines) | |

The sizes are the file sizes in `web/dist/`. A server that sends `rows2.bin.gz` with `Content-Encoding: gzip` hands the service worker the inflated table, and the cache then holds 13 MB for it: `vite preview` does this, and the browser test measured a precache of 14,495,962 bytes.

A navigation to the base path or to `index.html` gets the cached `index.html`, whatever the query string; the game itself is in the fragment ([game URL](#game-url)). Other navigations go to the network. The strategy is **cache first**: a cached file is answered without asking the network. A runtime entry whose revision differs from the current manifest counts as missing.

**Cache names.** `ml:<base path>:precache-<version>` and `ml:<base path>:runtime-<version>`, for example `ml:/marble-lantern/:precache-b3d3efa44898`. The version is a hash over all entries. The base path is part of the name because GitHub Pages serves every project of one account from the same origin, and the cache storage belongs to the origin. The cleanup deletes only names that start with this site's prefix.

**Checks.** The service worker stores a downloaded file only if its SHA-256 matches the revision. Reason: after a deployment, the content delivery network (CDN) of GitHub Pages can serve the old file for a short time next to the new `sw.js`. If a precache file still does not match after a second download with `cache: 'reload'`, the install fails; the old service worker stays in charge, and the browser tries again at the next update check. Exception: a `.gz` file that arrives with `Content-Encoding` is inflated by the browser and cannot match; it is stored without the check, because the app verifies the table and the models itself.

**When the service worker registers.** Only in the production build (`import.meta.env.PROD`), never under `vite dev`, and only after the first engine has loaded or failed (`App.tsx` calls `pwa.start()`). The install can then read the engine and the table from the HTTP cache instead of downloading them a second time while the page loads them.

### Versions and updates

Every build whose files differ writes a different `sw.js`, because the manifest is inlined. The browser compares `sw.js` byte by byte at each page load; `web/src/pwa/pwa.ts` also asks every hour and when the page becomes visible again.

1. The new service worker installs. It copies every file whose revision is unchanged from the old caches and downloads only the changed ones.
2. It waits. The page shows the notice "A new version is available." with the buttons "Reload" and "Not now" (`UpdateNotice` in `web/src/ui/PwaUi.tsx`).
3. "Reload" sends `SKIP_WAITING` to the waiting worker. It activates, deletes the old caches of this site and takes control. The `controllerchange` event then reloads this page. The page reloads only after this click: another tab that applies the update does not reload a page with a running game. A game survives the reload anyway, because its moves are in the address; the page then asks how to continue ([start dialog](#start-dialog)).
4. "Not now" hides the notice for this page view. The new version starts when all tabs of the site are closed.

The first install shows no notice: there is no old version, so the service worker activates at once and takes control (`clients.claim()`), and the site works offline from the first visit on.

A tab that stays open on the old version after another tab applied the update still runs the old code. It loads its lazy chunks from the network; offline, a chunk that the new precache no longer holds fails to load.

### Install

- **Chrome, Edge, Android:** the page catches `beforeinstallprompt` and suppresses the browser's own install bar. The side column, or the menu on a small screen, then shows "Install app"; a click opens the browser's install dialog. After `appinstalled`, and in the installed app (`display-mode: standalone`), the entry is hidden.
- **Safari on iOS and iPadOS:** Safari has no `beforeinstallprompt`. In Safari, but not in the installed app and not in other iOS browsers (CriOS, FxiOS, EdgiOS), the same place shows "To install the app, tap Share, then 'Add to Home Screen'." iPadOS reports itself as a Mac, so the check also accepts `MacIntel` with touch points.

`index.html` links the manifest, the favicons and `icons/apple-touch-icon.png`, and sets `apple-mobile-web-app-capable`, `mobile-web-app-capable`, `apple-mobile-web-app-title` and the status bar style `default`. Reason for `default` instead of `black-translucent`: with `black-translucent` iOS draws white status-bar text over the page, which cannot be read on the light theme. The viewport already has `viewport-fit=cover` with safe-area padding ([small screens and touch](#small-screens-and-touch)). Two `theme-color` metas give the page colour of the light and the dark theme; when the theme switch forces a theme, `applyTheme` in `web/src/ui/Chrome.tsx` sets both to that theme's colour. The manifest can hold only one `theme_color` and `background_color`; both are the light page colour `#f5f0e6`.

**Icons.** `scripts/web/icons.zsh` renders them from `web/public/logo.svg` with `rsvg-convert` (librsvg, part of `devenv.nix`) into `web/public/icons/`, and checks each size. The PNG files are committed; run the script again after a change to the logo (`devenv shell -- scripts/web/icons.zsh`). `icon-192.png` and `icon-512.png` have a transparent background. `icon-maskable-512.png` and `apple-touch-icon.png` (180 px) put the logo at 80 % on the dark page colour `#14110e`: a launcher crops a maskable icon to its own shape and needs a full background, and iOS fills transparent pixels with black.

**No dependency.** The service worker is hand-written and the plugin uses only Vite and Node.js. `vite-plugin-pwa` would bring Workbox and its dependency tree into the supply chain ([supply-chain.md](supply-chain.md)), for a cache list and a cache-first strategy that fit in two short files.

### Tests

| File | Checks |
|---|---|
| `web/src/pwa/sw-core.test.ts` | routing, install with carry-over and revision check, retry with `cache: 'reload'`, cleanup of old caches (not those of other sites), cache-first answers, offline misses, a `.gz` with `Content-Encoding` |
| `web/tooling/pwa-plugin.test.ts` | which file goes into which cache, stable version, refusal of a build without `index.html` or default engine; the web app manifest and the sizes of the icons |
| `web/src/pwa/pwa.test.ts` | registration, update notice, reload only after the click, install offer, the iOS check |
| `web/src/ui/PwaUi.test.tsx` | the notice and the install entry, in English and German |
| `web/src/app/App.pwa.test.tsx` | the app registers after the first engine load; the notice appears over a running game and leaves it alone until "Reload" |
| `web/e2e/pwa.spec.ts` | Chromium against `vite preview`: the manifest under the base path, the caches after one visit, then offline a fresh page load, a move of the default engine, and a move of `cpp-wasm` from the runtime cache |

`scripts/web/build.zsh` checks that `dist/index.html` links the manifest and the apple-touch-icon under the base path and that `dist/sw.js` precaches the shell, the manifest, the default engine and the table.

All other browser tests run with `serviceWorkers: 'block'` (`web/playwright.config.ts`): a service worker would answer later page loads from its cache and hide what a spec routes or counts. `pwa.spec.ts` sets `serviceWorkers: 'allow'`. It skips Firefox and WebKit, because Playwright drives service workers and offline mode reliably only in Chromium. Under `E2E_BASE_URL` (the live smoke test of the deployed site) it runs too and needs a deployment that has the service worker.

### Manual test on a device

Nobody has tried the installed app on a real phone yet. Test against the deployed site, <https://geggo98.github.io/marble-lantern/>.

**Safari on iOS or iPadOS:**

1. Open the site in Safari, start a game, and wait until the engine has made a move. The menu shows the hint "tap Share, then 'Add to Home Screen'".
2. Tap Share, then "Add to Home Screen". The suggested name is "Marble Lantern" and the icon shows the logo on a dark background.
3. Open the app from the home screen. It opens without the Safari address bar; the menu shows no install hint; the header is not under the status bar or the notch.
4. Switch on flight mode, close the app completely (swipe it away), and open it again. The start dialog appears, and the engine plays.
5. After the next deployment, open the app online. The notice "A new version is available." appears; "Reload" starts the new version.

**Chrome on Android:**

1. Open the site, start a game, wait for an engine move.
2. Open the menu: "Install app" is there. Tap it and confirm the install dialog.
3. Open the app from the launcher: no address bar, the logo as icon in the launcher's shape.
4. Flight mode, close the app, open it again: the game starts and the engine plays.
5. Optional: choose the C++ engine once online; offline it loads again from the cache.

**On a desktop:** Chrome DevTools, panel "Application": "Manifest" shows errors of the manifest, "Service workers" shows the active and the waiting worker, "Cache storage" shows the two caches of the site. "Offline" in the panel "Network" simulates the flight mode.

## Loading and checking the race table

`web/src/engines/tables.ts` loads `tables/rows2.manifest.json` and `tables/rows2.bin.gz`. Both are written by `devenv tasks run web:tables`, which calls `scripts/offline/pack-tables.py` (format in [offline mode, the table package](offline-mode.md#the-table-package)).

1. Fetch the manifest and the table.
2. If the table starts with the gzip bytes `1f 8b`, inflate it with the browser's `DecompressionStream('gzip')`. Otherwise use the bytes as they are. A server can send a `.gz` file with `Content-Encoding: gzip`, and then `fetch` has already inflated it.
3. Compare the length with `rawBytes` of the manifest.
4. If `crypto.subtle` exists (only on HTTPS or `localhost`), compare the SHA-256 with the manifest and tell the engine to skip its own check. Otherwise the engine computes the SHA-256 itself. The Java engine has its own SHA-256 code, `teavm-web/src/main/java/sternhalma/web/Sha256.java`, because TeaVM's class library has no `MessageDigest`.

`LoadReport.tableVerifiedBy` records which check ran: `subtle-sha256`, `engine` or `length-only`.

## Build, run and test

All commands run from the repository root, inside the devenv environment. `tablebase/tables/rows2.bin` must be the real file, not a Git LFS pointer: `git lfs pull --include=tablebase/tables/rows2.bin`.

| Task | Script | Does |
|---|---|---|
| `wasm:build` | `scripts/web/build-wasm.zsh` | builds the C++ engine with Emscripten (`cpp/`, CMake preset `wasm`) into `web/public/engines/cpp/` |
| `wasm:test` | `scripts/web/test-wasm.zsh` | Node.js tests of the C++ module, including the benchmark game and corrupt tables |
| `teavm:build` | `scripts/web/build-teavm.zsh` | builds the Java engine with TeaVM into `web/public/engines/java/` |
| `web:tables` | `scripts/web/tables.zsh` | packs `rows2.bin` into `web/public/tables/` |
| `web:engines` | `scripts/web/engines-manifest.zsh` | writes `web/public/engines/engines.json` |
| `web:install` | `scripts/web/install.zsh` | `npm ci` in `web/` |
| `web:test` | `scripts/web/test.zsh` | TypeScript type check and Vitest |
| `web:build` | `scripts/web/build.zsh` | first, for a build with a signal URL, the check of ADR 0006, D12 (below); then type check, Vite build into `web/dist/` (with `sw.js`), then checks: `index.html` refers to assets and the manifest under the base path, no JavaScript file in `assets/` contains `connect/`, the models verify, the entry chunk has no WebGPU code, `sw.js` precaches the shell, the default engine and the table |
| `web:bench` | `scripts/web/bench.zsh` | Node.js benchmark, see [web benchmark](web-benchmark.md) |
| `web:e2e` | `scripts/web/e2e.zsh` | Playwright tests against `vite preview` |
| `web:ci` | `scripts/web/ci.zsh` | all of the above in order, as the Pages workflow runs them |
| `app:run` | `scripts/web/app-run.zsh` | builds and starts the server engines build |
| `app:run-tornado` | `scripts/web/app-run-tornado.zsh` | the same with the TornadoVM JVM flags |

A task also runs the tasks it depends on: `web:build` first runs `wasm:build`, `teavm:build`, `web:engines`, `web:tables` and `web:install`.

### Offline build

```sh
devenv tasks run web:build
cd web && BASE_PATH=/marble-lantern/ devenv shell -- npx vite preview
```

Open <http://localhost:4173/marble-lantern/>. The build uses the base path `/marble-lantern/` unless `BASE_PATH` says otherwise, and `vite preview` must get the same value.

**The network build**, the build with the peer-to-peer online mode (a signal-URL build: `VITE_ML_SIGNAL_URL` is not empty), must be served from an origin of its own ([ADR 0006](adr/0006-online-crypto-suite-and-threat-model.md), D12). Since commit `ba8cde9` of 2026-12-16, `scripts/web/build.zsh` runs `web/tooling/online-build-check.ts` before the type check and stops with exit 1, before Vite writes `web/dist/`, in two cases:

- `BASE_PATH` is not exactly `/`. The default base path `/marble-lantern/` is the path of the Pages project on a shared origin, so a signal-URL build through `web:ci` or `pages.yml` fails until `BASE_PATH=/` is set.
- The signal URL does not start with `wss:`. A build against a local service on `ws://localhost` runs Vite directly, as the global setup of the online browser tests does.

A build without a signal URL is not checked. The check sees the build's inputs, not the host that serves the result: `BASE_PATH=/` on the root of a shared `github.io` origin passes. Tests: `web/tooling/online-build-guard.test.ts`. Since commit `e644274` of 2026-12-18 the consent gate also checks the host when the page runs (the owner's answer of 2026-12-18 to open question 23 of the [UI spec](plans/2026-12-15-online-ui.spec.md); criterion 90). On `github.io` or a host that ends in `.github.io`, "Go online" fails with the reason `shared-origin` before anything loads. The strip then says "Online play is not available here" and shows no button.

### Link to the network version

Terms of this section, as in [the two modes](#the-two-modes): the **offline build** is the static site on GitHub Pages; the **network version** (network build) is the build with a signal URL, which holds the opt-in **online mode** and is served from an origin of its own, `<app origin>`. The server engines build plays no part here.

The offline build links to the network version: the owner's wish of 2026-12-19 that the Pages site point to it instead of only turning the online mode off. The build variable `ML_ONLINE_APP_URL` holds the address of the network version. Without it, or with an empty value, the build holds nothing of the link. On 2026-12-19 such a build was byte-identical to a build of the commit before the link existed (one comparison with `diff -r`). The Pages workflow does not set the variable on 2026-12-19; the [deploy runbook](online-deploy-runbook.md#link-the-offline-build-to-the-network-version) sets it after the network version is live.

```sh
ML_ONLINE_APP_URL=https://<host>/ ./scripts/web/build.zsh
```

**The address.** `web/tooling/online-app-url.ts` checks the value; the rules and their reasons are in its header. It accepts `https` only, the origin root or a path below it, a lower-case host, and at most 200 characters. It refuses a user name or password, a query, a fragment, dot segments, empty segments, percent-encoding, spaces, a backslash, and characters outside ASCII (American Standard Code for Information Interchange). A bare origin gets its trailing slash. `scripts/web/build.zsh` stops a wrong value before any work (`web/tooling/online-app-url-check.ts`), and `web/vite.config.ts` throws on it. Vite puts the checked value into the constant `__ML_ONLINE_APP_URL__`. A signal-URL build always gets an empty value, so a build with the online mode links to nothing.

The link opens the online lobby of the network version, not its start: `OnlineAppLink` adds the fragment `#/online` to the address (owner's decision of 2026-12-27, commit `8bed9de`). The lobby stays offline until "Go online". On a visit without consent it shows the consent screen at once; in a Safari tab on an iPhone or iPad, the storage warning comes first. The build holds the address without the fragment, so the rules above and the build checks below stay as they were.

**Where the link appears.** `web/src/online-link/OnlineAppLink.tsx` renders it in three places:

- in the footer, as one line: the notice, then the link;
- in the dialog "New game", below the language row, as a row with the notice under it (since 2026-12-27, [links of the dialog "New game"](#links-of-the-dialog-new-game));
- on the play screen, in the row that a signal-URL build uses for "Online privacy": in the side column on a wide screen, and in the menu on a small screen, where the footer is hidden. There the link is a button with the notice as a hint below it.

On a wide play screen the link therefore appears twice, as "Online privacy" does in a signal-URL build. The texts are the keys `online.link.notice` and `online.link.anchor` in German and English, in `web/src/online-link/texts.ts`, not in `web/src/i18n/en.json` and `de.json`. Those two catalogs are in every build whole, so the keys there would change a build without an address. The directory lies outside `web/src/online/` and `web/src/online-shell/`, so that the scans of an offline build, which refuse every source of those two directories, still hold.

**No request, no referrer.** The link is a plain anchor with `rel="noopener noreferrer"` and `referrerPolicy="no-referrer"`. The page sends nothing to the host of the network version before the click: no fetch, no prefetch, no preconnect, no precache. The click opens the address in the same tab, without the `Referer` header. The Content Security Policy of the offline build stays the same, because a navigation needs no `connect-src`.

**Build checks.** `web/tooling/online-app-url-dist.ts`, run from `build.zsh`:

- Check 6d, offline build. Without an address, no file holds a marker of the link module. With an address, the markers must be present (the control). The address may stand only as the value `url:` in a JavaScript chunk, and no other file may name its host: not `index.html`, `sw.js`, the manifest, CSS or the policy. No text may hold the placeholder `[[TEXT NEEDED`. A passing build prints `web:build: link to the online version ok`.
- Check 7b, signal-URL build: the link module is not in the build.

**Tests.** `web/tooling/online-app-url.test.ts` (the rules), `web/tooling/online-app-url-dist.test.ts` (the scan, with real builds), `web/src/online-link/OnlineAppLink.test.tsx`, `web/src/app/App.online-link.test.tsx` and `web/src/app/App.start-links.test.tsx` (component and placement). The browser test `web/e2e/app-link.spec.ts` runs under its own config `web/playwright.link.config.ts`, which builds the site into `web/dist-link/` (git-ignored) with an invented address. It checks that no request goes to the address before the click, also from the dialog "New game". It checks further that the click opens the lobby, is the only navigation and carries no `Referer`, that the policy has no violation, and that axe finds no serious issue in light and dark. The default `web/playwright.config.ts` ignores the spec; `scripts/web/e2e.zsh` runs the link config only when it is called without arguments.

### Server engines build

```sh
devenv tasks run app:run
```

Open <http://localhost:8080/>. The script builds `app/build/libs/app.jar` with the production front end and starts it on `127.0.0.1`. Environment variables: `APP_PORT` (default 8080), `APP_ADDRESS` (default `127.0.0.1`; the endpoint needs no login, so bind to other addresses only on purpose), `APP_WEIGHTS` (a safetensors file; enables `server:net`), `APP_JAVA_OPTS`.

`devenv tasks run app:run-tornado` adds the JVM flags of the TornadoVM SDK, so that `server:net` evaluates the network on the GPU. It needs the SDK (`devenv tasks run setup:tornado`, see [architecture](architecture.md#getting-started)). If TornadoVM does not start, use `app:run`; `server:net` then uses the CPU path with `jdk.incubator.vector`.

The endpoint needs a CSRF token: the first page load sets the cookie `csrfToken`, and each call must send its value in the header `X-CSRF-Token`. The browser page does this by itself. With `curl`:

```sh
curl -s -c jar.txt http://localhost:8080/ >/dev/null
T=$(perl -ne 'print $1 if /csrfToken\s+(\S+)/' jar.txt)
curl -s -b jar.txt -X POST -H 'Content-Type: application/json' -H "X-CSRF-Token: $T" -d '{}' \
  http://localhost:8080/connect/GameEndpoint/engines
```

### Tests

| Command | Checks |
|---|---|
| `devenv tasks run web:test` | type check; Vitest: table loading (gzip, already inflated, wrong SHA-256, wrong length), protocol client (reply matching, error mapping, restart on abort), a full game against a fake engine, UI components |
| `devenv tasks run wasm:test` | the C++ module plays the benchmark game with the expected fingerprint and reports the right error code for corrupt tables |
| `./gradlew --no-build-cache :teavm-web:test` | the Java facade on the JVM, and `Sha256` against `MessageDigest` |
| `./gradlew --no-build-cache :app:test` | the server engine list and move choice |
| `devenv tasks run web:e2e` | Playwright against the built site: page load, each browser engine plays a move, board geometry against the C++ module, screenshots at 360 and 1280 pixels in German and English, on the board with 5 rows |

Tests of the start dialog and the three-seat screen, with paths relative to `web/`:

| File | Checks |
|---|---|
| `src/ui/StartDialog.test.tsx` | the dialog: radio groups, buttons per mode, focus and Tab loop; the rules panel (summary, reset, fixed rows, unavailable and warned options) |
| `src/app/App.start-links.test.tsx` | the links of the dialog "New game" per build, the running game that a link keeps, Back, an engine's move while another screen shows, the engine demo, the focus on the heading |
| `src/app/game-nav.lag.test.ts` | which history entry counts as one that missed a move |
| `src/ui/useHeadingFocus.test.tsx` | the move of the focus to the heading of the target screen, also when that screen loads later |
| `src/ui/useDialog.tab.test.tsx` | Tab and Shift+Tab in a dialog: to and from a link, and from a summary |
| `src/app/start-choice.test.ts` | storing and reading the last choice, invalid values, choice to `GameSetup` |
| `src/ui/seat-view.test.ts` | marble and name of each seat |
| `src/ui/seat-tokens.test.ts` | contrast of the pearl tokens |
| `src/ui/Board.seats.test.tsx` | the board with three seats: marbles, goal sockets, Tab stop |
| `src/app/App.seats.test.tsx` | the three-seat play screen: turns, names, undo, thinking, result card at the move limit, close button on a small screen only |
| `src/app/e2e-fixtures.test.ts` recomputes the fixed games of `e2e/fixtures.ts` (its generator loops live in this test) and fails when they differ |
| `e2e/start-dialog.spec.ts` | Playwright: the start dialog, hot-seat, two engines, the long hop, a three-engine demo, phone sizes |
| `e2e/start-links.spec.ts` | Playwright, offline build: the links of the dialog "New game", the kept game, an engine's move while "About" shows, 320 px and 200 % text |
| `e2e/online-ui-start.spec.ts` | Playwright, network build (`playwright.online.config.ts`): the dialog loads and sends nothing of the online mode, the row opens the offline lobby, the kept game, 320 px and 200 % text |
| `e2e/rules-panel.spec.ts` | Playwright: the rules panel at 360, 390 and 1280 px (collapsed, open, sticky footer, 44 px, the link), reset, Tab from the summary after a mouse click |
| `e2e/review-fixes.spec.ts` | Playwright: the review fixes of 2026-11-20 at 360x640, 390x844, 844x390 and 1280x800 in German and English: dialog opening position, option labels, compact fixed rules, short-landscape footer, full summary, stored-size marker, advantage strip (long text, track width, fill colour in light and dark), the fade time across the menu sheet, dimming of the board |
| `e2e/rows5.spec.ts` | Playwright: a first visit gets 5 rows, a 4-row choice survives a reload, three players on 5 rows, a 5-row link, an old 4-row link stays a 4-row game and names its size |

The fixed games of the browser tests live in `e2e/fixtures.ts` as game-URL payloads. Reason: Playwright runs in Node.js, which cannot import the `web/src` modules that load `cells.generated.json`, so the games are computed in advance. `e2e-fixtures.test.ts` runs in Vitest, computes them again and fails when they differ.

`web:e2e` uses Chromium, Firefox and WebKit from nixpkgs. Chromium and Firefox decide the exit code; WebKit runs for information only, because Playwright's WebKit is not Safari.

**Browser tests of the peer-to-peer online mode.** The specs `web/e2e/online-*.spec.ts` that need the harness server and the local signalling service run only under `web/playwright.online.config.ts`. Since commit `0428d1c` of 2026-12-16, the default `web/playwright.config.ts` ignores them (`testIgnore`), except `online-contacts.spec.ts`, which builds its own harness; `web/tooling/e2e-config.test.ts` checks that the default config ignores exactly the specs that the online config matches. A test that needs a style of its own adds it through the CSSOM (`addCspSafeStyle` in `web/e2e/helpers.ts`), because the app's policy `style-src 'self'` blocks a `<style>` element and `page.addStyleTag`. Two habits of Playwright's Firefox, measured on 2026-12-16, shape the online specs:

- Tab does not wrap at the end of the page: after the last control, further presses of Tab keep the focus there, while Chromium goes round through the document. A keyboard test therefore starts at the first header control (`fromTop` in `online-ui-saved.spec.ts` and `online-ui-contacts.spec.ts`) and reaches its target by Tab alone from there.
- Playwright reports a page's sockets and requests late: a `websocket` event of the page before a reload arrived 2 ms after the test had cleared its log. A test therefore clears its request log only after `reported()` in `online-ui-saved.spec.ts` has seen every socket and chunk that the page made, and it reads the new document's own sockets and resource timing (`madeByThisDocument`).

Limits: `online-contacts.spec.ts` fails in the default config (6 tests on 2026-12-16): its header names a build at the base path `/marble-lantern/` with a signal URL, which the build check of 2026-12-16 refuses, and the app's policy refuses its `page.addScriptTag`. No config runs it green until it is rewired. All browsers of one run of the online suite share the address 127.0.0.1, so they share one IP pseudonym and its 20 live invites of 48 hours ([signal spec](plans/2026-12-06-signal-worker.spec.md#invite-mailbox), "Capacity"); a run that creates more than 20 invites against one start of the local service fails from the 21st on with `mailbox_full`.

## Continuous integration

Two GitHub Actions workflows run everything through devenv:

- `.github/workflows/pages.yml`: on every push to `main`, runs `devenv tasks run web:ci` and, if it passes, publishes `web/dist/` to GitHub Pages.
- `.github/workflows/ci.yml`: on pull requests, runs the Gradle build, `web:ci`, and a security job (action pins, workflow analysis, secret scan with gitleaks).

`web:ci` runs the Java engine tests, both engine builds, the web tests, the build with its bundle checks, a benchmark smoke run (6 plies, 2,000 nodes per move, fingerprints must match) and the browser tests. The workflows fetch only `rows2.bin` from Git LFS and keep it in the Actions cache (`scripts/ci/fetch-rows2.zsh`); no job downloads `rows1.bin.zst`.

CI runs neither the native C++ tests (the Linux devenv shell has no host C++ compiler; the C++ engine code is still tested through `wasm:test`) nor the Hilla production build (it downloads its own Node.js and npm packages, which Gradle's dependency verification does not cover).

The 14-day cooldown for npm, uv and Dependabot and the `.npmrc` files are described in [supply-chain.md](supply-chain.md). Gradle's dependency verification, the Maven Central mirror that both workflows try first (with Maven Central as fallback), the download retries for HTTP 429 and the Gradle dependency cache are described in [supply-chain.md, "Gradle: verification metadata, mirror, retries and cache"](supply-chain.md#gradle-verification-metadata-mirror-retries-and-cache).

## Fading move trail

The play screen draws a trail for the last move on the board: a line along the jump path, a dashed ring on the start cell and a ring on the target cell (`.ml-trail` in `web/src/ui/Board.tsx`). The trail belongs to the last move of any seat, so it shows the engine's move and also the move of a human (and of a second human in hot-seat). Both follow the rule below. Before 2026-11-20 the trail stayed until the next move.

Origin: a request of the project owner. Rationale: a trail that never goes away covers the board and gets in the way of reading the position.

- **Setting.** A card "Last move on the board" in the settings cards (below the move guides; in the menu on a small screen). It has a two-way choice drawn as one segmented control, "Fade out" and "Always show", and below it the slider "Fade out after", 1 to 10 whole seconds, with its value ("3 s") on the right. In the mode "Always show" the slider is replaced by a note ("The mark of the last move stays until the next move.") of the same height, so the card does not change size. Both choices are native radio buttons (one tab stop, arrow keys), each 44 px high. The default is "Fade out" after 3 s. Origin: the owner's request of 2026-11-20, who did not find the old option "always" at the left end of the slider (0 s) and asked for a visible choice. Rationale: the two modes exclude each other, so both are visible with their names; a checkbox beside the slider would leave a slider on screen that has no effect. Choosing "Fade out" again restores the last time of "Fade out", or 3 s. That time lives in its own key `ml.trail-last-seconds` (`loadLastTrailSeconds` in `web/src/ui/trail-fade.ts`), not in the card: the card unmounts when the menu sheet of a small screen closes, and "Always show" stores 0 under `ml.trail-seconds`, so neither could hold it. The key survives a reload; a missing, blocked or invalid value gives 3 s.
- **Storage.** The value is stored per viewer in `localStorage` under `ml.trail-seconds`, as a whole number in the range 0 to 10 (for example `3`). **`0` means "Always show"**; the slider writes 1 to 10, so a value of 0 never comes from it. A missing, blocked or unknown value gives the default; a value outside the range or not a whole number counts as unknown. Every access is guarded with `try`/`catch`, so blocked storage means the choice lasts for this page only (`web/src/ui/trail-fade.ts`, pattern of `web/src/guides/preference.ts`).
- **Fade.** The trail stays fully visible for the set time. Then its opacity goes from 1 to 0 in 0.6 s (a CSS transition, class `ml-trail--fading`), and then the element is removed. The total time on screen is the set time plus 0.6 s.
- **Restart and clearing.** Every new move (the ply count grows by exactly one) starts the timer again and cancels the old one, also while the trail fades. Undo, a new game, Back and Forward (any other change of the ply count) remove the trail at once; after Undo the trail of the earlier move does not come back. The timers are cancelled when the board unmounts. A change of the slider restarts the timer of a visible trail and does not bring back a trail that is gone, except that 0 shows it again. A page that opens with a game in the address starts the timer once.
- **Reduced motion.** With `prefers-reduced-motion: reduce` the trail does not fade: it disappears when the set time is over, and the CSS transition is off. The setting is still obeyed (0 keeps it visible).
- **Tests.** `web/src/ui/trail-fade.test.tsx` (storage and the timer logic with fake timers) and `web/e2e/trail-fade.spec.ts` (Chromium and Firefox: the trail is there after the engine's reply and gone after the stored 2 s; "Always show" is a named choice, replaces the slider with the note, is remembered across a reload and keeps the trail after the set time; back to "Fade out" the slider shows the last time, 1 s in that spec; `review-fixes.spec.ts` covers the menu sheet of a phone and a reload). `web/src/ui/TrailSetting.test.tsx` checks the control (modes, slider range 1 to 10, restore of the last time). No other browser test looks for the trail.

## Known limits

- **Safari and Wasm GC.** MDN lists Safari 18.4 for the Wasm GC features TeaVM uses; caniuse lists no Safari version. Nobody has tested a real Safari. When the feature check fails, the session starts with `cpp-wasm` instead.
- **Benchmark in the browser.** The benchmark screen of the app (`#/bench`) runs the benchmark in the browser, but a web page cannot read the CPU time of a worker and reads memory only for `cpp-wasm`. The separate benchmark page `web/bench/index.html` is not part of the Vite build, and under the Vite development server it fails to load the C++ engine. The benchmark in Node.js (`devenv tasks run web:bench`) works. Details in [web benchmark](web-benchmark.md#what-the-benchmark-does-not-measure).
- **Node for the Hilla build.** The Vaadin Gradle plugin downloads its own Node.js (24.22.2) into `~/.vaadin` for the production front-end build. No plugin option to use the Node.js of devenv was found.
- **TornadoVM in the online mode** was run once, on 2026-11-18 on an Apple M3 Max: the server selected the Metal device and `server:net` answered a move with a small test weights file. Its playing strength in the online mode was not measured.
- **Installed app on real devices.** The install and the offline start were tested in Chromium only (`web/e2e/pwa.spec.ts`). Safari on iOS and Chrome on Android need the manual test in [installable app and offline cache](#installable-app-and-offline-cache).

## Adaptive strength and play style

In a fresh browser the engine sets its own strength and plays kindly. A new game starts in the strength mode **Adaptive** with the play style **Considerate**. After each finished game the engine gets a little stronger if the person won and a little weaker if the person lost. Over many games the person then wins about half of them. With three players (one person against two engines) the aim is one game in three. The considerate style leaves the person's hop chains alone where blocking them gains the engine little. Nothing changes during a game: the strength is fixed when the game starts.

A casual player sees three things. The engine card reads, for example, "Adaptive (currently Beginner+) · Considerate". After a game that counted, the result card adds "Next game: slightly stronger" (or "Next game: slightly weaker", "Next game: same strength"). From the 10th counted game it also shows a line such as "Recent games: 11 of 20 won". The engine sheet shows the slider at the current adaptive strength ([strength sheet and result card](#strength-sheet-and-result-card)). A person who wants a fixed strength chooses **Manual** in the engine sheet or drags the slider.

**Defaults.** A browser without the key `ml.strength.v1` plays Adaptive and Considerate, without guest mode (`DEFAULT_STRENGTH` in `web/src/strength/settings.ts`). The key is new, so every browser starts in this default after the update, also one that played a fixed level before. Manual mode is not the classic engine of earlier versions. It plays the level of the slider in the style chosen in the sheet, which is Considerate until the person picks another. It plays classic only when the person picks Classic, or above 20,000 nodes, where every style plays classic ([play styles](#play-styles), "Cap"). A game link plays the level or rung it names. A link without the field `y` plays the classic style, so every link written before the feature plays as before ([URL fields and stored data](#url-fields-and-stored-data)).

**Where the decisions come from.** Every rule of this section that names no other origin is one of the owner's decisions of 2026-12-19. The owner took them in a plan of the feature. That plan is not stored in the repository, so the subsections cite the decisions, not the plan.

Origin: the owner's decisions of 2026-12-19 ("Default für neue Nutzer: Adaptiv + Rücksichtsvoll. Alte Links bleiben klassisch.", in English: "Default for new users: Adaptive + Considerate. Old links stay classic."). The reason the owner gave: casual players found the game too hard and the engine destructive, because it kept blocking long hop chains, which people do only by chance.
Rationale: a person who never opens the engine sheet still gets an opponent that follows their results. An old link keeps its meaning, because the level it names still plays the same classic engine.
Limits: adaptive needs one human seat and a classical engine that can score moves in the browser. `planNewGame` in `web/src/strength/manager.ts` plans four kinds of game as manual: a hot-seat game, a demo, a game against a net engine, and a game against an engine that cannot score moves (a [server engine](#the-server-engines)). The last three play the classic style; a hot-seat game plays the style of the settings. For a net engine and for a server engine the engine sheet says so ([strength sheet and result card](#strength-sheet-and-result-card)). A person who played level 3 before the update finds Adaptive and Considerate after it. To play the classic engine at a fixed level again, the person chooses Manual and Classic in the engine sheet.

### The three layers

The feature is built in three layers, each in its own directory. Each layer uses only the layer below it.

| Layer | What it does | Where | What it knows |
|---|---|---|---|
| 1. The algorithm | The Java and C++ search and evaluation, unchanged. `Engine.choose` plays the classic style. One addition: `hopGains`, a static measurement of how far each seat could advance with its best single move | `cpp/src/engine/hop_gain.hpp`, `engine/src/main/java/sternhalma/engine/HopGain.java`, `Engine.hopGains` in `web/src/engines/engine.ts` and `web/src/engines/hop-gains.ts` | positions and moves |
| 2. Concessions | Pure functions that make the engine play kinder or weaker than it could: denied and gifted steps, the style rule, the ladder bonus, the error budget, and `ConcessionEngine`, which wraps an engine | `web/src/concessions/` | one `ConcessionProfile`: style, node budget, error budget, ladder bonus |
| 3. Learning | Which concessions a person needs, learned from results: game type, counting rules, rung tables, the staircase, the game record | `web/src/adaptive/` | ratings, games and results; it hands layer 2 only a `ConcessionProfile` |

The app wiring sits on top. `web/src/strength/` holds the settings, the texts and the `StrengthManager`, which plans each game and records its result. `web/src/app/game-engine.ts` is the one engine object of the game controller; the manager swaps its target between games. The components `EngineSheet`, `Panels` and `PlayScreen` show the result.

`hopGains` makes no game decision: the search and the evaluation never call it (header of `cpp/src/engine/hop_gain.hpp`). A profile with the classic style, no error budget and no ladder bonus calls the real `Engine.choose`, so the classic presets play bit-identical moves and the golden fingerprints stay as they were.

Reading order for a newcomer:

1. The search as it is, then the measurement `hopGains` (`cpp/src/engine/hop_gain.hpp`, `web/src/engines/hop-gains.ts`).
2. Layer 2 in the order of `web/src/concessions/README.md`: `profile.ts`, `hop-metrics.ts`, `considerate.ts`, `ladders.ts`, `error-budget.ts`, `chooser.ts`, `concession-engine.ts`.
3. Layer 3 in the order of `web/src/adaptive/README.md`: `game-type.ts`, `counting.ts`, `rungs.ts`, `controller.ts`, `profile-for-rating.ts`, `record.ts`.
4. The wiring: `web/src/strength/manager.ts`, then `web/src/app/game-engine.ts`.

Every file of layers 2 and 3 that holds a rule starts with a header: what it does, the rule with a worked example, origin and limits. Two kinds of file hold no rule and have a shorter header: the two `index.ts` files list the public surface of their layer, and `web/src/concessions/profile.ts` describes the contract between the layers.

Why three layers: the owner asked on 2026-12-19 to keep the real algorithm apart from the concessions to weak players and from the learning, for teaching. A reader of the search then meets no concession and no rating. The separation also decides how each layer is tested: layer 2 with constructed positions and no staircase (`web/src/concessions/concessions.test.ts`), layer 3 with a seeded synthetic player and no engine (`web/src/adaptive/controller.test.ts`).

### Play styles

The two kind styles do not change the search. Before each engine move, `ConcessionEngine` (`web/src/concessions/concession-engine.ts`) scores every legal move with `Engine.analyse` at the node budget of the game, asks `hopGains` how far each human seat could advance after each move, and lets `chooseMove` (`web/src/concessions/chooser.ts`) pick the move.

**Denied and gifted steps** (`web/src/concessions/hop-metrics.ts`). The hop gain of a seat is the largest distance gain of any single legal move of that seat, as if it were that seat's turn; a whole hop chain counts as one move. For a candidate move *i*, the denied steps are D = sum over human seats of max(0, gain before − gain after move *i*). The gifted steps are G = sum of max(0, gain after − gain before). Each seat is clamped on its own, so with two human seats a loss for one is not offset by a gain for the other. Example: the human could advance 5 steps; after a blocking move only 2, so D = 3.

**The style rule.** With *best* the highest score and loss = *best* − score:

| Style | Tolerance δ | Penalty per denied step | Chooses |
|---|---|---|---|
| Classic | 0 | 0 | the real `Engine.choose` |
| Considerate | 20 points | 30 points | among the moves with loss ≤ 20, the one with the highest −loss − 30·D + μ·G |
| Cooperative | 75 points | 30 points | the same with loss ≤ 75 |

Example (header of `web/src/concessions/considerate.ts`): scores 100, 95 and 60, the first move denies 3 steps and the others none. The considerate style allows the first two moves (losses 0 and 5) and plays the second: −5 beats −90. A tie goes to the move listed first.

- **Ladder bonus μ** (`ladders.ts`, schedule in `web/src/adaptive/profile-for-rating.ts`): points per gifted step, so that the engine sometimes builds a hop path for the person. It is 15 points at ratings up to that of level 1 (1,000 nodes: 604 on `2p-adj-r4`, 635 on `2p-adj-r5`). Above that it falls linearly to 0 at 100 Elo higher. It applies only in adaptive mode with a kind style.
- **Error budget L** (`error-budget.ts`): for the weakest rungs, which play 50 nodes. Per move the engine draws a budget b from an exponential distribution with mean L points (seeded generator). If b exceeds the style's tolerance, the engine plays the allowed move with the largest loss up to b; D and G only break ties. Inside the race band a loss of one race move counts as 60 points (`RACE_MOVE_POINTS`), so the budget also weakens the race end.
- **Guard.** A forced win (a positive mate score) is always played.
- **Cap.** Above 20,000 nodes (level 3) the engine plays classic whatever the person chose (`CLASSIC_ABOVE_NODES`), in adaptive and in manual mode.

**Measured on 2026-12-19** (`scripts/web/measure-concessions.md`, result file and units in `models/runs/concession-measurement/`; 2p-adj-r4, seed 7000, C++ engine in Node.js). Denial: each engine played 24 games per budget against a classic 1,000-node engine, the stand-in for the human. The script measured D for every engine move after 4 random opening plies. The baseline picks at random among the moves within 20 points of the best: an engine that ignores the opponent's chains.

| Nodes | Classic | Considerate | Cooperative | Baseline |
|---|---|---|---|---|
| 1,000 | 0.40 ± 0.07 | 0.26 ± 0.05 | 0.10 ± 0.03 | 0.37 ± 0.06 |
| 5,000 | 0.36 ± 0.06 | 0.28 ± 0.06 | 0.13 ± 0.04 | 0.30 ± 0.06 |
| 20,000 | 0.40 ± 0.08 | 0.34 ± 0.05 | 0.14 ± 0.05 | 0.35 ± 0.05 |

(Mean denied steps per engine move; ± is the 95 % interval over game means.) At 1,000 nodes the point value of the considerate style is below the baseline, but only just. Its interval reaches up to 0.31 and the baseline's down to 0.31, so the two touch. It denies as many as the baseline, within the intervals, at 5,000 and 20,000. The cooperative style denies fewer than the baseline at all three budgets. On this measure the classic engine is not distinguishable from the baseline either: its intervals overlap the baseline's at every budget.

Strength at the same node budget, on the scale of `web/src/adaptive/rungs.ts` (classic 1,000 / 5,000 / 20,000 nodes = 604 / 838 / 1000): considerate 650 / 1000 / 1135, cooperative 540 / 820 / 1000, with 95 % half-widths of 84 to 95 Elo. So the considerate engine plays stronger than the classic one at the same budget, and the cooperative one about as strong or weaker. The script's description gives the reason: the chooser searches every move with the full budget. This is why each style has its own rung table ([rung tables](#rung-tables)). The cost is time. On a loaded machine (load average 7.6 to 9.3 on 16 CPUs), a considerate move took 40 / 183 / 677 ms at 1,000 / 5,000 / 20,000 nodes. A classic move took 0.67 / 3.0 / 10.2 ms, about one sixtieth; a cooperative move took 37 / 180 / 677 ms.

Origin: the owner's decisions of 2026-12-19. They define D, G, the style rule and the error budget, and the ladder rule "only for very weak players, fade out fast". The measurement did not change the first values of the constants: δ = 20 and 75, the penalty 30, μ = 15 with a fade of 100 Elo, and `RACE_MOVE_POINTS` = 60.
Rationale: a node-limited search blocks a hop chain whenever that wins points; a 6-step hop of the opponent is worth about 180 points to it. One step of progress is worth about 30 points, so a penalty of 30 points per denied step cancels that value. δ = 20 is the noise of the search. Scores of one position differ by about 20 points between budgets (`web/src/engines/analysis.ts`), so a loss below 20 is no evidence that a move is worse. The cap at 20,000 nodes follows from the cost above.
Limits: D and G look one human move ahead and do not see combinations of two moves. They measure what the person could do, not what the person will find. The guard "no retreat unless the best move retreats" was decided on the same day but is not built: the chooser's inputs do not carry the distance sums (section Guards of `chooser.ts`). Without a hop report (an engine without `hopGains`), D = G = 0 and the styles differ only by δ and the error budget.

### The staircase

`web/src/adaptive/controller.ts` keeps one number per person and game type: the rating of the engine for the next game. After each counted game:

r_new = r + K · (S − target)

S is the person's score ([what counts as a game](#what-counts-as-a-game)); the target is 0.5 with two players and 1/3 with three (`targetWinRate` in `web/src/adaptive/game-type.ts`). K is 160, 120, 96, 80 and 64 for the 1st to the 5th counted game, then 48. Example, two players, rating 1000, first game: a win gives 1080, a loss 920, a draw 1000. With three players a win gives 1106.67 and a loss 946.67.

- **Rung.** The game plays the rung of the person's style table nearest to the rating; a tie goes to the weaker rung. Above the highest rung of a style table the classic table serves ([rung tables](#rung-tables)).
- **Clamps.** The rating stays between the weakest and the strongest rung of the game type's classic table. The state remembers which end the last update hit, and the sheet then says that the goal cannot be met.
- **Start.** When the [skill estimate](#skill-estimate) has enough moves, the first rating of a game type is the rating of its node budget, interpolated in log(nodes) between the classic rungs. Otherwise it is the rating of level 1, 1,000 nodes (604 on `2p-adj-r4`, 635 on `2p-adj-r5`).
- **Guest mode** freezes the state, the count of games included.
- **One result per game.** The state keeps the last 50 game ids; a repeated id changes nothing.

**Why the target holds when the table is wrong.** The expected step is K · (E[S] − target). It is zero only at a rung against which the person scores the target on average; above it the person loses more and the rating falls, below it the rating rises. The table only names the rating at which a rung is played. If the table rates a rung too high or too low, the staircase still settles on the same rung, under a different number. Between two rungs the rating alternates, and the mix of the two gives the target (inferred from the update rule). `web/src/adaptive/controller.test.ts` plays the real controller against a seeded synthetic player for 2,000 games. The mean score of games 200 to 2,000 lies within 0.5 ± 0.04 in three cases: a correct table, 10 % draws, and a table that compresses every rating difference to 0.7 of its true size. With three players it lies within 1/3 ± 0.04.

**Spread.** From 10 counted games the sheet shows the rating with ±. The ± is the standard deviation of the staircase around its fixed point, √(K / (8 · s)) (`staircaseSpread` in `web/src/strength/manager.ts`). s = ln 10 / 1600 ≈ 0.0014 per Elo is the slope of the logistic curve at 50 %. At K = 48 that is 64.6 Elo, shown rounded to 10 as ± 60.

Origin: the owner's decisions of 2026-12-19, with the K schedule above. It is the Elo update of chess federations, with a large K while little is known and a small K later.
Rationale: the fixed point of 50 % (or 1/3) follows from the update rule alone, so it does not depend on how accurate the rung table is. A wrong table costs games until the rating has moved, not the target.
Limits: a person who changes strength quickly is followed with a lag of about 1 / (K · s) = 15 games at K = 48 (inferred from the slope). At the ends of the table the target cannot be reached. The argument above needs the rungs in the order of their true strength. Where the table puts two rungs in the wrong order, the rating can stall between them (inferred); on 5 rows the table may do so ([limits and open items](#limits-and-open-items), "5-row styles and error budgets"). The rating does not move within a game: no rubber banding.

### What counts as a game

Only a game that was planned adaptive can move the rating (`StrengthManager` in `web/src/strength/manager.ts`). A manual game, a game opened from a link and a game against a net or server engine are recorded in the game history but never counted. A demo is not recorded, and neither is a game abandoned before ply 30. For a game planned adaptive, `classifyResult` in `web/src/adaptive/counting.ts` decides; the first matching row applies:

| Situation | Counts | Score of the person (two players) |
|---|---|---|
| Demo, hot seat, guest mode on when the game ends | no | – |
| Game loaded from a link that carried moves | no | – |
| Sides swapped after move 1 | no | – |
| Strength or engine changed during the game | no | – |
| Win or loss | yes | 1 or 0 |
| Draw, move limit, a side without a legal move | yes | 0.5 |
| Abandoned before ply 30 | no | – |
| Abandoned from ply 30, adjudication score +200 or more | yes, flagged as adjudicated | 0 |
| Abandoned from ply 30, adjudication score −200 or less | yes, flagged as adjudicated | 1 |
| Abandoned from ply 30, any other score or none | no | – |

Undo and move guides do not stop a game from counting; the record flags them. A game is abandoned when the person starts or opens another game, or the page goes away, before the end. The adjudication score is in search points, from the engine's point of view (about 30 per step, so 200 points are about 7 steps). Example: at ply 40 the adjudication score is +230, so the game counts as a loss; at ply 29 it would not count, and neither at +199.

**Where the adjudication score comes from** (`finish` and `watchRace` in `web/src/strength/manager.ts`). After an ordinary engine move it is the search score of that move. A race move has no search score, because the race table decides it. So after each engine race move of a two-player adaptive game, the manager analyses the new position in the background. The analysis runs at `GUIDE_NODES` (4,000 nodes). The person moves next, so the adjudication score is minus the best score of that analysis. It is an ordinary search score without the race table, so it is rougher than the race arithmetic. Play never waits for this analysis. A new game waits at most 1.5 s for it (`ADJUDICATION_WAIT_MS`) and then aborts it. When the page goes away (`pagehide`), the manager uses the value stored at that moment. A game whose analysis failed, was aborted or has not answered has no score and does not count.

Two cases have rules of their own. A swap of sides at ply 0 or 1 keeps the game counted, for the new seat. Only a swap after move 1 stops the game from counting (`noteSwap` in `web/src/strength/manager.ts`). Back and Forward act as undo and redo when they reach a history entry that the running game itself wrote to the address (`entryKeys` and `travel` in `web/src/app/App.tsx`). The game keeps counting, and each step back counts as an undo in the record. Any other entry ends the running game as abandoned and loads the entry as a game of its own. Such an entry belongs to another game or variant, or seats other players. It may also hold moves that do not continue this game, or be an entry that the running game did not write.

With three players, under first-winner rules, a win scores 1 and any other result 0. Under the full ranking, ranks 1, 2 and 3 score 2/3, 1/3 and 0. A draw, a move limit or a side without moves scores the target 1/3. At equal strength each rank has a probability of 1/3, so each mapping has the mean 1/3, the target. The mapping 1, 0.5, 0 would have the mean 0.5 and push every player up. An abandoned three-player game never counts: with two engines, an engine score does not say which of the three seats wins.

Origin: the owner's decision of 2026-12-19 ("Zählregeln wie von Fable empfohlen"). It adopts the counting rules that an analysis by the language model Fable recommended.
Rationale: a draw carries no information, so it scores the neutral value. Adjudication stops a person from dodging every lost game by leaving it. Undo and guides help the person, but without them almost no game would count, so they count with a flag. A game that tells nothing about the person's strength (a demo, a changed engine, a game that came with moves) does not count.
Limits: the ply 30 and the threshold of 200 points are first values and were not measured. The guest switch is read when the game ends, not when it starts.

### Rung tables

A rung is one engine setting: a node budget, or 50 nodes plus an error budget L. Its id is `n<nodes>` or `e<L>`, for example `n5000` or `e35`; the id is the same in every style table. Each rung has a rating on the Elo scale of its game type and in its style (`web/src/adaptive/rungs.ts`, `RUNG_TABLE_VERSION` 3). The scale is the one of [Elo study](elo.md): the classic engine at 20,000 nodes is 1000.

| Scale | Classic rungs from 1,000 nodes | Classic rungs below 1,000 nodes | Error-budget rungs | Considerate and cooperative tables |
|---|---|---|---|---|
| `2p-adj-r4` | measured, copied from [Elo study, 2p-adj-r4](elo.md#2p-adj-r4-two-players-4-rows); 500,000 nodes assumed: 100,000 nodes + 196 | measured 2026-12-19 | measured 2026-12-19, per style | measured 2026-12-19 |
| `2p-adj-r5` | measured, [Elo study, extension 2026-12-19](elo.md#extension-2026-12-19-5-row-rungs-below-1000-nodes) | measured there too; two rungs derived | the `2p-adj-r4` values moved by +31, provisional | none: every style uses the classic table |
| `3p-adj-r4` | measured, [Elo study](elo.md) (Luce scale); 500,000 nodes assumed | the `2p-adj-r4` values moved by +138, provisional | the same | none |
| any other game type | the table of the nearest measured scale, used nominally and flagged uncalibrated | | | |

The shift moves a rung measured on 4 rows by the difference of the 1,000-node ratings of the two scales. A rung that is assumed, derived or moved carries `provisional`; a measured rung with a 95 % half-width above 200 Elo would carry `uncertain`, which no rung of version 3 reaches (largest: 175).

**Measured on 2p-adj-r4** (`scripts/web/measure-concessions.md`, 2026-12-19, seed 7000, 40 games per pairing, 366 pairings, one weighted least-squares fit with the classic rungs at 1,000, 5,000, 20,000 and 100,000 nodes fixed):

| Nodes | Classic | Considerate | Cooperative |
|---|---|---|---|
| 50 | 75 | 225 | 90 |
| 100 | 95 | 250 | 115 |
| 150 | – | 350 | 200 |
| 200 | 215 | 440 | 270 |
| 500 | 415 | 590 | 450 |
| 707 | 540 | – | – |
| 1,000 | 604 (fixed) | 650 | 540 |
| 2,236 | 705 ([Elo study](elo.md)) | 820 | 735 |
| 5,000 | 838 (fixed) | 1000 | 820 |
| 20,000 | 1000 (fixed) | 1135 | 1000 |

The half-widths are 60 to 97 Elo and do not include the uncertainty of the fixed rungs (±116 at 1,000 nodes in [Elo study](elo.md)). 10,000 nodes were not measured for the two styles. The error-budget rungs reach down to e70 at −1155 (classic). In the classic table the budget costs about 20 Elo per point of L from L = 12 to 25, and 25 to 35 Elo per point from L = 30 to 50 (header of `error-budget.ts`). The full list with intervals is in `scripts/web/measure-concessions.md`.

**2p-adj-r5, the default board of a fresh browser.** The 13 classic rungs from 50 to 500,000 nodes are the refit of [Elo study, extension 2026-12-19](elo.md#extension-2026-12-19-5-row-rungs-below-1000-nodes), rounded to 5 Elo. Among them: 50 → −210, 100 → −175, 200 → 45, 500 → 320, 1,000 → 635, 5,000 → 920, 20,000 → 1000, 100,000 → 1235, 500,000 → 1425. Three gaps between neighbouring measured rungs are larger than 200 Elo: 100 → 200 nodes (220), 200 → 500 (275) and 500 → 1,000 (315). The error-budget rungs, moved over from 4 rows, close the first gap with `e20` (−84) and `e16` (−24). Between 200 and 500 nodes they add `e12` (66) and `e3` (311). The step 66 → 311 is still 245 Elo, so this gap and 500 → 1,000 stay open (`web/src/adaptive/rungs.ts`, point 2a of the header). Two rungs are therefore derived by interpolation in log(nodes) and flagged provisional, `n316` = 180 and `n707` = 475; nothing was played at these budgets on 5 rows. The four lowest rungs hang on few matches. Without the matches that scored below 0.05, the refit puts 50, 100 and 200 nodes 58 to 93 Elo higher ([Elo study, sensitivity](elo.md#sensitivity)). On this scale the classic rungs are calibrated; the error-budget rungs and the style tables are open ([limits and open items](#limits-and-open-items)).

**What the sheet says.** On a calibrated game type (`2p-adj-r4`, `2p-adj-r5`) the sheet shows the note `strength_rough` ("The engine's strength in the next game is only roughly known: estimated, or measured with a wide margin. …") while the next game would play a provisional or uncertain rung. On every other game type it shows the note `strength_uncalibrated` ("The engine's strength levels were not measured for this variant, so its starting strength and the numbers above are estimates. …").

Origin: the owner's decisions of 2026-12-19 and the measurements cited above. The limit of 200 Elo between neighbouring rungs of one table, which `web/src/adaptive/rungs.test.ts` checks, has no recorded origin.
Rationale: a small, fixed set of rungs keeps the pool of C++ players (`players:jump:rows:nodes`) from growing. A wrong rating costs the staircase games, not the target ([the staircase](#the-staircase)).
Limits: every change of the search or the evaluation makes the tables stale, and `RUNG_TABLE_VERSION` must then be raised; the game record and the stored rating carry it. All ratings come from games between engines, not against people.

### Strength sheet and result card

- **Mode switch.** The engine sheet ("Engine and strength") has the buttons Adaptive and Manual above the slider. Switching from Adaptive to Manual sets the preset nearest to the adaptive position. With a net engine or a server engine both buttons are disabled. A note (key `strength_net_hint`) then replaces the styles and the guest switch. It says that adaptive strength and play styles need a classical engine that runs in this browser and rates the moves. A net engine has no node budget, so for it the note also replaces the slider. The sheet then shows the groups for the model and the simulations. A server engine has a node budget, so for it the slider stays and sets the manual level. The sheet knows this before the engine exists. The definition of a server engine carries `analyses: false` (`web/src/engines/server/load.ts`), and `describeEngines` in `web/src/engines/registry.ts` copies it into the `EngineInfo` that the sheet sees.
- **Slider.** In adaptive mode the thumb stands at the position of the next game's rating (`levelPositionOfRating` in `rungs.ts`). The position is 0 to 4 at the five preset levels, a fraction between them, and negative below level 1. The track ends at −3 (`SLIDER_MIN` in `web/src/strength/labels.ts`), and the sheet clamps every lower position to it (`web/src/ui/EngineSheet.tsx`). So −3 is not the weakest rung: on `2p-adj-r5` every rung below about −535 Elo shows at −3. The position comes from the rating and the classic table, so it shows strength, not the node budget. Tick marks name 50, 1k, 5k, 20k, 100k and 500k nodes. Dragging the thumb switches to Manual at the nearest preset.
- **Keyboard on the slider.** The arrow keys, PageUp and PageDown move the thumb to the previous or next preset in the pressed direction. From a position between two presets, that is the preset on that side. A thumb below level 1 has no preset below it, so every one of these keys takes it to level 1. Home goes to level 1 and End to level 5 (`presetByKey` in `EngineSheet.tsx`). In adaptive mode each of these keys switches to Manual, like dragging. A live region announces the switch after a key or a drag: "Strength mode is now “Manual”: the engine no longer adapts to you." (key `strength_manual_switched`)
- **Readout.** Adaptive mode shows "Adaptive · currently level 2.4 (between Easy and Standard)", at a preset "currently level 2 (Easy)", below level 1 "currently below level 1 (weaker than Beginner)". Below it the sheet shows the rating, for example "Your strength in Elo, measured against the engine levels: 1,080"; from the 10th counted game the line adds "± 60" ([the staircase](#the-staircase)). At the weakest rung a note says "The engine cannot play any weaker. You may win less than 50 % of your games." (key `strength_clamp_weakest`; the goal is 33 % in three-player games). Two further notes appear for an uncalibrated game type (`strength_uncalibrated`) and for a rough rung (`strength_rough`). Manual mode shows the level name and the node budget as before.
- **Style.** Three buttons: Classic, Considerate, Cooperative, with a hint. In manual mode above level 3 a note says that the engine plays classic there.
- **Guest switch.** Only in adaptive mode: "A guest is playing", with the hint "While this is on, games do not count and the engine's strength stays as it is."
- **Time per move.** The hint "Expected time per move with this engine" uses the node budget of the next adaptive game, or that of the manual level.
- **Engine card.** In an adaptive game: "Adaptive (currently Easy+) · Considerate"; the level name gets a plus from a quarter step above a preset, and a minus more than a quarter step below level 1. In a manual game with a kind style, the style follows the node line.
- **Result card.** After a counted game: "Next game: slightly stronger", "Next game: slightly weaker" or "Next game: same strength". From the 10th counted game of the game type also a line such as "Recent games: 11 of 20 won", where a game counts as won with a score above 0.6. After a game that did not count, one line says why, for example "This game did not count: it was loaded from a link." Each reason code of the manager has its own text (`reasonText` in `web/src/strength/labels.ts`, keys `result_nc_*`). Examples: `server` says "the engine ran on the server and cannot adapt its strength to you". The manager reports it for a game against a server engine that would otherwise have counted, if the settings were on Adaptive when the game was planned. `net` says "a net engine played". `undecided` says "it was stopped, and no side could be rated as clearly ahead"; it also covers an abandoned game without a score. `three` says "a game with 3 players counts only when it is played to the end". Any reason the manager does not name gives `other`, the plain "This game did not count."

  Neither a demo nor a game left before ply 30 writes a record or a report, so neither shows a result card. The strength lines appear only after a game that reached its end on the board and was no demo (`strengthLines` in `web/src/app/PlayScreen.tsx`). The report of an abandoned game is cleared when the next game begins (`begin` in `manager.ts`). So `undecided` and `three`, which only an abandoned game gets, normally do not reach the card. One narrow case remains (inferred from the code, not seen in the app). An engine move that was already under way can end the abandoned game before the next game begins. The gap between `abandonCurrent` and `begin` is longest when a new game of another variant makes the app load another engine (`session.setVariant()` in `startSetup`, `web/src/app/App.tsx`).

  While the settings are on Manual, the card shows no strength line. The reason "the strength was set by hand" (`result_nc_manual`) covers every other game that was not planned adaptive but would have counted. The card shows it mainly for a game played in manual mode, once the settings are back on Adaptive and before the next game begins. The manager keeps the report until `begin` clears it (`web/src/strength/manager.ts`).

The texts are the keys `strength_*`, `engine_adaptive` and `result_next_*`, `result_recent`, `result_nc_*` in `web/src/i18n/en.json` and `de.json`. Tests: `web/src/app/App.adaptive.test.tsx` and `web/e2e/adaptive.spec.ts`.

### URL fields and stored data

**URL fields** (`web/src/app/game-url.ts`; the format is in [game URL](#game-url)):

- `l=r<id>` names the rung an adaptive game plays, for example `l=rn5000` or `l=re35`. The id must exist in a style table of the link's game type; otherwise the link is broken with the reason `field`. The plain forms `l=0` to `l=4` and `l=10` to `l=5000000` are unchanged.
- `y=c` (considerate) or `y=k` (cooperative) names the style. A classic game has no `y`, like every link written before the field existed. Other values are a broken link.

Example: `#g=v1.<payload>&h=0&l=rn5000&y=k` is a cooperative game at 5,000 nodes. A game opened from a link plays manual, with the rung and style the link names, and never moves the rating.

Rule: a link never carries the adaptive mode or a rating.
Origin: the owner's decisions of 2026-12-19.
Rationale (inferred; the decision gives no reason): the rating belongs to the person in one browser, so a link opened elsewhere must not set it or depend on it. The rung id and the style are enough to replay the same engine setting.
Limits: the concession engine draws its random numbers from a seed that the link does not carry, so a game with an error budget is not reproducible from its link (header of `manager.ts`).

**Stored data.** The feature keeps its data in the `localStorage` of the browser. When storage is missing or blocked, a copy in memory serves the page. No code of the feature sends anything over the network. After a failed write, for example with full storage, the copy in memory is newer than the stored text. It then stays authoritative for the page until a later write succeeds; reads do not replace it with the older stored text (`browserStrengthStore` in `web/src/strength/settings.ts`, `browserAdaptiveStore` in `web/src/adaptive/controller.ts`, `browserGameStore` in `web/src/adaptive/record.ts`).

| Key | Content | Limits |
|---|---|---|
| `ml.strength.v1` | `{"v":1,"mode":"adaptive","style":"considerate","guest":false}` | text that is not exactly valid gives the default |
| `ml.adaptive.v1` | `{"v":1,"entries":{...}}`, one entry per `<profile>|<game type>`, for example `device|2p-adj-r5`: rating, counted games, table version, the last 50 game ids, the last clamp | a damaged entry is dropped, damaged text gives no entries; the profile is `device`, one per browser |
| `ml.games.v1` | `{"v":1,"games":[...]}`, one record per finished game, oldest first: random id, profile, game type, date, the seats (human with profile, or engine with id, version, style, rung, node and error budget), result, flags (undos, guide level, swapped, loaded, changed, adjudicated, guest), counted, score, rating before and after with K and table version, and the moves in the `g=v1` format | at most 200 records; moves only for the newest 50; an invalid record is dropped |
| `ml.skill.v1` | the measurement ledger of the [skill estimate](#skill-estimate), unchanged | its estimate gives the first rating of a game type |

`web/src/adaptive/record.ts` writes a record for every game the manager ends, also for manual games, except a demo and a game abandoned before ply 30. The seats are generic (human or engine), so a later mode with two people needs no new format.

### Limits and open items

- **Uncalibrated game types.** Three players, the long hop and the foreign-corner rules `pass-through` and `open` use the table of the nearest measured scale nominally. The sheet shows the note `strength_uncalibrated`; the staircase still finds the target, from a worse start.
- **5-row styles and error budgets.** On `2p-adj-r5` the considerate and cooperative tables and the error-budget rungs are not measured: every style plays the classic table, and the error-budget rungs are the 4-row values moved by +31. The 50-node rung of 5 rows is 285 Elo below that of 4 rows (−210 against 75). The moved error-budget rungs are therefore probably rated too high by a similar amount, and they sit among the measured low rungs (header of `rungs.ts`, point 5). Nobody has measured the 5-row style tables or the 5-row error-budget rungs yet.
- **The stand-in for the human.** The denial measurement used a classic 1,000-node engine as the human, not a person; a casual player denies and is denied differently. All ratings come from games between engines.
- **Provisional constants.** δ, the penalty, μ and its fade, `RACE_MOVE_POINTS`, the ply 30 and the 200 points of adjudication are first values and were not tuned by a measurement.
- **No-retreat guard.** Not built ([play styles](#play-styles)).
- **Out of scope, for later:** games of two people against each other, and an upload of game records, with the person's consent, for calibration. The record format already describes seats generically for both. The subsection [planned: human data export](#planned-human-data-export) plans the export of the skill ledger. It also lists what `ml.games.v1` already carries for such an upload and what is missing.
