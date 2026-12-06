# ADR 0004: The signalling Worker is written in TypeScript, not in Java compiled by TeaVM

- **Status:** accepted under the rule of the approved plan (TypeScript unless Java meets every criterion); the project owner can reopen it
- **Date:** 2026-12-06
- **Decided by:** the criteria that the project owner approved with the online-mode plan on 2026-12-06, applied to the measurements of spike P0a
- **Code:** none yet. The Worker goes to `signal/` (plan phase P3). The spike that produced the measurements is in `signal/spike-teavm/` (throwaway code, not product code).

**TL;DR:** The signalling Worker is written in TypeScript. The plan allowed Java only if Java, compiled by TeaVM, met five criteria. Spike P0a ran a small signalling handler in Java on workerd, the Cloudflare Workers runtime, on a local machine. Java met four criteria with a large margin. It runs in workerd, the bundle is 7 KiB gzip, the first request took 12 to 14 ms, and a message cost 0.34 ms CPU. Java failed the fifth criterion: the spike had to write the Durable Object class in JavaScript, and nobody has shown that Java can declare that class or drive its WebSocket API itself. Java is technically possible: the JavaScript target ran without changes, the Wasm GC target only with a patched TeaVM runtime. On the free plan it costs the same money. It costs more effort: a second build step, a JavaScript shim in any case and two test setups. It also brings no code to share, because the server never runs game logic. The project is a Java demo ([ADR 0003](0003-teavm-default-engine.md)). If the owner wants a Java server for that reason, the JavaScript target is the only Java option worth taking.

## Terms

