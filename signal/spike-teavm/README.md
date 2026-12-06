# Spike P0a: signalling server in Java (TeaVM) on workerd

TL;DR: throwaway measurement, not product code. Result and numbers are in the report of the task and in ADR 0004.

- `java/`: Gradle project, `Signal.java` (subscribe handler: parse up to 200 tokens, token to connection map, token bucket), TeaVM 0.16.0 to JS and Wasm GC.
- `worker/`: wrangler 4.166.0 (workerd 1.20261119.1), one SQLite-backed Durable Object with the WebSocket Hibernation API, three entry points: `base` (hand-written JS twin), `js` (TeaVM JS), `wasm` (TeaVM Wasm GC via module import and an eval-free copy of TeaVM's runtime, `make-noeval-runtime.mjs`).
- Rerun: `worker/build-gen.zsh`, then `worker/run-dev.zsh <base|js|wasm> <port>`, `node worker/bench.mjs <port> $TMPDIR/spike-<t>.pid`, `worker/cold.zsh`, `node worker/bench-node.mjs`, `node worker/loop.mjs`.
- Limit: local workerd only, never deployed; production edge numbers are not measured.
