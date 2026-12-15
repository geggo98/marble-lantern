# Fault-injection suite for the online mode

**TL;DR:** This suite runs the real signalling Worker (`signal/`, relay mode `ws`, under `wrangler dev`) and the built web app in Docker. It drives two Chromium players through pairing and an online game, and degrades the network between them with named faults. Run `test/fault-injection/run.zsh smoke` for a three-minute check after the first image build. It exits 0 when every test behaves as `test/fault-injection/controller/expected-failures.json` lists it. That list is empty since 2026-12-15: the R13 slice (a retry is harmless, "Rebuild connection" works in every live phase) and the R14 slice (a desynced game restarts from the common position) exist, and every scenario passes. A second set of scenarios plays a game of three, two browsers plus the host's AI (`run.zsh ai`). Limits: Chromium on Linux only, two browsers, a fake engine, no WebKit and no iPhone; a game of three browsers is not tested.

## What the suite does

Each player is a Chromium inside its own container and its own network. A controller (a Playwright test run in its own container) connects to the browsers and pairs the two players with the codes of the short authentication string (SAS). It starts a challenge and plays moves. Then it switches a fault on and keeps playing. At the end it switches the fault off and checks what both sides show.

```
player-a ── net-a ──┐                           ┌── web      static server: production build at /, harness page at /fi/
player-b ── net-b ──┼── toxiproxy ── back ──────┤
player-c ── net-c ──┘   (one proxy per player)  └── signal   wrangler dev --local, RELAY_MODE ws
     │  netem sidecar per player: `tc netem` on that player's interface
controller ── ctl ── Playwright servers :3000, netem agents :9000, toxiproxy API :8474
```

Three layers cause faults:

- **netem** changes a player's network interface with `tc netem`: loss, delay, jitter, duplicates, reordering, corruption. It hits every connection of that player, in both directions.
- **toxiproxy** sits between a player and the signalling service and changes the connection, which is a Transmission Control Protocol (TCP) stream. It can reset the stream, silence one direction, hold back a close that the player never sees, or take the link down and up.
- **page** faults act on the harness page: today only "send every game message twice".

The online mode has no screens yet (phase P6). The production build of the app is served and checked, but it cannot start a game. The players therefore load a harness page (`test/fault-injection/harness/game.ts`). It does what the P6 app shell will do: it creates the real online transport, and `createOnlineGames` on top of it. Only the engine is a stand-in (the fake engine of the unit tests), because the suite tests the message protocol, not the strength of play.

## Run it

Prerequisites: Docker with the `orbstack` context (set `FI_DOCKER_CONTEXT` to use another) and about 4 gigabytes of disk for the images. The production build comes from the working tree of `web/`, including whatever sits in `web/public`.

1. Run `test/fault-injection/run.zsh smoke`. The first run builds the images (a few minutes, with `npm ci`) and starts the stack; later runs reuse both.
2. Read the summary at the end of the output. Every test appears with `PASSED`, `EXPECTED-FAIL`, `UNEXPECTED-PASS`, `FAILED` or `SKIPPED`. Each expected failure and each skip carries its reason.
3. Open the run directory under `results` next to this file. It holds `summary.txt`, `playwright.json` and one JSON file per scenario. Each scenario file has the timeline, the faults applied, and the final view and move history of both players.
4. Run `test/fault-injection/run.zsh down` to remove the containers and networks. Nothing else stays on the machine except the images and the `results` directory.

### Commands of `run.zsh`

| Command | What it does |
|---|---|
| `up [--three]` | Builds the images if needed and starts signal, web, toxiproxy, and players a and b (c with `--three`). |
| `down` | Removes every container and network of the stack. |
| `build` | Builds the images only. |
| `smoke` | Runs the smoke scenarios (3.0 minutes of tests on 2026-12-15); starts the stack if it is not up. |
| `all` | Runs every scenario of the game of two and of the game of three with the AI seat (14.2 minutes of tests on 2026-12-15, 47 passed and 10 stubs skipped). |
| `ai [NAME...]` | Runs the game of three with the AI seat: every AI scenario, or the named ones (`lossy-5`, `blackhole-10s+rebuild`, `duplicate-20`, `forged-ai-move`); 3.1 minutes on 2026-12-15. |
| `scenario NAME...` | Runs the named faults only. |
| `netem a\|b\|c apply PROFILE`, `clear`, `show`, `profiles` | Sets a netem profile by hand on one player, for example `run.zsh netem a apply lossy-5`. |
| `status` | Shows the containers. |