- **ADR:** architecture decision record, a short document that states one decision, its context and its consequences.
- **Signalling Worker:** the Cloudflare Worker plus Durable Object that sets up an online game. It handles presence, the invite mailbox, the relay of end-to-end encrypted blobs and TURN credentials ([ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md), Terms). TURN (Traversal Using Relays around NAT) relays the game traffic when two browsers find no direct path. The Worker sees only opaque tokens and encrypted blobs; it never sees moves.
- **workerd:** the open-source runtime of Cloudflare Workers. `wrangler dev --local` runs it on the developer's machine.
- **Durable Object (DO):** a Cloudflare object with its own state and a single thread. A DO class is a JavaScript class that `extends DurableObject` from the module `cloudflare:workers`. The WebSocket Hibernation API (`ctx.acceptWebSocket`, the handlers `webSocketMessage` and `webSocketClose`) keeps the sockets open while the DO is evicted from memory.
- **TeaVM:** an ahead-of-time compiler from Java Virtual Machine (JVM) bytecode to JavaScript and WebAssembly (<https://teavm.org/>). The repository uses 0.16.0. **JSO** (JavaScript Objects) is its interop layer between Java and JavaScript.
- **Wasm GC:** WebAssembly with garbage collection, one of the two TeaVM targets.
- **The three options:** `typescript` (hand-written TypeScript), `java-js` (Java, TeaVM JavaScript target), `java-wasmgc` (Java, TeaVM Wasm GC target). The ids follow the engine ids of [ADR 0003](0003-teavm-default-engine.md).
- **Shim:** JavaScript code that sits between the Workers platform and the Java core. In the spike it is `signal/spike-teavm/worker/src/do.js`.

## Context

The online mode needs a small server for session setup ([ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md)). The web client that talks to it is TypeScript (`web/`). The project is first of all a Java demo ([ADR 0003](0003-teavm-default-engine.md)), so the plan asked whether the server can be Java too.

The plan fixed the rule before the spike ran (plan, section "Signalling Worker"): TypeScript is the default, and Java is chosen only if every one of these criteria holds:

1. It runs in workerd, as JavaScript or as Wasm GC through a module import.
2. The bundle is at most 1 MB.
3. The cold start is at most 200 ms.
4. The CPU time is at most 2 ms per message (the free plan allows 10 ms per request).
5. The Durable Object class and the WebSocket API work through JSO interop, without a TypeScript shim larger than the logic.

Origin: the online-mode plan, approved by the project owner on 2026-12-06. Rationale: the plan states none. This ADR reads the rule as follows. The client is TypeScript and the Workers platform is a JavaScript platform, so Java has to show that it costs nothing extra before it replaces the default. Limits: the rule covers only the signalling Worker, not the browser engines.

A criterion that the spike did not measure counts as not met. Origin: the brief of this ADR; it follows from "only if every criterion holds", which puts the burden of proof on Java. Limit: a later measurement can change a verdict (see [When to revisit](#when-to-revisit)).

## Spike P0a

The spike built one handler in Java, `Signal.java` (115 lines). It parses a subscribe message `{"t":"sub","tokens":[...]}` with up to 200 hex tokens of 16 or 32 bytes. It keeps a map from token to connection and applies a token bucket per connection (capacity 20, 5 per second). It answers `ok <n> <online>`, `error rate` or `error parse`. A hand-written JavaScript twin (`baseline.js`, 38 lines) is the control. It stands for the `typescript` option, because TypeScript compiles to the same JavaScript once the types are erased. One shared DO class in `do.js` (SQLite-backed, Hibernation API) calls whichever core is loaded.

Versions: TeaVM 0.16.0, wrangler 4.166.0, workerd 1.20261119.1, Node.js 24.21.0, Java Development Kit (JDK) 25.0.3, macOS on arm64. Nothing was deployed; all numbers are from workerd on the local machine.

Correctness: five contract checks passed for all three options. Their expected values come from the message contract, not from the output:

- 200 tokens on a first connection give `ok 200 0`.
- The same tokens on a second connection give `ok 200 200`.
- Malformed JSON gives `error parse`, and so do 201 tokens.
- 30 quick messages give 20 `ok` and 10 `error rate` (plus or minus 1).

### Measurements

| Criterion | Limit | `typescript` (JS twin) | `java-js` | `java-wasmgc` |
|---|---|---|---|---|
| 1. Runs in workerd | yes | yes | yes, unchanged TeaVM output | yes, only with a patched TeaVM runtime |
| 2. Bundle, raw / gzip | ≤ 1 MB | 2,134 B / 1,135 B | 18,010 B / 7,330 B | 48,821 B / 18,879 B (17,859 B JS glue + 30,962 B Wasm) |
| 3. First request after a fresh start, median of 5 | ≤ 200 ms | 12.7 ms | 14.3 ms | 11.9 ms |
| 4a. CPU per message, end to end, mean of 2 runs | ≤ 2 ms | 0.287 and 0.295 ms | 0.325 and 0.348 ms | 0.343 and 0.338 ms |
| 4b. Pure logic, Node.js, median / p99 | none | 30.6 / 38.9 µs | 33.0 / 41.4 µs | 24.9 / 32.3 µs |
| 4c. Pure logic in workerd, mean of 200,000 calls | none | 28.7 µs | 54.8 to 55.1 µs | 45.5 µs |
| 5. DO class and WebSocket API through JSO | shim ≤ logic | not applicable | **not met** | **not met** |

How each row was measured:

- **Bundle:** `wrangler deploy --dry-run --minify` (no network use), then `gzip -9`. The author of this ADR checked the sizes against the files in `signal/spike-teavm/worker/dist-*` on 2026-12-06; they match. About 15 KB of each Java bundle is TeaVM runtime and JSO glue. The handler uses almost no class library; a full server (collections, JSON, string formatting) pulls in more. That growth was not measured. Against the 1 MB limit, the largest bundle (`java-wasmgc`, gzip) leaves a margin of about 50 times.
- **First request:** a fresh `wrangler dev` with an empty DO state per run, `curl` time of the first request; the second request took 2.7 to 4.5 ms for all options. The single values were 13.5, 10.8, 12.7, 7.5, 13.8 ms (`typescript`), 14.6, 13.0, 14.3, 7.9, 14.7 ms (`java-js`) and 16.2, 11.9, 14.1, 10.3, 10.5 ms (`java-wasmgc`). Java adds no cost visible above the noise. The cold start of an isolate on the Cloudflare edge was **not measured**.
- **CPU end to end:** 6,000 subscribe messages of 200 tokens over 300 WebSockets, sequential; CPU is the `ps` delta of the workerd process (10 ms resolution) divided by the messages. It is a mean over socket I/O, runtime and DO dispatch, not a median. End to end, Java costs about 1.15 times the JavaScript twin.
- **Pure logic:** row 4b is `bench-node.mjs`, 20,000 calls after 5,000 warm-up calls, timed with `process.hrtime`. The author of this ADR reran it on 2026-12-06 and got 29.7 / 41.5 µs, 32.6 / 44.4 µs and 24.0 / 35.6 µs, close to the spike. Row 4c comes from the CPU delta of 200,000 calls inside the DO, because `performance.now()` in workerd has a resolution of 1 ms. On pure compute in workerd, `java-js` costs about twice the JavaScript twin.
- The numbers of rows 3, 4a and 4c come from the spike report. The spike directory keeps no log of these runs, so this ADR could not check them against a file.

Not measured at all: billed CPU time on the Cloudflare edge, `@cloudflare/vitest-pool-workers`, several DO instances, hibernation with eviction and state loss, a full-size server, and Wasm GC on a workerd older than 1.20261119.1.

### Why criterion 5 fails

The DO class must `extends DurableObject` from `cloudflare:workers` and must provide the Hibernation handlers. The spike wrote that class in JavaScript: `do.js` has 50 lines, about 30 without the spike-only `/loop` benchmark route, plus a worker entry of 4 lines (`java-js`) or 13 lines (`java-wasmgc`). For the toy handler the shim is smaller than the 115 lines of Java. The criterion asks for more: that the DO class and the WebSocket API work *through JSO*. The spike did not test a DO written in Java with JSO bindings. The spike author expects that it does not work, because JSO cannot subclass a JavaScript class; this ADR did not verify that claim. By the rule above, an untested criterion is not met.

The production server makes the ratio worse, not better (inference, not measured). Besides the token map and the token bucket, it needs these platform APIs from the plan:

- `ctx.storage` for the invite mailbox, and a way to expire it after 24 hours, for example an alarm;
- the `ratelimit` binding;
- a `fetch` to Cloudflare's TURN API with a secret;
- the WebSocket attachments.

Each of these is a JavaScript API, so each one adds shim code or JSO bindings. The Java core meanwhile stays a set of maps and a JSON parser.

### What `java-wasmgc` needs in addition

The Wasm GC target ran in workerd only after three changes:

1. TeaVM's runtime `signal-java.wasm-runtime.js` contains 11 `new Function(...)` calls in its JSO glue. workerd refuses them with `EvalError: Code generation from strings disallowed for this context`. The spike replaced them with closures. The author of this ADR counted 11 in the generated runtime and 0 in the derived `runtime-noeval.js`. According to the spike report, TeaVM 0.17.1 (released 2026-12-04) still contains 11.
2. The stock loader `TeaVM.wasmGC.load(url)` compiles bytes, which workerd forbids. The spike passes an imported `WebAssembly.Module` instead.
3. Module start still calls `createFunction1('str', 'return str;')`, which is string code generation too. The spike allows exactly that body. Any other Java code that makes JSO build a function from a string fails the same way, and only at run time.

The patch is `make-noeval-runtime.mjs`, 35 lines of string surgery on anchors in TeaVM's minified runtime. It throws when an anchor is missing, so a TeaVM upgrade breaks the build loudly; but every upgrade means repairing code that this project would own.

## Decision

> In the context of the signalling Worker for the opt-in online mode, whose client is TypeScript and whose platform is a JavaScript runtime,
> facing a Java option that runs and is fast enough but still needs a JavaScript shim for the Durable Object,
>
> we decided for `typescript`,
> and against `java-js` and `java-wasmgc`,
>
> to achieve one language, one build and one test runner for the server and its client, with message types shared with `web/`,
> accepting that the server does not demonstrate Java, although the project is a Java demo.

`java-js` meets criteria 1 to 4 and fails criterion 5. `java-wasmgc` meets criteria 1 to 4 only with a patched runtime and fails criterion 5. The plan's rule therefore selects `typescript`.

## Consequences

Costs and effects of each option:

| Aspect | `typescript` | `java-js` | `java-wasmgc` |
|---|---|---|---|
| Effort | One source language. Message types can be shared with the client code in `web/` | Java core plus a JavaScript shim for the DO and every platform API; message types written twice (Java on the server, TypeScript in the client) | As `java-js`, plus the custom loader and the owned runtime patch |
| Bundle (gzip, toy) | 1.1 KiB | 7.2 KiB | 18.4 KiB |
| Cold start (local) | no difference visible above the noise of 1 to 2 ms | no difference visible | no difference visible |
| CPU per message | reference | about 1.15 times end to end, about 2 times on pure logic | about 1.15 times end to end |
| Build | wrangler bundles the sources | Gradle TeaVM task, then wrangler | Gradle TeaVM task, runtime patch, then wrangler |
| Supply chain | npm only: `wrangler`, `@cloudflare/vitest-pool-workers`, `typescript`; 14-day cooldown through `.npmrc` | the same npm packages (wrangler still bundles and runs the shim) plus the TeaVM Gradle plugin and class library; Gradle has no cooldown, only checksums ([supply chain](../supply-chain.md)) | as `java-js`, plus derived runtime code that no upstream reviews |
| Tests | Vitest inside workerd through `@cloudflare/vitest-pool-workers` | JUnit on the JVM for the core, which does not prove the TeaVM output; integration tests of the compiled bundle in workerd as for `typescript`; coverage split over two languages | as `java-js` |
| Upgrade risk | wrangler and workerd | plus TeaVM releases | plus repairing the runtime patch on each TeaVM release |

Consequences of the decision:

- `signal/` is a TypeScript package with its own `package.json`, lock file and `.npmrc` (`min-release-age=14`, `ignore-scripts=true`). The table in [supply chain](../supply-chain.md) lists `.npmrc` files only for `web/`, `app/` and the repository root, and Dependabot covers only `/web` and `/app`; both need an entry for `signal/`. That holds for every option, because each one needs wrangler.
- The spike in `signal/spike-teavm/` has done its job. It can be deleted once P3 starts, or kept as the evidence of this ADR; the owner decides.
- The CPU and size margins hold for TypeScript at least as well as for Java, so criteria 2 to 4 need no further work for P3. The cold start and the billed CPU on the Cloudflare edge stay unmeasured for every option.

### The owner's question: is Java too expensive or technically impossible?

**Cost: not too expensive in money, more expensive in effort.** On the free plan the language does not change the bill. The number of requests is the same. The measured CPU per message is 0.34 ms end to end on the local machine, far below the limit of 10 ms per request. The extra cost is development and maintenance time:

- a second build step;
- a JavaScript shim in any case;
- message types in two languages;
- two test setups;
- for `java-wasmgc`, an owned patch of TeaVM's runtime.

The spike did not measure this time, so this ADR gives no number of hours.

**Feasibility: possible for the handler logic, not shown for the Durable Object.** `java-js` ran in workerd without any change. `java-wasmgc` ran only with the three changes above, so it is possible but fragile. In both targets the DO class stayed JavaScript; a pure-Java DO through JSO was not tried, so this part stays JavaScript until someone shows otherwise. Nothing was tested on the Cloudflare edge, for Java or for TypeScript.

## Alternatives

1. **`java-js`: Java core, compiled by TeaVM to JavaScript, behind a JavaScript DO shim.** Rejected under the plan's rule: criterion 5 is not met. Among the Java options it is the clean one: no patching, 7.2 KiB gzip, about 1.15 times the CPU of hand-written JavaScript end to end. If the owner wants the server as part of the Java demo, choose this option and accept the costs in the table above.
2. **`java-wasmgc`: Java core, compiled to Wasm GC, behind the same shim.** Rejected: criterion 5 is not met, and the target runs only with a derived TeaVM runtime that breaks the build on upgrades. It brings no measured benefit here: faster pure logic in Node.js (24.9 µs against 33.0 µs) but equal or slower end to end, and 2.6 times the gzip size of `java-js`.

## When to revisit

- The owner decides that the server should demonstrate Java. Then switch to `java-js`, not `java-wasmgc`.
- TeaVM or JSO gains a way to declare a class that extends a JavaScript class such as `DurableObject`, and a spike shows a DO written in Java. Then criterion 5 can be measured again.
- The server must run Java code that already exists and has no TypeScript counterpart. The plan has no such case: the peers validate moves with `GameController.play()`, and the server sees only tokens and encrypted blobs.

## References

- Spike P0a: `signal/spike-teavm/README.md`, `signal/spike-teavm/java/src/main/java/spike/Signal.java`, `signal/spike-teavm/worker/src/do.js`, `signal/spike-teavm/worker/make-noeval-runtime.mjs`, benchmark scripts `bench.mjs`, `bench-node.mjs`, `loop.mjs`, `cold.zsh` in `signal/spike-teavm/worker/`.
- [ADR 0003](0003-teavm-default-engine.md): why the browser engine is Java and the project is a Java demo.
- [ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md): where the signalling server runs.
- [Supply chain](../supply-chain.md): npm cooldown, Gradle verification.
- TeaVM: <https://teavm.org/>. Cloudflare Durable Objects and the WebSocket Hibernation API: <https://developers.cloudflare.com/durable-objects/>.
