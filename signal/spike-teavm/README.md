# Spike P0a: signalling server in Java (TeaVM) on workerd

TL;DR: throwaway measurement, not product code.
P0a is the phase of the online-mode plan that ran this spike; the plan itself is kept outside the repository.
The spike tested whether the signalling server, the server that sets up online games (presence, invites, relay), could be written in Java.
The spike's results and numbers are in [architecture decision record (ADR) 0004](../../docs/adr/0004-signalling-worker-language.md), which chose TypeScript.
The section [Bundle sizes of a rerun on 2026-12-06](#bundle-sizes-of-a-rerun-on-2026-12-06) adds the bundle sizes of a rerun.
The spike kept no logs of its own runs.
Everything ran on the local machine: the Worker in workerd, and the pure-logic benchmark of step 8 in Node.js.
Nothing was deployed, so there are no numbers from the Cloudflare edge.

## Terms

- **TeaVM:** an ahead-of-time compiler from Java bytecode to JavaScript and WebAssembly (<https://teavm.org/>).
  More in [ADR 0004, Terms](../../docs/adr/0004-signalling-worker-language.md#terms).

- **workerd:** the open-source runtime of Cloudflare Workers.
- **wrangler:** Cloudflare's command-line tool. `wrangler dev --local` runs workerd on the local machine.
- **Durable Object (DO):** a Cloudflare object with its own state and a single thread.
  The WebSocket Hibernation API keeps its WebSockets open while the DO is evicted from memory.
  More in [ADR 0004, Terms](../../docs/adr/0004-signalling-worker-language.md#terms).
- **Wasm GC:** WebAssembly (Wasm) with garbage collection (GC).

## Contents

Paths below are relative to this directory.

- `java/`: Gradle project with `java/src/main/java/spike/Signal.java`, the subscribe handler.
  It parses a subscribe message `{"t":"sub","tokens":[...]}` with up to 200 subscription tokens.
  A subscription token is meant to be an opaque hex id of 16 or 32 bytes.
  The parser checks only that it is a string of 32 or 64 characters.
  It records which connection holds each subscription token.
  It limits the messages of each connection to a burst of 20, refilled at 5 messages per second (`Signal.java` calls this rate limit the token bucket).
  It replies `ok <accepted> <online>`: `<accepted>` is the number of subscription tokens in the message, `<online>` the number of them that another connection already holds.
  It replies `error rate` when the connection has used up its rate limit.
  It replies `error parse` when the message is malformed, has more than 200 subscription tokens, or has a subscription token of another length.
  TeaVM 0.16.0 compiles it to JavaScript and to Wasm GC.
- `worker/`: wrangler 4.166.0 (workerd 1.20261119.1) project with one SQLite-backed DO in `worker/src/do.js` that uses the WebSocket Hibernation API.
  The DO calls one of three cores, one per entry point:
  - `base`: hand-written JavaScript twin of `Signal.java` in `worker/src/baseline.js`; ADR 0004 calls this option `typescript`, and `bench-node.mjs` prints it as `baseline-js`.
  - `js`: TeaVM JavaScript output; `java-js` in ADR 0004 and in `bench-node.mjs`.
  - `wasm`: TeaVM Wasm GC output, loaded through a module import; `java-wasmgc` in ADR 0004 and in `bench-node.mjs`.
    workerd refuses code generation from strings (`EvalError: Code generation from strings disallowed for this context`).
    So `worker/make-noeval-runtime.mjs` rewrites the `new Function(...)` calls in TeaVM's runtime into closures and writes `worker/gen/runtime-noeval.js`.
    Details: [ADR 0004, "What java-wasmgc needs in addition"](../../docs/adr/0004-signalling-worker-language.md#what-java-wasmgc-needs-in-addition).

## Rerun the measurements

"Row" means a row of the table [Measurements in ADR 0004](../../docs/adr/0004-signalling-worker-language.md#measurements).

Prerequisites:

- macOS, because `bench.mjs` and `loop.mjs` read the CPU time of workerd from `ps`.
  `ps` counts CPU time in steps that are fine enough on macOS but not on Linux (see the note after this list).
  The spike ran on macOS on arm64.
- zsh, perl and curl: the scripts are zsh scripts, `stop-dev.zsh` and `cold.zsh` call perl, and `cold.zsh` calls curl.
  macOS includes all three.
- A Java Development Kit (JDK) 25 for the Gradle wrapper `gradlew` in the repository root; the spike used 25.0.3.
- Node.js 24 with its npm; the spike used Node.js 24.21.0, which installed npm 11.19.0 (checked on 2026-12-06).
  `worker/.npmrc` sets `min-release-age=14`: npm 11.10 or later installs no package version younger than 14 days, and an older npm ignores the key silently.
  `npm ci` installs the versions in `worker/package-lock.json` whatever their age, so the key matters only when you change the lock file ([supply-chain policy](../../docs/supply-chain.md)).
- `npm ci` in `worker/`, once. It installs wrangler into `worker/node_modules/`, which git ignores.

Note on `ps`: its `time` column has steps of 10 ms on macOS (seen with macOS 26.6.2 on 2026-12-06).
On Linux it has whole seconds (procps-ng manual page ps(1); not tested here), too coarse for rows 4a and 4c.

Steps 2, 3 and 7 run wrangler, which contacts the network even for a dry run or a local server.
By default it sends anonymous usage data to Cloudflare (`https://sparrow.cloudflare.com`) and asks the npm registry (`https://registry.npmjs.org/`) whether a newer wrangler exists.
Source: `worker/node_modules/wrangler/wrangler-dist/cli.js` of wrangler 4.166.0, read on 2026-12-06.
To stop the usage data, run `export WRANGLER_SEND_METRICS=false` in each terminal before it runs step 2, 3 or 7.
In wrangler 4.166.0, no switch stops the npm check in every case.
`export WRANGLER_HIDE_BANNER=true` skips the start banner and the npm check that the banner makes (same source; not tested).
After some warnings and after an unexpected error, wrangler still makes the npm check.

Run every command in `worker/`: `cold.zsh` finds `run-dev.zsh` only there.
Paths inside the commands are therefore relative to `worker/`; paths in the text stay relative to this directory.
`<t>` is one of `base`, `js`, `wasm`.
`<port>` is a free port on the local machine; steps 4 and 5 use the port of step 3.
Run steps 1 and 8 once, and steps 2 to 7 for each `<t>`; step 4 runs twice.
`run-dev.zsh`, also when `cold.zsh` calls it, writes the process ID and the log of the local server to `${TMPDIR:-/tmp}/spike-<t>.pid` and `${TMPDIR:-/tmp}/spike-<t>.log`.

1. Build the Java cores: `./build-gen.zsh`.
   It compiles `java/` with TeaVM through the repository's `gradlew` and writes `worker/gen/`.
   The cores `js` and `wasm` and step 8 need `worker/gen/`; the core `base` does not.
2. Bundle size (row 2): `./node_modules/.bin/wrangler deploy --dry-run --minify -c wrangler.<t>.toml --outdir dist-rerun-<t>`.
   The dry run uploads no Worker code and deploys nothing; what wrangler still sends is described above the steps.
   For each `.js` and `.wasm` file in `worker/dist-rerun-<t>/`, `wc -c < dist-rerun-<t>/<file>` gives the raw size and `gzip -9 -c dist-rerun-<t>/<file> | wc -c` the gzip size.
   For `wasm`, row 2 adds the `.wasm` file to the `.js` file, which holds the JavaScript glue.
   The output directory `dist-rerun-<t>` keeps `worker/dist-<t>/` unchanged: there the spike left the bundles that ADR 0004 compared with row 2.
   Git ignores both directories, so a fresh clone has neither.
   Expect larger raw JavaScript bundles than in row 2 ([sizes of a rerun](#bundle-sizes-of-a-rerun-on-2026-12-06)).
3. Start the local server: `./run-dev.zsh <t> <port>`.
   It runs in the foreground and prints nothing; its output goes to the log file.
   Run the rest of this step and steps 4 and 5 in a second terminal, also in `worker/`.
   The server is ready when `grep 'Ready on' ${TMPDIR:-/tmp}/spike-<t>.log` prints a line; on 2026-12-06 this took less than 1 s for each `<t>`.
   If it prints nothing after 10 s, the server did not start.
   Then stop it with `./stop-dev.zsh <t>` and read the error in the log file.
4. CPU per message, end to end (row 4a): `node bench.mjs <port> ${TMPDIR:-/tmp}/spike-<t>.pid 300 20`.
   It first runs five checks against the message contract in `Signal.java` and prints `PASS` or `FAIL` for each.
   Then it sends 20 messages over each of 300 WebSockets, 6,000 messages as in row 4a, and prints JSON with `cpuPerMessageMs`.
   The same JSON has `unexpectedReplies`: the number of load replies that start neither with `ok 1` nor with `ok 2`, for example `error rate`.
   If a check prints `FAIL`, the core breaks the contract: do not use the CPU number of that run.
   If `unexpectedReplies` is not 0, some load messages got an error: do not use that CPU number either.
   `bench.mjs` measures and exits with 0 in these cases too.
   Run it a second time on the same server, so that the second run measures a warm workerd ([two runs of row 4a](#what-rows-4a-and-4c-include)).
5. Pure logic in workerd (row 4c): `node loop.mjs <port> ${TMPDIR:-/tmp}/spike-<t>.pid 200000`.
   It prints one line.
   Row 4c is the value before `us/call`: the workerd CPU time of the whole `/loop` request in µs, divided by 200,000 ([what this value includes](#what-rows-4a-and-4c-include)).
   Ignore the `performance.now` values earlier in the line, because `performance.now()` in workerd has a resolution of 1 ms (ADR 0004).
6. Stop the server: `./stop-dev.zsh <t>`, with the same `<t>` as in step 3.
7. First request after a fresh start (row 3): `./cold.zsh <t> <port> 5`.
   Run it only after step 6, because it uses the same `.pid` file, log file and DO state as `run-dev.zsh`.
   It starts and stops its own server five times, each time with an empty DO state.
   For each run it prints a line `<t> run <i>: first … ms, second … ms` with the time of the first and the second request.
   If `request failed` appears before a `run` line, the first request of that run failed.
   The `run` line still shows a time, so do not use that run: read the log file and rerun step 7.
   Row 3 is the median of the five first requests.
   On 2026-12-06 one run took about 2 s.
   `cold.zsh` waits for `Ready on` without a limit.
   So if no `run` line appears within 10 s of the start or of the previous line, press Ctrl-C.
   Then run `./stop-dev.zsh <t>` and read the error in the log file.
8. Pure logic in Node.js (row 4b): `node bench-node.mjs`.
   It needs no server; it loads all three cores and prints median and 99th percentile (p99) per core.

## Bundle sizes of a rerun on 2026-12-06

Step 2, rerun on 2026-12-06, gave these sizes, raw / gzip:

- `base`: 2,975 / 1,517 B.
- `js`: 18,867 / 7,728 B.
- `wasm`: JavaScript glue 18,709 / 7,378 B; the `.wasm` file did not change (30,962 / 11,889 B).

Each JavaScript file was 841 to 857 bytes larger raw than in row 2.
`base` grew by 841 B, the `wasm` glue by 850 B and `js` by 857 B.
They grew because `do.js` got the `/loop` route of step 5 after row 2 was measured.

## What rows 4a and 4c include

Row 4a gives the result of each of two runs.
Nothing in the repository records whether the spike restarted the server between its two runs.
Step 4 runs both on the same server, so this order may differ from the spike's.

The `/loop` request of step 5 does more than the 200,000 calls that its value is divided by.
It also makes 20,000 further calls, each timed with `performance.now()`, and first builds 2,000 tokens and 200 test messages.
So the value is about 10 % above the CPU time of one call (inference from `worker/src/do.js`; not measured).
ADR 0004 labels row 4c "mean of 200,000 calls"; its values include this overhead of about 10 %.