| Exit code | Meaning |
|---|---|
| 0 | Every test behaved as listed: passed, or failed as `expected-failures.json` says. |
| 1 | A test failed, or a test listed as an expected failure passed. |
| 2 | Wrong call (unknown command or fault name). |
| 3 | Docker or the stack is not usable. |
| 130, 143 | Interrupted by SIGINT or SIGTERM. |

## The faults

Each fault has a window. The players keep playing during it; the controller clears the fault at the end and then waits up to 120 s for recovery. A "victim" fault hits only player a, the host of the challenge.

| Fault | Layer | What happens | The real case it stands for | Window |
|---|---|---|---|---|
| `lossy-5` | netem, both players | Each player drops 5 % of its packets in each direction. | A poor mobile link. TCP retransmits, so the game sees delay. | 30 s |
| `jitter-300` | netem, both players | Each packet gets 300 ms plus or minus 300 ms delay (normal distribution), in each direction. | Congested Wi-Fi. Packets overtake each other; TCP restores the order. | 30 s |
| `dup-20` | netem, both players | 20 % of the packets are sent twice, in each direction. | A faulty middlebox. TCP drops the copies. | 30 s |
| `reorder` | netem, both players | Packets get 50 ms delay and 25 % of them overtake the others. | Multipath routing. | 30 s |
| `blackhole-10s` | netem, victim | All packets of one player are dropped silently in both directions: no reset, no error. | The middlebox case: neither side knows what arrived. | 10 s |
| `reset-signal` | toxiproxy, victim | The TCP connection to the service is closed at once, in both directions. | A server or middlebox that drops the connection loudly. | 2 s |
| `halfopen` | toxiproxy, victim | The service side closes after one byte, but the player gets no close for the window. | A network address translator (NAT) that forgets the mapping; a phone that changed network. | 20 s |
| `flap` | toxiproxy, victim | The link goes down and up every 5 s. Every connection closes, every attempt fails while it is down. | A tunnel, a lift, a weak signal. | 30 s |
| `asym` | toxiproxy, victim | What the player sends never reaches the service; the service can still reach the player. | A one-way firewall rule. | 15 s |
| `app-retry` | page, victim | The host sends every game message twice. | The retry of a side that rebuilt its connection and does not know what arrived (R13). | 10 s |
| `blackhole-10s+rebuild` | netem, victim | `blackhole-10s`, and 1 s into it the victim clicks "Rebuild connection" while the game is in `playing`. | A player who sees a move stay unconfirmed (R13). | 10 s |
| `blackhole-10s+unconfirmed+rebuild` | netem, victim | `blackhole-10s`; the victim clicks "Rebuild connection" only after one side holds a move that the other side does not, and the difference has lasted 1 s. | The same case with the unconfirmed move proven, not assumed (R13, spec items 43 and 49). | 10 s |
| `duplicate-20` | page, both players | Each side sends every 5th game message twice. The receiver sees these copies; TCP does not hide them, unlike `dup-20`. | Retries of both sides that do not know what arrived (R13). | 20 s |
| `forced-desync` | page, victim | A test build of the host plays a move and then sends a second MOVE for the same ply with another move. | A peer that changes a move it has sent (R14). | 12 s and more |

The netem profile `corrupt-1` (1 % corrupted packets) exists in the helper but no scenario uses it: TCP's checksum drops a corrupted segment, so it behaves like `lossy-5`. Run it by hand with `run.zsh netem a apply corrupt-1`.

## The tests

For every fault, `scenarios.spec.ts` runs one game and makes two assertions:

- **`<fault>: no silent divergence`** passes when both histories are equal, or when at least one side shows a documented state: `playing` with `interrupted` or `unconfirmed`, `waiting-for-opponent`, or `over` with a reason. It fails when both sides look calm and the histories differ.
- **`<fault>: recovers and plays on`** is the strict reading: both sides calm, equal histories, and 8 plies played. It fails when the game ends or stalls.

