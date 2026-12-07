# ADR 0004: The signalling Worker is written in TypeScript, not in Java compiled by TeaVM

- **Status:** accepted: TypeScript; the spike sources stay as evidence. Both answers are **decided by delegation 2026-12-06, revisit after the first tests** ([Terms](#terms), "The first tests"; [Origin of the two answers](#origin-of-the-two-answers)).
- **Date:** 2026-12-06
- **Decided by:** the author of this ADR, by delegation under owner decision 6 of 2026-12-06 ([Origin of the two answers](#origin-of-the-two-answers)), applying this ADR's readings of the criteria that the owner approved with the online-mode plan on 2026-12-06 to the measurements of spike P0a
- **Code:** the Worker is in `signal/` (plan phase P3, see [Terms](#terms)), written in TypeScript. The spike that produced the measurements stays in `signal/spike-teavm/` as the evidence of this ADR (throwaway code, not product code).

**TL;DR:** The signalling Worker is written in TypeScript. The plan allowed Java, compiled by TeaVM, only if Java met every criterion of its rule; this ADR reads the rule as five criteria. Spike P0a ran a small signalling handler in Java on workerd, the Cloudflare Workers runtime, on a local machine: both Java targets met criteria 1 to 4 with a large margin, the Wasm GC target only with a patched TeaVM runtime ([Measurements](#measurements)). Java did not meet criterion 5 as this ADR reads it ([Context](#context)). By that reading, the Durable Object class itself must be Java. The spike wrote it in JavaScript and did not try one in Java, and an untested criterion counts as not met. The plan's wording also allows another reading, which lets a JavaScript shim no larger than the logic hold that class. Under it, TypeScript rests on the inference that the production shim grows faster than the Java logic; if that inference fails, it rests on the owner's choice. Java is possible for the handler logic behind a JavaScript Durable Object class. On the free plan it costs the same money, but it costs more effort ([Is Java too expensive or technically impossible?](#is-java-too-expensive-or-technically-impossible)). If the owner wants a Java server because the project is a Java demo ([ADR 0003](0003-teavm-default-engine.md)), take the JavaScript target. On 2026-12-06 the owner left this question to a good guess, so TypeScript stands, decided by delegation 2026-12-06, revisit after the first tests ([Terms](#terms), "The first tests").

## Terms

- **ADR:** architecture decision record, a short document that states one decision, its context and its consequences.
- **Online-mode plan (the plan):** the plan for the online mode that the project owner approved on 2026-12-06. It is kept outside this repository. [Context](#context) quotes its full rule for this decision. The spec derived from it for the Worker is [the signal Worker spec](../plans/2026-12-06-signal-worker.spec.md).
- **Online mode:** the opt-in mode of the browser game in which players play each other directly between their browsers over WebRTC. Players become contacts through a pairing (next entry); there are no accounts. The signalling Worker only sets up these games.
- **Pairing:** the in-app exchange that turns an invite into a contact. Only the invite link or quick response (QR) code travels outside the app; it carries the inviter's fingerprint and a one-time invite secret. The key bundles then travel end-to-end encrypted through the invite mailbox of the signalling Worker, and the two users compare codes ([ADR 0006](0006-online-crypto-suite-and-threat-model.md#pairing-over-the-mailbox), section "Pairing over the mailbox", D9 and D15).
- **Presence token:** an opaque value that two paired contacts compute from the secret they share and from the day in Coordinated Universal Time (UTC). A client subscribes to the presence tokens of its contacts to learn which of them are online. [ADR 0006](0006-online-crypto-suite-and-threat-model.md#pair-keys-and-presence-tokens), accepted on 2026-12-06, makes it 16 bytes (section "Pair keys and presence tokens", row "Presence token of day d"). The P3 spec and the code call it rendezvous token and make it 32 bytes. The code must change to 16 bytes before phase P4 connects to it (`signal/README.md`, sections "Terms" and "Facts"). It is not related to the token bucket of the rate limit in [Spike P0a](#spike-p0a).
- **The first tests:** the test period after which the owner reviews the answers decided by delegation. [ADR 0007](0007-online-consent-and-privacy-notice.md#terms), section "Terms", defines it. The period ends when two things have happened. The hallway test of ADR 0007's consent and privacy texts (its item B7, about five people) is done. And the online mode has run on the Cloudflare edge for four weeks after the first deployment of phase P7. The four weeks are a guess under owner decision 6 ([ADR 0007](0007-online-consent-and-privacy-notice.md#owner-decisions-this-adr-builds-on), table "Owner decisions this ADR builds on", row 6: make a good guess for every open question and test it in the first versions).
- **Plan phases:** the plan builds in phases. P0a is the spike that measured Java on workerd for this ADR. P3 builds the signalling Worker in `signal/`. [ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md), Terms, also defines P4 and P7.
- **Spike report:** the report on the spike runs that the spike author handed over on 2026-12-06. It is not stored in the repository, and the spike kept no logs of its runs.
- **Signalling Worker:** the Cloudflare Worker plus Durable Object that sets up an online game. It handles presence, the invite mailbox, the relay of end-to-end encrypted blobs and TURN credentials ([ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md), Terms). TURN (Traversal Using Relays around NAT, where NAT is network address translation) relays the game traffic when two browsers find no direct path. The Worker sees, among other things, each client's Internet Protocol (IP) address, presence tokens, invite IDs, encrypted blobs with their sizes and times, and requests for TURN credentials; it never sees moves. An invite ID is the key of one invite in the mailbox; ADR 0006 calls it the mailbox ID. [ADR 0006](0006-online-crypto-suite-and-threat-model.md#who-learns-what), section "Who learns what", gives the full list. The Worker code turns the IP address into a pseudonym for its rate limits. It keeps the pseudonym with each open connection and writes neither the address nor the pseudonym to storage ([ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md), Terms, "IP pseudonym"; `signal/README.md`, section "Privacy invariants").
- **wrangler:** Cloudflare's command-line tool, an npm package that bundles Workers, runs them locally and deploys them.
- **workerd:** the open-source runtime of Cloudflare Workers. `wrangler dev --local` runs it on the developer's machine.
- **Isolate:** a V8 isolate, the sandbox in which workerd runs a Worker. A cold start on the Cloudflare edge creates a new isolate.
- **Durable Object (DO):** a Cloudflare object with its own state and a single thread. A DO class is a JavaScript class that `extends DurableObject` from the module `cloudflare:workers`. The WebSocket Hibernation API (`ctx.acceptWebSocket`, the handlers `webSocketMessage` and `webSocketClose`) keeps the sockets open while the DO is evicted from memory.
- **TeaVM:** an ahead-of-time compiler from Java Virtual Machine (JVM) bytecode to JavaScript and WebAssembly (<https://teavm.org/>). The repository uses 0.16.0. **JSO** (JavaScript Objects) is its interop layer between Java and JavaScript.
- **Wasm GC:** WebAssembly with garbage collection, one of the two TeaVM targets.
- **The three options:** `typescript` (hand-written TypeScript), `java-js` (Java, TeaVM JavaScript target), `java-wasmgc` (Java, TeaVM Wasm GC target). The ids follow the engine ids of [ADR 0003](0003-teavm-default-engine.md).
- **Shim:** code that sits between the Workers platform and the Java core, in JavaScript or TypeScript. In the spike it is the JavaScript file `signal/spike-teavm/worker/src/do.js` plus a worker entry in the same directory: `worker-js.js` for `java-js` or `worker-wasm.js` for `java-wasmgc`.

## Context

The online mode needs a small server for session setup ([ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md)). The web client that talks to it is TypeScript (`web/`). The project is first of all a Java demo ([ADR 0003](0003-teavm-default-engine.md)), so the plan asked whether the server can be Java too. The project owner also asked whether a Java server would be too expensive or technically impossible (the question is not stored in the repository). Section [Is Java too expensive or technically impossible?](#is-java-too-expensive-or-technically-impossible) answers it.

The plan fixed the rule before the spike ran, in its section "Signalling Worker". The full rule reads:

> Language: decided by **spike P0a**. TypeScript is the default. Java/TeaVM is chosen only if every criterion holds: it runs in workerd (JS or Wasm GC via a module import), the bundle is ≤ 1 MB, cold start ≤ 200 ms, CPU ≤ 2 ms per message (the free plan allows 10 ms), and the Durable Object class plus WebSocket API work through JSO interop without a TS shim larger than the logic. The measured numbers go into ADR 0004.

This ADR reads the rule as five criteria:

1. It runs in workerd, as JavaScript or as Wasm GC through a module import.
2. The bundle is at most 1 MB. The plan does not say whether raw or gzip size counts; every measured bundle meets the limit both ways.
3. The cold start is at most 200 ms.
4. The CPU time is at most 2 ms per message.
5. Both parts hold: (a) the Durable Object class is declared in Java and drives the WebSocket API through JSO interop; (b) any remaining shim is no larger than the logic. The plan says "TS shim"; this ADR applies the size limit to a JavaScript shim too, because TypeScript compiles to the same JavaScript. The plan gives no counting rule, so this ADR uses this one. Count lines that are neither blank nor only a comment, and leave out code that only a spike benchmark uses. The shim is every JavaScript or TypeScript line of the Worker: the DO class, the worker entry and every call of a Workers API. Such APIs are storage, alarm, the `ratelimit` binding, the TURN `fetch`, WebSocket accept and send, and attachments. JSO declarations that bind such an API count as shim too, also when they are written in Java, because they exist only for the platform. The logic is the rest of the Java code.

On the 10 ms in the plan's rule: Cloudflare's Workers limits page lists 10 ms of "CPU time per HTTP request" on Workers Free (<https://developers.cloudflare.com/workers/platform/limits/>, read on 2026-12-06). In a Durable Object, each incoming WebSocket message is an invocation of its own. For such an invocation, Cloudflare's Durable Objects limits page gives 30 s of CPU time and no separate value for the free plan (<https://developers.cloudflare.com/durable-objects/platform/limits/>, read on 2026-12-06). The limit of 2 ms per message is below both.

Origin: the online-mode plan, approved by the project owner on 2026-12-06. Rationale: the plan states none. This ADR reads the rule as follows. The client is TypeScript, and the Workers platform is a JavaScript platform. So Java has to show that it costs nothing extra before it replaces the default. Limits: the rule covers only the signalling Worker, not the browser engines.

Four readings, numbered so that later sections can name them, decide the cases that the plan leaves open:

1. A criterion that the spike did not test counts as not met.
2. Criterion 5 asks for the Durable Object class itself in Java (part a), not only for a Java core behind a JavaScript class. The plan's sentence names "the Durable Object class plus WebSocket API" as what must "work through JSO interop". In the spike, the JavaScript DO class calls the Java core through JSO exports (`@JSExport` in `Signal.java`), but it drives the WebSocket API itself, without JSO. So this ADR reads the allowed shim as glue around a Java class, not as the class itself. The plan does not say which reading it means, and the owner's message of 2026-12-06 did not address it; nobody else confirmed it. The other reading lets the shim hold the DO class. Under it, part (a) drops out: the spike's shim for `java-js` (38 lines by the counting rule of criterion 5, [Why criterion 5 fails](#why-criterion-5-fails)) is smaller than the 98 lines of Java, so `java-js` meets criterion 5 for the spike's handler. For the production server, criterion 5 would then turn on whether its shim stays no larger than its Java logic. Nobody measured that. This ADR expects the shim to grow faster than the logic (inference, same section). So `typescript` would stay on that inference instead of on a missing test. If the inference fails, Java meets all five criteria, and the owner decides by reading 4.
3. For criteria 3 and 4, measurements in workerd on the local machine count as the measurement. The plan's phase table defines spike P0a as a local spike ("miniflare locally"; miniflare is Cloudflare's local simulator for Workers, built on workerd). The local values stay far below the limits: about 14 times for criterion 3 and about 6 times for criterion 4. That the Cloudflare edge does not cost that much more is an assumption, not a measurement.
4. A pass on every criterion allows Java but does not select it. The rule says "chosen only if", a necessary condition, and "TypeScript is the default". If Java ever meets all five criteria, the owner decides between `typescript` and `java-js` against the reasons in [Decision](#decision); until then `typescript` stays.

Origin: this ADR's reading of the plan's rule, 2026-12-06. Rationale: "only if every criterion holds" puts the burden of proof on Java, so where the wording allows two readings the stricter one keeps the default; the plan asked for a local spike; and a pass removes the obstacle to Java, not the reasons for one language. Limits: a later measurement can change a verdict, and so can the owner's choice of another reading (see [When to revisit](#when-to-revisit)).

## Spike P0a

The spike built one handler in Java, `signal/spike-teavm/java/src/main/java/spike/Signal.java` (115 lines, 98 of them neither blank nor only a comment). It parses a subscribe message `{"t":"sub","tokens":[...]}` with up to 200 presence tokens, each a hex string of 16 or 32 bytes. It keeps a map from presence token to connection and limits the rate per connection with a token bucket (capacity 20, refilled at 5 per second). It answers `ok <n> <online>`, `error rate` or `error parse`. A hand-written JavaScript twin, `signal/spike-teavm/worker/src/baseline.js` (38 lines), is the control. It stands for the `typescript` option, because TypeScript compiles to the same JavaScript once the types are erased. One shared DO class in `signal/spike-teavm/worker/src/do.js` (SQLite-backed, Hibernation API) calls whichever core is loaded.

Versions: TeaVM 0.16.0, wrangler 4.166.0, workerd 1.20261119.1, Node.js 24.21.0, Java Development Kit (JDK) 25.0.3, macOS on arm64. Nothing was deployed; all numbers are from workerd on the local machine.

Correctness: according to the spike report, the five contract checks of `signal/spike-teavm/worker/bench.mjs` passed for all three options; this ADR did not rerun them. Their expected values come from the message contract of the paragraph above (the subscribe message and its three answers), as the header of `Signal.java` states it, not from the output:

- 200 tokens on a first connection give `ok 200 0`.
- The same tokens on a second connection give `ok 200 200`.
- Malformed JSON gives `error parse`.
- 201 tokens give `error parse`.
- 30 quick messages give 20 `ok` and 10 `error rate` (plus or minus 1).

### Measurements

| Criterion | Limit | `typescript` (JS twin) | `java-js` | `java-wasmgc` |
|---|---|---|---|---|
| 1. Runs in workerd | yes | yes | yes, unchanged TeaVM output | yes, only with a patched TeaVM runtime |
| 2. Bundle, raw / gzip | ≤ 1 MB | 2,134 B / 1,135 B | 18,010 B / 7,330 B | 48,821 B / 18,879 B: JS glue 17,859 B / 6,990 B plus Wasm 30,962 B / 11,889 B |
| 3. First request after a fresh start, median of 5 | ≤ 200 ms | 12.7 ms | 14.3 ms | 11.9 ms |
| 4a. CPU per message, end to end, mean per run, 2 runs | ≤ 2 ms | 0.287 and 0.295 ms | 0.325 and 0.348 ms | 0.343 and 0.338 ms |
| 4b. Pure logic, Node.js, median / p99 | none | 30.6 / 38.9 µs | 33.0 / 41.4 µs | 24.9 / 32.3 µs |
| 4c. Pure logic in workerd, mean of 200,000 calls | none | 28.7 µs | 54.8 to 55.1 µs | 45.5 µs |
| 5. (a) DO class in Java through JSO, (b) shim ≤ logic | both | not applicable | **not met**: (a) not tested; (b) holds | **not met**: (a) not tested; (b) holds |

How each row was measured:

- **Bundle:** `wrangler deploy --dry-run --minify` with the option's configuration (`wrangler.base.toml`, `wrangler.js.toml` or `wrangler.wasm.toml` in `signal/spike-teavm/worker/`), then `gzip -9` on each output file. For `java-wasmgc`, the JS glue and the `.wasm` file were gzipped separately and the sizes added. The dry run deploys nothing, but wrangler still contacts the network; `signal/spike-teavm/README.md`, step 2, gives the commands and what wrangler sends. On 2026-12-06 the author of this ADR checked the sizes against the bundles that the spike left in `signal/spike-teavm/worker/dist-*`; they match. Git ignores `signal/spike-teavm/worker/dist-*/` and `signal/spike-teavm/worker/gen/` (`signal/spike-teavm/worker/.gitignore`), so a fresh clone has neither. `signal/spike-teavm/README.md`, section "Rerun the measurements", step 1, rebuilds `signal/spike-teavm/worker/gen/`. A new dry run gives each JavaScript file 841 to 857 B more raw, because `do.js` got the spike-only `/loop` benchmark route after row 2 was measured (`signal/spike-teavm/README.md`, section "Bundle sizes of a rerun on 2026-12-06").
- **First request:** a fresh `wrangler dev` with an empty DO state per run, `curl` time of the first request; the second request took 2.7 to 4.5 ms for all options. The single values were 13.5, 10.8, 12.7, 7.5, 13.8 ms (`typescript`), 14.6, 13.0, 14.3, 7.9, 14.7 ms (`java-js`) and 16.2, 11.9, 14.1, 10.3, 10.5 ms (`java-wasmgc`). The cold start of an isolate on the Cloudflare edge was **not measured**.
- **CPU end to end:** 6,000 subscribe messages of 200 tokens over 300 WebSockets, sequential; CPU is the `ps` delta of the workerd process (10 ms resolution) divided by the messages. It is a mean over socket I/O, runtime and DO dispatch, not a median.
- **Pure logic:** row 4b is `bench-node.mjs`, 20,000 calls after 5,000 warm-up calls, timed with `process.hrtime`. The author of this ADR reran it on 2026-12-06 and got 29.7 / 41.5 µs, 32.6 / 44.4 µs and 24.0 / 35.6 µs, close to the spike. Row 4c is the `ps` delta of the workerd process, as in row 4a, over one request that makes 200,000 calls inside the DO, divided by 200,000; `signal/spike-teavm/README.md`, step 5, says what else that request does. For row 4c the spike report gives one value each for `typescript` and `java-wasmgc` and the range 54.8 to 55.1 µs for `java-js`; it does not say how many runs lie behind each value. The spike used `ps` and not `performance.now()`, because, according to the spike report, `performance.now()` in local workerd has a resolution of 1 ms; this ADR did not check that value. On the Cloudflare edge, `performance.now()` advances only after I/O (<https://developers.cloudflare.com/workers/runtime-apis/performance/>, read on 2026-12-06), so it cannot time pure compute there either.
- The numbers of rows 3, 4a and 4c come from the spike report, which is not stored. This ADR could not check them against a file. `signal/spike-teavm/README.md`, steps 4, 5 and 7, describe how to measure them again; this ADR did not rerun them.

Not measured at all: billed CPU time on the Cloudflare edge, tests through the npm package `@cloudflare/vitest-plugin` (formerly `@cloudflare/vitest-pool-workers`), several DO instances, hibernation with eviction and state loss, a full-size server, and Wasm GC on a workerd older than 1.20261119.1.

### What the numbers mean

- **Bundle:** raw, each Java JavaScript file is about 15,700 to 15,900 B larger than the twin's 2,134 B. This ADR attributes most of the difference to TeaVM runtime and JSO glue, because the handler is only 115 lines of Java (inference; the difference was not broken down). The handler uses almost no class library; a full server (collections, JSON, string formatting) pulls in more. That growth was not measured. Against the 1 MB limit, the largest bundle (`java-wasmgc`) leaves a margin of about 20 times raw and about 50 times gzip.
- **First request:** the single runs of one option spread over up to 6.8 ms (7.9 to 14.7 ms for `java-js`), while the medians differ by at most 2.4 ms. Java adds no cost visible above that spread.
- **CPU:** end to end, Java costs about 1.15 times (`java-js`) and about 1.17 times (`java-wasmgc`) the JavaScript twin. On pure compute in workerd (row 4c), `java-js` costs about twice the JavaScript twin.

### Why criterion 5 fails

The DO class must `extends DurableObject` from `cloudflare:workers` and must provide the Hibernation handlers. The spike wrote that class in JavaScript, in `signal/spike-teavm/worker/src/`. By the counting rule of criterion 5 ([Context](#context)), the shim of `java-js` has 38 lines: 34 in `do.js` and 4 in the worker entry `worker-js.js`. `do.js` has 50 lines; 3 of them are blank or only a comment, and the 13 lines of the spike-only `/loop` benchmark route (lines 9 to 21) do not count. Lines 22 to 24 answer a request without a WebSocket upgrade; in the spike only `cold.zsh` sends one. They count, because every DO `fetch` must answer such a request: the production DO does it with a status 426 (`signal/src/rendezvous.ts`, line 129). The shim of `java-wasmgc` has 47 lines, because its worker entry `worker-wasm.js` has 13. Without lines 22 to 24 the shims would have 35 and 44 lines. The Java logic has 98 lines (`Signal.java`, [Spike P0a](#spike-p0a)). So part (b) holds for the spike's handler, with or without lines 22 to 24: the shim is smaller than the logic. Part (a) is not shown: the spike did not test a DO written in Java with JSO bindings. The spike author expects that it does not work, because JSO cannot subclass a JavaScript class; this ADR did not verify that claim. By reading 1 in [Context](#context), an untested part counts as not met, so criterion 5 is not met.

The production server makes the ratio of part (b) worse, not better (inference, not measured). Besides the token map and the token bucket, it needs these platform APIs from the plan:

- `ctx.storage` for the invite mailbox, and a way to expire the mailbox after its lifetime, for example an alarm (the DO alarm API, which wakes the DO at a set time). The plan gives the mailbox 24 hours. [ADR 0006](0006-online-crypto-suite-and-threat-model.md), D9, gives it 48 hours, because the short authentication string (SAS) comparison that it requires (D15) can take hours. Before a pairing completes, each user must type the 6-digit code that the other device shows;
- the `ratelimit` binding, Cloudflare's rate-limiting API, which the Worker reaches through a binding in its wrangler configuration;
- a `fetch` to Cloudflare's TURN API with a secret;
- the WebSocket attachments, the data per socket that survives hibernation (`serializeAttachment`).

Each of these is a JavaScript API, so each one adds shim code or JSO bindings. The Java core meanwhile stays a set of maps and a JSON parser.

### What `java-wasmgc` needs in addition

The Wasm GC target ran in workerd only after three changes:

1. TeaVM's runtime `signal/spike-teavm/worker/gen/signal-java.wasm-runtime.js` (generated, see `signal/spike-teavm/README.md`, section "Rerun the measurements", step 1) contains 11 `new Function(...)` calls in its JSO glue. workerd refuses them with `EvalError: Code generation from strings disallowed for this context`. The spike replaced them with closures. The author of this ADR counted 11 in the generated runtime and 0 in the derived `signal/spike-teavm/worker/gen/runtime-noeval.js`. According to the spike report, TeaVM 0.17.1 (released 2026-12-04) still contains 11; this ADR did not check it.
2. The stock loader `TeaVM.wasmGC.load(url)` compiles bytes, which workerd forbids. The spike passes an imported `WebAssembly.Module` instead.
3. Module start still calls `createFunction1('str', 'return str;')`, which is string code generation too. The spike allows exactly that body. Any other Java code that makes JSO build a function from a string fails the same way. The failure shows only at run time.

The patch is `signal/spike-teavm/worker/make-noeval-runtime.mjs`, 35 lines of string surgery on anchors in TeaVM's minified runtime. It throws when an anchor is missing, so a TeaVM upgrade breaks the build loudly. But every upgrade means repairing code that this project would own.

## Options compared

| Aspect | `typescript` | `java-js` | `java-wasmgc` |
|---|---|---|---|
| Effort | One source language. Message types can be shared with the client code in `web/` | Java core plus a JavaScript shim for the DO and every platform API; message types written twice (Java on the server, TypeScript in the client) | As `java-js`, plus the custom loader and the owned runtime patch |
| Bundle (gzip, the spike's handler) | 1,135 B | 7,330 B | 18,879 B |
| Cold start (local) | no difference visible above the spread of single runs (up to 6.8 ms) | no difference visible | no difference visible |
| CPU per message | reference | about 1.15 times end to end; on pure logic about 2 times in workerd (row 4c) and about 1.08 times in Node.js (row 4b) | about 1.17 times end to end; on pure logic about 1.6 times in workerd and about 0.8 times in Node.js |
| Build | wrangler bundles the sources | Gradle TeaVM task, then wrangler | Gradle TeaVM task, runtime patch, then wrangler |
| Supply chain | npm only: `wrangler`, `@cloudflare/vitest-plugin`, `@cloudflare/workers-types`, `vitest`, `typescript`, `@types/node` (`signal/package.json` on 2026-12-06); 14-day cooldown through `.npmrc` | the same npm packages (wrangler still bundles and runs the shim) plus the TeaVM Gradle plugin and class library; Gradle has no cooldown, only checksums ([supply chain](../supply-chain.md)) | as `java-js`, plus derived runtime code that no upstream reviews |
| Tests | Vitest inside workerd through `@cloudflare/vitest-plugin`. Its old name is `@cloudflare/vitest-pool-workers`; npm marks the old package deprecated with "has been renamed to @cloudflare/vitest-plugin" (`npm view`, 2026-12-06, quoted in `signal/README.md`) | JUnit on the JVM for the core, which does not prove the TeaVM output; integration tests of the compiled bundle in workerd as for `typescript`; coverage split over two languages | as `java-js` |
| Upgrade risk | wrangler and workerd | plus TeaVM releases | plus repairing the runtime patch on each TeaVM release |

## Decision

> In the context of the signalling Worker for the opt-in online mode, whose client is TypeScript and whose platform is a JavaScript runtime,
> facing a Java option that runs and is fast enough but still needs a JavaScript shim for the Durable Object,
>
> we decided for `typescript`,
> and against `java-js` and `java-wasmgc`,
>
> to achieve one language and one test runner (Vitest) for the server and its client, so that message types can be shared with `web/`,
> accepting that the server does not demonstrate Java, although the project is a Java demo.

`java-js` meets criteria 1 to 4 and part (b) of criterion 5; part (a) is untested, so criterion 5 is not met. `java-wasmgc` meets criteria 1 to 4 only with a patched runtime and fails criterion 5 for the same reason. Under this ADR's reading of criterion 5, the plan's rule therefore selects `typescript`. Under the other reading of criterion 5, which reading 2 in [Context](#context) describes, `typescript` stays through the inference that the production shim outgrows the Java logic; if that inference fails, it stays until the owner chooses by reading 4. The [signal Worker spec](../plans/2026-12-06-signal-worker.spec.md) puts the shared message types into `signal/src/protocol.ts`, which `web/` imports from phase P4 on.

### Origin of the two answers

This ADR left two questions to the project owner: whether the server should be Java because the project is a Java demo, and whether the spike sources stay as evidence. On 2026-12-06 the owner answered the open questions of ADRs 0004 to 0006 in one message. The message is not stored in the repository, and it named neither question of this ADR. The table "Owner decisions this ADR builds on" of [ADR 0007](0007-online-consent-and-privacy-notice.md#owner-decisions-this-adr-builds-on) records its decisions; ADR 0007 itself is still proposed, but its table records answers that the owner has already given. Decision 6 (row 6 of that table) says: for every open question that the message did not decide, make a good guess and test it in the first versions. Both questions of this ADR fall under decision 6. The answers: the server stays TypeScript, as the plan's rule selects under this ADR's readings ([Context](#context)), and the spike sources stay as evidence. Both carry the label "decided by delegation 2026-12-06, revisit after the first tests". The delegated answer covers the Java-demo question only; the readings in Context are this ADR's own, and the owner can choose another one ([When to revisit](#when-to-revisit)). Rows 6a to 6g of ADR 0007's table list other guesses under decision 6, not these two, so outside this ADR no table records them. The owner can reopen either answer.

## Consequences

- `signal/` is a TypeScript package with its own `package.json`, lock file and `.npmrc` (`min-release-age=14`, `ignore-scripts=true`). On 2026-12-06 the supply-chain policy does not list it yet: the table "What the policy covers" in [supply chain](../supply-chain.md) names `.npmrc` files only for `web/`, `app/` and the repository root, and Dependabot (`.github/dependabot.yml`) covers npm only in `/web` and `/app`. That gap exists for every option, because each one needs wrangler. The next change of any file under `signal/`, `signal/spike-teavm/` included, closes the gap: whoever makes it adds `signal/` to the table and to Dependabot, with the same 14-day cooldown as `/web`. The spike directory `signal/spike-teavm/worker/` has its own `.npmrc`, `package.json` and lock file with wrangler 4.166.0. In the same change, the same person adds a table row for that `.npmrc`, because it applies the policy. The spike directory gets no Dependabot entry: its pinned versions are part of the evidence of this ADR, and it is never deployed. This exemption follows from the second delegated answer (the spike stays as evidence, [Origin of the two answers](#origin-of-the-two-answers)); if the owner reopens that answer, the exemption is reopened with it.
- The spike in `signal/spike-teavm/` has done its job and stays in the repository as the evidence of this ADR (decided by delegation 2026-12-06, revisit after the first tests; see Status and [Terms](#terms), "The first tests"). Product code does not use it.
- The CPU and size margins hold for TypeScript at least as well as for Java. Criteria 2 to 4 therefore likely need no further work for P3. This is an inference. The margins are about 20 to 50 times for the bundle and about 6 times for the CPU per message. But they come from the spike's handler, and a full-size server was not measured. The cold start and the billed CPU on the Cloudflare edge stay unmeasured for every option.

### Is Java too expensive or technically impossible?

**Cost: not too expensive in money, more expensive in effort.** On the free plan the language does not change the bill. The number of requests is the same. The measured CPU per message is 0.34 ms end to end on the local machine. That is far below the plan's limit of 2 ms and the 10 ms per HTTP request of Workers Free. For each WebSocket message in a Durable Object, Cloudflare allows 30 s ([Context](#context)). The extra cost is development and maintenance time:

- a second build step;
- a JavaScript shim in any case;
- message types in two languages;
- two test setups;
- for `java-wasmgc`, an owned patch of TeaVM's runtime.

The spike did not measure this time, so this ADR gives no number of hours.

**Feasibility: possible for the handler logic, not shown for the Durable Object.** `java-js` ran in workerd without any change. `java-wasmgc` ran only with the three changes above, so it is possible but fragile. In both targets the DO class stayed JavaScript; a pure-Java DO through JSO was not tried, so this part stays JavaScript until someone shows otherwise. Nothing was tested on the Cloudflare edge, for Java or for TypeScript.

## Alternatives

1. **`java-js`: Java core, compiled by TeaVM to JavaScript, behind a JavaScript DO shim.** Rejected under the plan's rule as this ADR reads it: criterion 5 is not met. Among the Java options it is the clean one. It needs no patching, and its bundle is 7,330 B gzip. End to end it costs about 1.15 times the CPU of hand-written JavaScript. If the owner wants the server as part of the Java demo, choose this option. Then accept the costs in [Options compared](#options-compared).
2. **`java-wasmgc`: Java core, compiled to Wasm GC, behind the same shim.** Rejected: criterion 5 is not met. The target also runs only with a derived TeaVM runtime that breaks the build on upgrades. Its measured advantages are on pure logic only: 24.9 against 33.0 µs in Node.js, and 45.5 against 54.8 to 55.1 µs in workerd. End to end they vanish. Its CPU per message equals that of `java-js` (0.343 and 0.338 ms against 0.325 and 0.348 ms), and its lower median first request (11.9 against 14.3 ms) lies within the spread of single runs. These advantages do not outweigh the owned runtime patch. Its gzip size is 2.6 times that of `java-js`.

## When to revisit

- The owner decides that the server should demonstrate Java: at any time, or when the owner reviews the two answers decided by delegation ([Origin of the two answers](#origin-of-the-two-answers)) after the first tests ([Terms](#terms)). Then switch to `java-js`, not `java-wasmgc`.
- The owner chooses the other reading of criterion 5, which lets the shim hold the DO class ([Context](#context)). Then count the shim and the Java logic that the production server needs, by the counting rule of criterion 5, and apply part (b) to the result. A count from `signal/src/` is only an estimate. That directory holds only TypeScript. So the count sorts its lines into those that would stay JavaScript under `java-js` (shim) and those that would become Java (logic). A line that calls a Workers API counts as shim, also when it computes a value for that call, because the counting rule counts every call of a Workers API as shim. A Java version of the logic need not have the same number of lines. In the spike, the Java handler has 98 lines and its JavaScript twin 37, both by the counting rule of criterion 5. So Java needed about 2.6 times as many. That ratio comes from one handler only; that it holds for the production server is an inference. Whoever counts applies the bounds below and reports the counts to the owner. If the shim is no larger than the TypeScript logic, part (b) holds, because the Java logic is expected to be at least as long as the TypeScript logic. If the shim is larger than 3 times the TypeScript logic, part (b) fails. Between these bounds, a spike writes the logic in Java and counts again. The bound of 3 is this ADR's choice: it lies above the one ratio measured. If part (b) holds, all five criteria hold, and the owner decides by reading 4 in [Context](#context).
- Someone shows a DO class declared in Java through JSO that runs in workerd, with the current TeaVM or a later one. That the current JSO cannot subclass a JavaScript class such as `DurableObject` is only the spike author's expectation ([Why criterion 5 fails](#why-criterion-5-fails)). Then measure criteria 1 to 5 again with the Java DO class: part (a) on that class, part (b) on the shim that the production server needs, counted as in the previous item. If all five criteria hold, the owner decides by reading 4 in [Context](#context).
- The server must run Java code that already exists and has no TypeScript counterpart. The plan has no such case: the peers validate moves with the game rules of the browser client (`GameController.play()` in `web/src/game/game.ts`), and the server never sees moves ([Terms](#terms), "Signalling Worker").

## References

- Spike P0a: `signal/spike-teavm/README.md`, `signal/spike-teavm/java/src/main/java/spike/Signal.java`, `signal/spike-teavm/worker/src/do.js`, `signal/spike-teavm/worker/make-noeval-runtime.mjs`, benchmark scripts `bench.mjs`, `bench-node.mjs`, `loop.mjs`, `cold.zsh` in `signal/spike-teavm/worker/`.
- [ADR 0003](0003-teavm-default-engine.md): why the browser engine is Java and the project is a Java demo.
- [ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md): where the signalling server runs.
- [ADR 0006](0006-online-crypto-suite-and-threat-model.md): pairing, D9 (mailbox lifetime) and D15 (required code comparison).
- [ADR 0007](0007-online-consent-and-privacy-notice.md): the record of the owner decisions of 2026-12-06 and the definition of the first tests.
- [Signal Worker spec](../plans/2026-12-06-signal-worker.spec.md): the P3 spec derived from the plan.
- [Supply chain](../supply-chain.md): npm cooldown, Gradle verification.
- TeaVM: <https://teavm.org/>. Cloudflare Durable Objects and the WebSocket Hibernation API: <https://developers.cloudflare.com/durable-objects/>. Cloudflare limits and timers: the three pages cited in [Context](#context) and [Measurements](#measurements), read on 2026-12-06.
