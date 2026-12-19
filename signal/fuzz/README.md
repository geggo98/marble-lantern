# Fuzzing the pure code of the signalling Worker

TL;DR: `fuzz/run.sh <target> [seconds] [seed]` fuzzes the code that parses outsider bytes, in Node, outside workerd. The committed corpus runs on every commit through `test/pure/fuzz-regression.test.ts`.

Tool: Jazzer.js 4.0.0 (`@jazzer.js/core`, libFuzzer), Node 24. It is an exact-pinned dev dependency.

## Commands

```zsh
cd signal
npm ci
fuzz/build.sh                      # bundles src/protocol.ts, ip.ts, limits.ts, turn.ts into fuzz/.build
fuzz/run.sh parseRaw 90 1          # target, seconds, random seed
FUZZ_MAX_LEN=70000 fuzz/run.sh parseRaw 90 1   # frames above 21,846 base64url characters
fuzz/coverage.sh parseRaw fuzz/corpus/parseRaw # replay once under Istanbul coverage
+errlog -- fuzz/run.sh turn 90 1   # long runs: stderr to a file
```

Targets (`fuzz/targets.cjs`): `parseRaw`, `parseStructured` (field-aware input), `b64`, `ip`, `bucket`, `turn`. Each run starts in `fuzz/work/<target>-<seed>/` (ignored by git) with `fuzz/seeds/<target>` and `fuzz/corpus/<target>` as starting corpus. A finding lands in `fuzz/work/<target>-<seed>/crashes/`.

## Oracles (`fuzz/oracles.cjs`)

| Target | Checked besides "does not throw" | Source of the expected value |
|---|---|---|
| `parseRaw`, `parseStructured` | accepted or refused as the spec says, with the error code; exact key set; id range; blob and token caps; every client type of the spec, `room.open` and `app` included since commit `9410d3d` of 2026-12-16 (an `app` frame carries no id, and its refusal echoes none); parse, serialise, parse again gives the same message; `Object.prototype` unchanged; under 250 ms per input | spec, "Field formats" and "Client to server"; Node `Buffer` for base64url |
| `b64` | `b64urlDecode`, `b64urlEncode`, `isB16`, `isB32` agree with `Buffer` (RFC 4648 section 3.5); encode of decode is the identity | RFC 4648; Node `Buffer` |
| `ip` | result equals the reference (v4 as is, mapped v6 as v4, other v6 as first 64 bits); idempotent on v4 | spec, "Terms: Normalised IP"; Node `URL` parser |
| `bucket` | accepted frames never exceed capacity + refill x elapsed; `retryAfterSeconds` is an integer of at least 1 and a take succeeds after it | spec, "Rate limits" |
| `turn` | the provider request is the constant request; the cleaned answer equals the reference; no call without both secrets | spec, "TURN credentials"; W3C `RTCIceServer` |

## Corpus

`fuzz/corpus/` holds the merged corpus of two random seeds (162 files, 10,437 bytes). `fuzz/seeds/` holds hand-made valid examples (`node fuzz/gen-seeds.cjs` writes them). `fuzz/dict/protocol.dict` holds the protocol constants. The seeds, the dictionary and the type list of the targets name `room.open` and `app` since commit `9410d3d`; the committed corpus was not merged again then, so its count above is that of the earlier merge. To merge a new run into the corpus:

```zsh
cd fuzz/work && ../../node_modules/.bin/jazzer ../targets.cjs -f parseRaw --sync --includes=.build/ --excludes=node_modules --excludes=oracles \
  $PWD/../corpus/parseRaw $PWD/parseRaw-1/corpus $PWD/parseRaw-2/corpus -- -merge=1
```

Never commit `fuzz/work/`, `crashes/` or coverage output. A finding is shrunk to a minimal input and becomes a case in `test/pure/fuzz-regression.test.ts` with its `Oracle:` and `Contribution:` lines.

## Blockers removed in the harness (none in `src`)

- A blob above 16,384 bytes and 200 tokens are too long for a mutator to build: `parseStructured` builds them from field values (tokens repeat one value).
- The 65,536-character limit of the provider answer and the missing secrets: `turn` pads the answer and drops a secret on some inputs.
- The default arguments of `TokenBucket`: `bucket` uses them when the first two bytes are 0.
- A refill rate that is no whole number makes `retryAfter` exceed 1 s: `bucket` uses rates of 0.25 to 10.

## Facts and limits

- Coverage is measured on the esbuild bundle (`fuzz/.build`), not on the TypeScript files. The bundle adds about 5 branches per file (module helpers, export annotation); they are not counted as gaps.
- Observation F1: `normaliseIp` reads leading zeros of an IPv4 address as decimal (`010.1.1.1` and `10.1.1.1` give one key); the WHATWG URL parser reads them as octal. The spec says "An IPv4 address stays as it is". Cloudflare does not send such addresses, so this has no effect on the Worker; the owner decides whether the spec or the code changes. The `ip` oracle follows the code here.
- Not fuzzed: `rendezvous.ts` and `index.ts` (they need workerd; see `test/workers/`).