Four more tests belong to every run. One checks that the production build is served with the signal URL in its content security policy. One checks the pairing, which runs once before the scenarios. One plays a game without a fault (`baseline`). One checks that `expected-failures.json` names only existing tests. Smoke runs `lossy-5`, `blackhole-10s`, `app-retry` and `blackhole-10s+rebuild`. `all` runs every fault.

Four faults carry more tests or other tests than these two:

- **`no double processing`** (`app-retry`, `duplicate-20`, `blackhole-10s+unconfirmed+rebuild`): both histories are equal, the game reached its 8 plies, and the histories are exactly as long as the number of moves the players played. The controller counts each move that `playOne` returned. A copy that the receiver processed would add a ply; a move lost in a rebuild would remove one. For the two faults of the layer `page` the test also needs copies sent: at least 1 for `app-retry`, at least 3 for `duplicate-20`. Without that, a run that sent nothing would pass.
- **`blackhole-10s+rebuild` and `blackhole-10s+unconfirmed+rebuild: the click replaces the session at once`**: the game leaves `playing` within 5 s of the click. The second one also needs the fact `unconfirmedBeforeClick` to start with `yes`.
- **`forced-desync: desync on both sides, restart from the common position`** replaces the two standard tests, because a desynced game does not recover. The game messages are MOVE (a move), ACK (the receipt of a move) and REJECT (the refusal of a message, with a code).
  - The host waits for 6 plies on both sides, then for its own turn with equal histories for 1.5 s.
  - It plays its first legal move and sends its second legal move for the same ply. The harness holds the guest back from playing, so the guest cannot answer with a move of its own before the REJECT.
  - Expected, per the spec ("Confirmed ply and common position"): both sides end over with `desync`, cause `conflict`. Both histories have the length L + 1, where L is the ply of the forged move, because both sides confirmed the genuine move and the forged one never entered a history. `commonPly` and the restart offer equal L + 1 on both sides.
  - The host then challenges from its offer and the guest accepts. The new game starts with the common position and plays on for at least 4 more plies, with equal histories. The old record stays `over` with `desync`, and the new game is one more record.

### Expected failures

`test/fault-injection/controller/expected-failures.json` lists the tests that fail because a feature does not exist yet. It is empty since 2026-12-15. Each entry has the test title, the reason with the measurement, and what has to exist before the test can pass.

The two entries that waited for the R13/R14 slice left the list on 2026-12-15, after the step-1 commits (the last one is `8a6be08`):

| Test | What happened |
|---|---|
| `app-retry: recovers and plays on` | It passed without a change to the harness. The guest now answers a copy of a MOVE with its ACK again, and the game ends with 10 plies equal on both sides. |
| `blackhole-10s+rebuild: the click replaces the session at once` | It failed at first because of the harness, not the code: the harness page called `reconnect()`, the P5 control, which returns early in `playing`. With `rebuild()`, the R13 control, the game leaves `playing` for `waiting-for-opponent` within 5 ms of the click. |

A listed test runs under `test.fail()`. The summary shows it as `EXPECTED-FAIL` with the reason. When it starts to pass, the run turns red (`UNEXPECTED-PASS`) until someone deletes the entry. No test is skipped to hide a failure.

The suite measured the wire-level faults on 2026-12-15 over the `ws` relay path. The dropped connection becomes `waiting-for-opponent` (cause `lost`), the new session's SYNC message (the synchronisation message that carries the whole move history) merges the histories, and play goes on. No game between the containers used the direct WebRTC path, because the containers share no network.

**Check that the copy tests can fail.** On 2026-12-15 the line in `moveVerdict` (`web/src/online/game/match.ts`) that answers a copy of a MOVE with an ACK was temporarily changed to the behaviour before R13, a REJECT `wrong-ply`. `app-retry: recovers and plays on` then failed with `A over(desync/peer-reported), 3 plies; B over(desync/wrong-ply), 3 plies`, and `duplicate-20: recovers and plays on` failed with `7 plies` in the same states. The change was reverted. The tests `forced-desync` and `blackhole-10s+unconfirmed+rebuild` have no such check.

### Game of three with the AI seat

The file `ai-seat.spec.ts` (step 2 of `docs/plans/2026-12-14-online-help-and-three-players.spec.md`) plays a game of three with two browsers: player a hosts on seat 0, player b is the guest on seat 1, and the host's AI plays seat 2. The harness page answers the host's `chooseMove` with the fake engine (the first legal move). `run.zsh ai` and `run.zsh all` run it; `smoke` does not. Each scenario plays 12 plies, a third of them the AI's. The seat of a ply is the ply modulo three (spec, "Seat binding and validation"); the controller derives every count from that, never from the code under test.

| Scenario | What happens |
|---|---|
| `lossy-5` | The same netem fault as in the game of two, on both players, 30 s. The AI's MOVEs and the guest's ACKs cross the lossy link. |
| `blackhole-10s+rebuild` | The host (the victim) loses its link for 10 s and clicks "Rebuild connection" 1 s into it. |
| `duplicate-20` | Each side sends every 5th game message twice for 20 s, so the guest sees copies of the AI's MOVEs and the host copies of the guest's. |
| `forged-ai-move` | The AI is "thinking" (the harness holds the answer of `chooseMove`). A modified guest sends a MOVE for the AI's ply with level `ai`. The host answers REJECT `not-your-turn` (spec, "Seat binding and validation", item 19); both sides end `over` with `desync`, both histories hold the L plies that were confirmed, `commonPly` and the offer are L. The host then challenges from the offer with the guest and the AI on each other's seats; the new game plays on for at least 4 plies. |

Tests per scenario: `no silent divergence`, `recovers and plays on`, and `no double processing, the AI's moves carry the level ai`. The last one needs equal histories whose length equals the moves of the two players plus the AI's plies, level `ai` (2) on every AI ply and `none` (0) on the others, as both sides show them, the seats local, contact, AI (host) and contact, local, AI (guest), and no call of `chooseMove` on the guest. `blackhole-10s+rebuild` also has `the click replaces the session at once`. `forged-ai-move` has one test, `desync on both sides, restart from the common position with the AI on the other seat`; it also checks that the levels of the new game follow the new seats.

The runner waits up to 20 s after the drivers stop until both sides are `over`, or calm with equal histories for 2 s (note `settled after`), because the AI moves on its own and a message sent just before the fault ended can sit in a TCP retransmit timer. The first version took the snapshot 1 s after the last move and reported `A 36 plies, B 35 plies, both calm` for `lossy-5`; with the wait the same scenario ends with 37 and 37 plies. A scenario that throws writes `<name>.error.json` (timeline and what both pages show) next to the result files.

**Check that the AI tests can fail.** On 2026-12-15 two lines in `web/src/online/game/match.ts` were changed temporarily and the image rebuilt: the answer to a copy of a MOVE (the `copy` row of `moveVerdict`) became REJECT `wrong-ply`, and the line `if (c.owner[seat] !== c.peer) return reject('not-your-turn')` was deleted. `AI seat, duplicate-20: recovers and plays on` then failed with `A over(desync/peer-reported), 7 plies; B over(desync/wrong-ply), 7 plies; histories equal`, the `no double processing` test with `the game was not cut short`, and `forged-ai-move` with `player a names the cause`. Both changes were reverted.

### Three people

`three-player.spec.ts` holds a stub for each wire-level fault that the AI scenarios do not cover and one for the mesh drop. Each stub skips with the reason that a game of three browsers does not exist yet (step 3 of the spec). The summary lists them. `run.zsh up --three` already starts player c with its own network, proxy and netem sidecar.

## Add a scenario

1. Open `test/fault-injection/controller/lib/faults.ts`.
2. For a netem fault, add a profile to `PROFILE` in `netem.zsh` and a line `netemOnAll('name', 'profile', 'meaning')` to `FAULTS`.
3. For another fault, add an object to `FAULTS` with `name`, `meaning`, `layer`, `windowMs`, `start(ctx)` and `stop(ctx)`. `ctx` gives the toxiproxy client (`ctx.toxi`), the netem agents (`ctx.netem`), the harness pages (`ctx.pages`), the victim, and `ctx.facts` for measurements. `stop` must undo everything `start` did, also when `start` failed.
4. Run `run.zsh scenario name`. The controller sources are mounted, so no rebuild is needed; a change to `netem.zsh` needs none either. A change to `test/fault-injection/harness/game.ts` needs `run.zsh up` (it rebuilds the web image).
5. If the new test fails for a known reason, add an entry to `test/fault-injection/controller/expected-failures.json`. Give the measurement and what must exist before the test can pass. Add the fault to `SMOKE_FAULTS` in `scenarios.spec.ts` only if it must run in the three-minute check. A fault can set `proves` (`no-double-processing`, `desync-restart` or `ai-forgery`) to get the extra test above. A scenario for the game with the AI seat: add the name to `AI_SCENARIO_NAMES` in `test/fault-injection/controller/lib/ai-seat.ts` (one line, `run.zsh` reads it) and, for a new fault, `aiFault` there; the harness page offers `aiHold` and `playForgedAi` for the AI. For a fault of the layer `page`, the harness page offers `setCopies`, `setDuplicateEvery`, `hold` (stops `playOne` of that side), `playForged` and `rebuild`.

## How it works, and why

- **Why forwarders in the player containers.** The consent gate accepts `ws:` only on loopback, the service allows one origin, and WebCrypto and Web Locks need a secure context. All three hold for `http://127.0.0.1:8080` only. So each player container runs a small forwarder (`player-main.mjs`) that serves `127.0.0.1:8080` and `127.0.0.1:8787` and carries the bytes over the fault-injected network. The same forwarder adds the header `CF-Connecting-IP` with a fixed address from the range that Request for Comments (RFC) 5737 reserves for documentation. Each player thus has its own Internet Protocol (IP) pseudonym at the service, as in production. Without the header, all players would share one pseudonym and meet the per-address rate limits.
- **Why a netem container next to each player.** The Playwright image has no `tc`. The netem container (`netshoot`, pinned by digest) shares the player's network namespace, so `tc` changes that player's interface and nothing on the host. It finds the interface by the route to the player's proxy, so the control network stays clean. For incoming packets it mirrors the interface to an `ifb0` device; if the kernel has no `ifb`, the reply says `directions=egress`.
- **Why a harness page.** See "What the suite does": the app has no online screens yet.
- **Why toxiproxy per player.** One proxy per player lets a fault hit one player's link while the other stays clean.

## Rules of this directory

Origin of all three rules: the request that created this suite (2026-12-15), plus [the supply-chain policy](../../docs/supply-chain.md) for the second.

- **Run `tc` only inside the netem containers.** Rationale: a qdisc on the host's interface would degrade the developer's own network. Limits: `netem.zsh` runs on the host only to call `docker compose exec`; `run.zsh netem` does exactly that.
- **Pin images by digest and install npm packages with `npm ci --ignore-scripts`.** Rationale: a tag moves and an install script runs code; both are the usual ways a changed upstream reaches a developer machine. Limits: the controller has its own `package.json` and `.npmrc` with the repository's age rule. Dependabot does not watch this directory yet, so update the digests and the exact versions by hand.
- **No secrets, no personal data, no absolute paths in this directory.** Rationale: results and logs travel in tickets. Limits: `RL_PEPPER` of the Worker is random per start and is never written to a file; the player addresses `192.0.2.x` are documentation addresses.

## Limits

- Chromium on Linux (Playwright 1.64.1, for the processor architecture that Docker provides). No Firefox, no WebKit, no iPhone: the iOS cases need real devices.
- Two browsers. The third container starts with `--three`, but no scenario uses it. The AI seat is the third seat of the game of three; the AI is the fake engine.
- The engine is the fake engine of the unit tests. The suite finds protocol faults, not engine faults.
- Faults hit the signalling link and the interface. Every measured game ran over the `ws` relay path. The direct path and the relay through Traversal Using Relays around Network Address Translation (TURN) are not exercised.
- netem applies a profile per direction, so `lossy-5` costs a round trip about 10 % loss. The profile names say what is set, not what a user experiences.
- The controller (`test/fault-injection/controller/`) is not type-checked; Playwright transpiles it. The harness page is, with the strict settings of `web/tsconfig.json`.
- Timing depends on the host. The service delays every WebSocket upgrade by at least 3 s (connect delay), so a scenario that reconnects often is slow.
