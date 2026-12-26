# Supply-chain policy

TL;DR: no dependency is installed or proposed until its release is 14 days old, and dependency install scripts do not run. The rules live in files of this repository, so they hold for every developer and for CI, not only for one person's global setup.

Origin: the project owner's global setup already sets `min-release-age=14` and `ignore-scripts=true` in `~/.npmrc` and `exclude-newer = "14 days"` in `~/.config/uv/uv.toml`. The project adopts the same values (request of 2026-11-19). Rationale: a hijacked or broken release is usually found and pulled within days, so a waiting period removes most of the exposure; install scripts are the usual way a hijacked npm package runs code on install.

## What the policy covers

| Area | Rule | Where it is set |
|---|---|---|
| npm in `web/`, `app/`, `signal/`, `signal/spike-teavm/worker/`, `test/fault-injection/controller/` and the repository root | `min-release-age=14` (days) and `ignore-scripts=true` | `.npmrc` in each of the six directories |
| npm versions | Every version in `package.json` is exact (no `^`, `~`, `latest`); `package-lock.json` is committed | `web/package.json`, `app/package.json`, `signal/package.json`, `signal/spike-teavm/worker/package.json`, `test/fault-injection/controller/package.json` |
| uv scripts | Each script with a PEP 723 header has `exclude-newer = "2026-11-01T00:00:00Z"` under `[tool.uv]` and a lock file next to it (`<script>.lock`, from `uv lock --script`) | `scripts/offline/pack-tables.py`, `scripts/cloud/spot-retry.py`, `cpp/scripts/book-nn.py`, `book-aws.py`, `bench-nn-mac.py` |
| Dependabot | `cooldown.default-days: 14` for GitHub Actions, npm `/web`, npm `/app` and npm `/signal`; no entry for `signal/spike-teavm/worker/`, whose pinned versions are the evidence of ADR 0004 and which is never deployed; no entry for `test/fault-injection/controller/` either, so its one dev dependency `@playwright/test` is updated by hand | `.github/dependabot.yml` |
| GitHub Actions | Pinned to a commit SHA with a `# vX.Y.Z` comment | `.github/workflows/*.yml` |
| Docker images of the fault-injection suite | Every base image and service image is pinned by digest; npm in the images runs as `npm ci --ignore-scripts`; no Dependabot entry, so the digests are updated by hand | `test/fault-injection/Dockerfile`, `test/fault-injection/compose.yaml` |

The rows name `signal/` since 2026-12-09 (decided by delegation 2026-12-09, revisit after the first tests; finding R3-4 of [the abuse argument](online-abuse-and-client-security-argument.md)). The Dependabot entry for `/signal` exists since commit `fed2a73`, and the test `web/tooling/dependabot-signal.test.ts` guards it. The rows name `test/fault-injection/` since 2026-12-15: the fault-injection suite of the online mode added the directory `test/fault-injection/controller/` with its own `.npmrc`, `package.json` and lock file, and images pinned by digest ([its README](../test/fault-injection/README.md), section "Rules of this directory"). The other new packages of the online mode (the three `@noble` packages `curves`, `hashes` and `post-quantum` as runtime dependencies; `fake-indexeddb`, `uqr` and `@axe-core/playwright` 4.14.1 as dev dependencies) live in `web/package.json`, which the rows already cover. `@axe-core/playwright` came with the automated accessibility scan of the online screens (commit `1fdef71`, criterion 59 of the [UI spec](plans/2026-12-15-online-ui.spec.md)) and brings `axe-core` 4.14.1 into `web/package-lock.json`; both are licensed MPL-2.0 and run only in tests, never in a build. Since commit `be5c0a6` of 2026-12-18, the Vitest file `web/src/online/ui/a11y.three.test.tsx` imports `axe-core` directly, although only `@axe-core/playwright` declares it. A version of `@axe-core/playwright` that drops or replaces `axe-core` would break that test. Declaring `axe-core` with an exact version in `web/package.json` would end the dependence on the transitive range; this is an open point of the writer review of 2026-12-18.

| Package | Version | Kind | Licence | Released | Known vulnerabilities |
|---|---|---|---|---|---|
| `@axe-core/playwright` | 4.14.1, exact | dev dependency in `web/` | MPL-2.0 | 2026-11-24 | none in OSV on 2026-12-17; the build of 2026-12-16 reported the same |
| `axe-core` | 4.14.1, locked (`~4.14.1` in the range of `@axe-core/playwright`) | transitive dev dependency | MPL-2.0 | 2026-11-16 | none in OSV on 2026-12-17; the build of 2026-12-16 reported the same |

The release dates and licences come from `npm view <package> time` and `npm view <package>@4.14.1 license`, the vulnerability state from a query of `https://api.osv.dev/v1/query` for each package and version, which answered `{}`; both read on 2026-12-17. Both versions were more than 14 days old when commit `1fdef71` added them on 2026-12-16, so `min-release-age=14` let them in. The scan was decided by delegation on 2026-12-16 (UI spec, open question 8).

Limits:

- `min-release-age` needs npm 11.10 or newer. The devenv Node (24) ships npm 11.19.0 and honors it (`npm config get min-release-age` prints `14`). An older npm ignores the key silently, so do not run the project with an npm from outside devenv.
- `min-release-age` is relative, so it moves with the calendar. The uv `exclude-newer` date is absolute, because `uv lock --script` needs a fixed value. Move the date forward when a script's dependencies change; keep it at least 14 days in the past.
- Dependabot's cooldown delays version updates only. Security updates (alerts) are opened at once; that is intended.
- `ignore-scripts=true` can break a package that needs its install script (native builds). No such package is in use today. If one is added, run its script by hand and write down why here.

## What the policy does not cover

- **Gradle dependencies.** There is no cooldown. The checksums in `gradle/verification-metadata.xml` protect integrity only: a changed artifact fails the build, but a freshly published version that is entered into the file is accepted. See [Gradle: verification metadata, mirror, retries and cache](#gradle-verification-metadata-mirror-retries-and-cache).
- **devenv and Nix inputs.** `devenv.lock` pins them. They change only on a manual `devenv update`; no age check applies.
- **The Vaadin Gradle plugin.** `app/` is built by the Vaadin plugin, which runs npm itself (and downloads its own Node.js when none fits). It starts npm inside `app/`, so npm reads `app/.npmrc`. Whether the Node.js it downloads ships an npm that knows `min-release-age` depends on that Node.js version. Where it does not, the lock file (exact versions with integrity hashes) is still what gets installed, but the age rule is not checked. CI does not run the Hilla production build (see [Continuous integration](web-ui.md#continuous-integration)).
- **Transitive npm packages** are covered by `min-release-age` at the time the lock file is written, not when it is installed: `npm ci` installs the locked versions whatever their age.

## Overrides for security fixes

A transitive dependency with a security alert is fixed with an `overrides` entry in `package.json` (exact version) and `npm install --package-lock-only --ignore-scripts`. The target version must be at least 14 days old; if the fix is younger, either wait or record an explicit exception here with the release date and the reason.

- **Origin:** written with this policy on 2026-11-19 (commit `876b423`), together with the first override below. Who asked for the override mechanism itself is not recorded; the 14-day age is the owner's request of 2026-11-19 at the top of this document.
- **Rationale:** an override replaces one transitive version without waiting for the parent package, and the exact version keeps the lock file reproducible. The age rule applies to a fix as to any other release, because a hijacked release can also pose as a fix.
- **Limits:** the rule covers npm in the directories of [What the policy covers](#what-the-policy-covers). In `app/`, the Vaadin Gradle plugin keeps only flat entries (last paragraph of this section). An override that a parent package's range already allows is still written as an override, so that the fixed version is visible in `package.json`.

First override: `app/package.json` has `"nanoid@5.0.9": "5.1.16"`. `@vaadin/hilla-react-signals` pins nanoid 5.0.9 exactly; the key replaces only that version. Version 5.1.16 (released 2026-06-24) is the highest fixed version of the three Dependabot alerts that were open on 2026-11-19 (fixed in 5.1.6, 5.1.11 and 5.1.16). The key is version-qualified because `postcss` uses nanoid 3.x, which is not affected and is CommonJS; a plain `"nanoid"` key would force it to 5.x too. Remove the override when Hilla ships a fixed nanoid itself.

Second override: `signal/package.json` has `"ws": "8.23.0"`. `ws` comes in through miniflare, under `wrangler` and `@cloudflare/vitest-plugin`, all dev dependencies for local runs and tests; `npm audit` reported versions 8.0.0 to 8.22.2 under GHSA-37g9-w4hg-h9qr on 2026-12-06 (`signal/README.md`, section "Measured and not measured"). Whether 8.23.0 was at least 14 days old when the override was written was not recorded; check it before the next change of the override. Remove the override when miniflare ships a fixed `ws` itself.

Third and fourth override, of 2026-12-19: `app/package.json` has `"dompurify@3.4.17": "3.5.0"` and `"ws@6.2.6": "6.2.7"`. Both fix Dependabot alerts on `main`; the table in [Dependabot fixes of 2026-12-19](#dependabot-fixes-of-2026-12-19) gives the alerts and release dates. The parents allow the fixed versions by range (`@vaadin/markdown` asks for `^3.4.17`, `atmosphere.js` for `^6.1.0`), so `npm update` would also have fixed them; the fix follows the rule of this section, which asks for an override. Remove each override when its parent requires a fixed version itself. At the platform update to Vaadin 25.3.7 (commit `7717e8b`), neither parent did: `@vaadin/markdown` 25.3.7 still asks for `dompurify` `^3.4.17`, and `atmosphere.js` 3.1.3 for `ws` `^6.1.0` (read from `app/package-lock.json` on 2026-12-19). Both overrides stay; check them again at the next Vaadin platform update.

The Vaadin Gradle plugin rewrites the `overrides` block of `app/package.json` (task `vaadinBuildFrontend`). It keeps flat `"name": "version"` entries, including the `name@version` form, and drops nested objects such as `"pkg": { "nanoid": "…" }` (measured 2026-11-19). Use only flat entries there. After any change, run `./gradlew --no-build-cache :app:vaadinBuildFrontend` and check that `git diff app/package.json` still shows the override.

### Dependabot fixes of 2026-12-19

On 2026-12-19 GitHub reported 8 open Dependabot alerts on `main`, 4 of them critical. The local branch `fix/dependabot-alerts`, on top of `main` at `d6ae7b3`, fixes all 8: 7 in commits `ddfe1de` and `fe0ce6a`, and the eighth, on `@vaadin/icon`, with the Vaadin platform update in commits `da87633` and `7717e8b`. The branch reached `feat/online-mode` in two merges of the same day: merge commit `79ae077` brought the first two commits (together with `main`), merge commit `095cf2c` the platform update. GitHub closes an alert only when the fix reaches `main`, so after the second merge `gh api` still listed all 8 alerts as open. The fixes reached `main` on 2026-12-25, with `feat/online-mode`.

| Package | Where | Before | After | Released | Alerts | Severity | Mechanism |
|---|---|---|---|---|---|---|---|
| `vite` | dev dependency in `web/` and `app/` | 8.3.5 | 8.3.7 | 2026-11-09 | 4 alerts of one GitHub security advisory (GHSA), GHSA-p4f5-76q4-ffq7 (code execution through the dev server; first fixed version 8.3.7), one each for `package.json` and `package-lock.json` in `web/` and in `app/` | 4 critical | exact version in `package.json` |
| `dompurify` | transitive in `app/`, through `@vaadin/markdown` | 3.4.17 | 3.5.0 | 2026-11-22 | 2 alerts: GHSA-qm7q-q8h9-jg8q (first fixed version 3.4.18) and GHSA-hrxw-jjj6-2g2j (first fixed version 3.5.0) | 1 medium, 1 high | override `"dompurify@3.4.17": "3.5.0"` |
| `ws` | transitive in `app/`, through `atmosphere.js` | 6.2.6 | 6.2.7 | 2026-11-12 | 1 alert: GHSA-37g9-w4hg-h9qr (first fixed version 6.2.7) | 1 high | override `"ws@6.2.6": "6.2.7"` |
| `@vaadin/icon` and the other `@vaadin/*` packages of the platform | dependency in `app/` | 25.3.5 | 25.3.7 | 2026-11-19 (npm); the platform `com.vaadin:vaadin-bom` 25.3.7: 2026-11-27 (Maven Central) | 1 alert: GHSA-4j9p-q6f9-vmwg (first fixed version 25.3.6) | 1 low | Vaadin platform update, see below |
| `semver` | transitive dev dependency in `app/`, through `@babel/core` | 6.3.1 | 6.3.2 | 2026-11-02 | no Dependabot alert; `npm audit` reported GHSA-rfgr-cjwv-66j6 | 1 moderate | lock file |
| `vite`, `vite-plugin-checker`, `@vitejs/plugin-react`, `@rolldown/plugin-babel`, `@babel/core`, `@babel/types`, `rollup-plugin-visualizer`, `react-router` | dependencies in `app/` whose versions the Vaadin plugin writes | 8.3.7, 0.14.5, 6.1.2, 0.2.4, 7.29.7, 7.29.11, 7.1.1, 8.5.1 | 8.3.8, 1.1.0, 6.3.0, 0.3.1, 7.29.13, 7.29.15, 7.1.3, 8.5.2 | from 2026-11-04 to 2026-11-24 | none | — | Vaadin platform update |
| `rolldown` and its 16 platform packages | transitive in `web/` and `app/`, through `vite` | 1.2.16 | 1.2.19 | 2026-11-11 | none; `vite` 8.3.7 asks for `~1.2.18` | — | lock file |
| `@emnapi/core` 2.0.0-beta.2, `@emnapi/runtime`, `@emnapi/wasi-threads` 2.2.0, `@napi-rs/wasm-runtime` 1.2.6, `@tybys/wasm-util` 0.10.5, `tslib` 2.9.1, `@rolldown/binding-wasm32-wasi` 1.2.19 | new optional packages in `web/` and `app/`, through `rolldown` 1.2.19 | absent | as listed | each more than 14 days before 2026-12-19 | none | — | lock file |

The alerts, their severities and first fixed versions come from the Dependabot alerts of the repository, read with `gh api` on 2026-12-19; the npm release dates from `npm view <package> time`, the date of `vaadin-bom` from the `Last-Modified` header of its POM on Maven Central (`repo1.maven.org`), both read the same day. The 8 alerts are the 4 of `vite`, the 2 of `dompurify`, the 1 of `ws` and the 1 of `@vaadin/icon`.

Each chosen version is the smallest change that closes every alert of its package: for `vite` and `ws` the first fixed version, for `dompurify` the higher of its two first fixed versions. Each was older than 14 days. A query of `https://api.osv.dev/v1/query` reported no vulnerability for any of the three new versions on 2026-12-19. Newer versions were skipped on purpose, because they fix no further alert and would only add change: `vite` 8.3.8 (released 2026-11-11) and `dompurify` 3.5.1 (2026-12-02), both older than 14 days on 2026-12-19. `ws` 6.2.8 (2026-12-09) and 6.2.9 (2026-12-18) were younger than 14 days and fix no alert of the table either. In commit `fe0ce6a`, the Vaadin plugin kept the `vite` pin and both overrides; `vaadinBuildFrontend` changed only the `vaadin.hash` in `app/package.json`. The `vaadin.dependencies` block there still named `vite` 8.3.5 at that commit; the plugin did not rewrite it. After commit `fe0ce6a`, `npm audit` reported 0 vulnerabilities in `web/` and 6 in `app/`: 5 low items for `@vaadin/icon` and the packages that depend on it, and 1 moderate item for `semver`.

**The Vaadin platform update.** The alert on `@vaadin/icon` needed a platform update, not an override: `app/package.json` pins every `@vaadin/*` package to the platform version, and the Vaadin Gradle plugin writes these pins from `app/build.gradle.kts`, so a single override would conflict with the pins or be reset. Commit `7717e8b` raises the plugin `com.vaadin` and the bill of materials `vaadin-bom` in `app/build.gradle.kts` from 25.3.5 to 25.3.7. The plugin then wrote the 25.3.7 pins and the versions of its own development tools (the table row that starts with `vite`, `vite-plugin-checker`) into `app/package.json`, and the regenerated lock file brought `semver` 6.3.2 without an override. Commit `da87633` regenerates `gradle/verification-metadata.xml` for the new artifacts (`scripts/gradle-verification-update.zsh`) and drops the 25.3.5 entries. 25.3.7 was the newest platform version older than 14 days on 2026-12-19: `vaadin-bom` 25.3.7 appeared on Maven Central on 2026-11-27, 25.3.8 on 2026-12-08. The commits do not record why the first fixed version 25.3.6 was not chosen instead.

The update has two effects outside the alert:

- `vite` differs between the two npm projects: 8.3.8 in `app/`, where the plugin sets it, and 8.3.7 in `web/`. Both versions contain the fix of GHSA-p4f5-76q4-ffq7.
- `vaadin-bom` 25.3.7 manages Spring Boot 4.1.3, and Gradle resolves the conflict with the declared `spring-boot-dependencies` 4.1.2 to the higher version. The app therefore runs with `spring-boot` 4.1.3 (released 2026-11-19), measured with `./gradlew :app:dependencyInsight --dependency org.springframework.boot:spring-boot --configuration runtimeClasspath` on 2026-12-19. The Spring Boot Gradle plugin and the declared bill of materials stay at 4.1.2.

After merge commit `095cf2c`, `npm audit` reported 0 vulnerabilities in `web/` and in `app/` (2026-12-19). Open items:

- **The alerts on GitHub: done.** The fixes reached `main` on 2026-12-25 through the merge of `feat/online-mode`. On 2026-12-26 `gh api` listed 13 alerts of the repository, all of them fixed.
- **The Hilla production build** of `app/` (`./gradlew --no-build-cache :app:vaadinBuildFrontend`) fails, so the Hilla bundle with the new versions is not tested. After commit `fe0ce6a` it failed with 24 TypeScript errors from `vite-plugin-checker` in `web/src/`, the same 24 as on `main` at `d6ae7b3`. On `feat/online-mode` at `095cf2c` it failed on 2026-12-19 with 194 TypeScript errors in `web/src/`; 158 of them are TS5097, an import path that ends in `.ts`. Whether the platform update changed the count was not measured; CI does not run this build.

## Gradle: verification metadata, mirror, retries and cache

TL;DR: every Gradle dependency of the root build and of `build-logic` is checked against a SHA-256 checksum in `gradle/verification-metadata.xml`, whichever repository served it. In CI, Gradle resolves from a public mirror of Maven Central first whenever a probe shows that the mirror is healthy, and from Maven Central only as a fallback; a full build then sent 0 requests to Maven Central. If the mirror fails in the middle of a build, a wrapper script reruns the command once against Maven Central. Downloads throttled with HTTP 429 are tried up to 8 times (7 retries), and CI caches the downloaded dependencies between runs. All facts in this section were measured or checked on 2026-11-19 unless marked otherwise.

Terms:

- **Dependency verification:** Gradle compares the checksum of every downloaded artifact (jar, pom, module file) with the value in `gradle/verification-metadata.xml` and fails the build on a mismatch or on an artifact the file does not list.
- **Included build:** a separate Gradle build that the root build pulls in with `includeBuild`. Here that is `build-logic/`, which holds the shared build conventions (convention plugins).
- **Buildscript classpath:** the dependencies a build needs to run its own build scripts and plugins, as opposed to the dependencies of the code it compiles. For `build-logic` that is, for example, the `kotlin-dsl` plugin and `kotlin-stdlib` 2.4.10.
- **HTTP 429:** "Too Many Requests", the status a server returns when it throttles a client.
- **Gradle plugin portal:** `plugins.gradle.org`, the repository from which Gradle resolves plugins by default.
- **Plugin marker:** a small module named `<plugin id>.gradle.plugin` that maps a plugin id (as written in a `plugins { id(...) }` block) to the module that contains the plugin.
- **Init script:** a Gradle script in `$GRADLE_USER_HOME/init.d/` that Gradle runs before every build on that machine. It can change repositories without a change to the build files.

### Dependency verification

| Item | Value |
|---|---|
| File | `gradle/verification-metadata.xml` |
| Components listed | 559 (counted with `grep -c '<component '`) |
| Checks | SHA-256 only: `<verify-metadata>true</verify-metadata>`, `<verify-signatures>false</verify-signatures>` |
| Scope | the root build and the included build `build-logic`, including its buildscript classpath |
| Regenerate with | `scripts/gradle-verification-update.zsh` |

**One file covers both builds.** Gradle uses the verification file of the current (outer) build and ignores the own file of an included build ([Gradle docs, "Scope of Dependency Verification"](https://docs.gradle.org/current/userguide/securing_dependencies.html)). A control test confirmed this: a `build-logic/gradle/verification-metadata.xml` with an all-zero checksum did not fail the build. For that reason `build-logic` has no file of its own.

**Regeneration.** `scripts/gradle-verification-update.zsh` runs `./gradlew --write-verification-metadata sha256 build resolveAllDeps` with a fresh, empty `GRADLE_USER_HOME`, so every artifact comes from its real origin (Maven Central and the Gradle plugin portal), not from a local cache. `resolveAllDeps` is a task that the script adds through a temporary init script; it resolves every resolvable configuration of every project, buildscript configurations included, so that configurations a plain `build` never touches are recorded as well. A run on 2026-11-19 took about 7.5 minutes and produced a byte-identical file (0 entries added, 0 removed).

**Proof that the file is complete and enforced** (measured 2026-11-19):

| Test | Result |
|---|---|
| `./gradlew --no-build-cache --dependency-verification strict build` with another fresh `GRADLE_USER_HOME` | passed, about 3 minutes |
| One checksum changed: the `junit-jupiter-api` 6.1.3 jar (root build) | build failed and named the artifact |
| One checksum changed: the `kotlin-stdlib` 2.4.10 jar (buildscript classpath of `build-logic`) | build failed and named the artifact |

Both changed checksums were restored afterwards.

**Gradle wrapper.** `distributionSha256Sum` in `gradle/wrapper/gradle-wrapper.properties` matches the published checksum of `gradle-9.8.2-bin.zip` on [gradle.org/release-checksums](https://gradle.org/release-checksums/) (checked 2026-11-19).

**Not covered by dependency verification:**

- the jars of the local TornadoVM SDK (see [tornado.md](tornado.md)): they are files on disk, not downloads from a repository, and the SDK is absent in CI. (The `tornado-api` artifacts from Maven Central are listed.)
- SNAPSHOT versions and artifacts built locally;
- the Hilla production frontend (the React frontend of `app/`, see [web-ui.md](web-ui.md)): npm packages and the Node.js that the Vaadin plugin downloads (see the bullet "The Vaadin Gradle plugin" under [What the policy does not cover](#what-the-policy-does-not-cover)).

**Consequences for updates.** A Dependabot bump of a Gradle dependency, or any new dependency, fails the build until someone runs `scripts/gradle-verification-update.zsh` and commits the diff. A version that is entered into the file is accepted whatever its age, so there is still no cooldown for Gradle.

**What verification does not fix.** On 2026-11-19 a CI run failed twice with `Could not resolve org.jetbrains.kotlin:kotlin-stdlib:2.4.10` and `429 Too Many Requests` from `repo.maven.apache.org`. That was not a gap in the metadata: the file was complete. Verification checks integrity; it does not prevent throttling. The mirror, the retry settings and the cache below address the throttling.

### Maven Central mirror in CI

Maven Central is run by a non-profit organisation, and GitHub-hosted runners share IP addresses, so Maven Central throttles them with HTTP 429. The project owner decided on 2026-11-19 to spare Maven Central: CI resolves from a mirror first whenever the mirror serves the expected checksums, and from Maven Central only as a fallback. Developer machines are not affected; the mirror is set up only in CI.

**The mirror.** `https://maven-central.storage-download.googleapis.com/maven2`, a copy of Maven Central in Google Cloud Storage, US region.

| Property | Value |
|---|---|
| Content | byte-identical to Maven Central for the checked artifacts: their SHA-256 equals the value in `gradle/verification-metadata.xml` |
| Support | Google's own index page for it ([maven-central.storage.googleapis.com/index.html](https://maven-central.storage.googleapis.com/index.html), read 2026-11-19) says that it is not an officially supported Google product |
| Terms, rate limit, availability | none documented |
| Freshness | lags Maven Central by hours; EU and Asia variants exist, the US one syncs most often (about 12 times a day against about 4 for EU and Asia, per a [Travis CI community thread](https://travis-ci.community/t/maven-builds-that-use-the-gcs-maven-central-mirror-should-update-their-paths/5926); not confirmed by Google) |
| Alternatives | no mirror documented by GitHub or Azure for hosted runners was found |

**Why plugin resolution matters as well.** The Gradle plugin portal answers requests for artifacts that also exist on Maven Central with an HTTP redirect to `repo.maven.apache.org` (Maven Central). So every library that a plugin needs reaches Maven Central through the portal, even when no build file names Maven Central. On 2026-11-19 a CI run failed after 14 s while it resolved the buildscript classpath of `build-logic`: `Could not find org.jetbrains.kotlin:kotlin-stdlib:2.4.10 ... Searched in: plugins.gradle.org/m2/...`. A mirror only for ordinary dependencies would not have helped there.

#### How it works

1. **Probe.** Before any Gradle call, a step "Prefer the Gradle mirror when it is healthy" runs `scripts/ci/select-gradle-repos.zsh`. That step exists in two of the four jobs of `.github/workflows/ci.yml` (the Java job and the Web job; the other two run no Gradle) and in `.github/workflows/pages.yml`. The script picks two small `.pom` or `.module` files from `gradle/verification-metadata.xml` (those of `kotlin-stdlib` and `junit-bom`, otherwise the first entries) and downloads them from the mirror with a 10 s timeout and one retry. The mirror is healthy when both answer HTTP 200 and their SHA-256 equals the value in the metadata.
2. **Healthy:** the script installs the init script `scripts/ci/gradle-mirror.init.gradle` as `$GRADLE_USER_HOME/init.d/ci-mirror.init.gradle` and prints a `::notice::` annotation. **Unhealthy:** it installs nothing, removes a leftover from an earlier run, and prints a `::warning::` annotation with the reason; the build then resolves from Maven Central.
3. **Init script.** It runs for the settings of every build in the composite, that is the root build and the included build `build-logic`. It puts the mirror first in two lists:
   - dependency repositories: the mirror before `mavenCentral()`;
   - plugin repositories: the mirror before the plugin portal, except for plugin markers (module name matching `.*\.gradle\.plugin`) and for the Vaadin Gradle plugins `com.vaadin:vaadin-gradle-plugin`, `com.vaadin:flow-gradle-plugin` and `com.vaadin:hilla-gradle-plugin`. Their bytes differ between the plugin portal and Maven Central (and therefore the mirror), and `gradle/verification-metadata.xml` records the portal copy. Gradle skips the mirror for them, so the portal keeps serving them.

   What the mirror lacks (a release from the last hours, a plugin that exists only on the portal) it answers with 404, and Gradle then asks the next repository.
4. **Fallback wrapper.** Every CI command that runs Gradle runs through `scripts/ci/run-with-mirror-fallback.zsh` (see [Limits of Gradle's repository fallthrough](#limits-of-gradles-repository-fallthrough) for why).

Safeguards in `select-gradle-repos.zsh`: without `--gradle-home` or `GRADLE_USER_HOME` it would write into `~/.gradle`, and it refuses to do so outside GitHub Actions (exit 2), so a developer cannot change their own Gradle setup by accident. It accepts only `https://` URLs made of letters, digits and `._~:/-`, because the URL is written into a Groovy string. The option `--allow-insecure-http` also accepts `http://`; it exists only for a test with a local server and is not used in CI. `--mirror URL` or the environment variable `CI_MAVEN_MIRROR` selects another mirror.

**Integrity does not depend on the mirror.** Dependency verification stays strict (strict is Gradle's default mode, so the CI command `./gradlew --no-build-cache build` is strict without the `--dependency-verification` option) and checks every artifact against `gradle/verification-metadata.xml`, whichever repository served it. A mirror that serves other bytes fails the build; it cannot place code in the build. The row "mirror serves a changed jar" in the test table under [Limits of Gradle's repository fallthrough](#limits-of-gradles-repository-fallthrough) confirms this.

#### Measured effect

Requests per host, counted in the `--debug` log with a fresh `GRADLE_USER_HOME` and strict verification (2026-11-19):

| Build | Mirror | `plugins.gradle.org` | `repo.maven.apache.org` (Maven Central) |
|---|---|---|---|
| Throwaway test project (not in the repository) that applies only plugins (Spring Boot and Vaadin), without mirror | – | 314 | 298 (redirect targets) |
| Same project, with mirror | 336 | 10 | 0 |
| `./gradlew --no-build-cache --dependency-verification strict build` including `:app`, with mirror | 1036 | 17 (plus 9 redirects to `plugins-artifacts.gradle.org`, the host from which the portal serves plugin files) | 0 |

The full build with mirror ended `BUILD SUCCESSFUL` after 7 min 23 s. An earlier version of the init script, which kept the plugin portal first for plugins (commit `ed496b7`), still sent 391 redirects to Maven Central over 38 TLS connections.

#### Limits of Gradle's repository fallthrough

Gradle asks the next repository in the list only when the current one answers 404. Measured with local repository servers on 2026-11-19:

| First repository answers | Result |
|---|---|
| 404 | Gradle asks the next repository |
| 429, 500 or 503 | the build fails; the next repository is never asked |
| the pom, but 404 for the jar | the build fails: `Could not find ...jar` |
| an artifact whose checksum does not match | the build fails; a verification failure never falls through |

So a mirror that fails after a healthy probe would fail the build, although Maven Central could have answered. `scripts/ci/run-with-mirror-fallback.zsh` handles that case. It runs the command and keeps a copy of its output. It reruns the command once, after it deletes the init script and prints a `::warning::`, only if all of these hold:

- the command failed;
- the init script is installed;
- the output names the mirror (its host or the repository name `ciMirror`) and shows a transport or lookup failure: `Received status code` 4xx or 5xx, `Could not find`, `Could not GET`, `Could not HEAD`, or `timed out`;
- the output does not contain `Dependency verification failed`.

A test or compile failure and a tampered artifact are never rerun. The exit code is that of the last run. The retry settings from `gradle.properties` apply to both runs.

Tests (2026-11-19):

| Test | Result |
|---|---|
| `scripts/ci/test/run-with-mirror-fallback.test.zsh`: a stub command instead of Gradle, no network; also runs in the Java job of `ci.yml` | 11 of 11 cases pass |
| Real Gradle, mirror answers 429 after 6 requests | rerun against Maven Central, build passes |
| Real Gradle, mirror answers 500 | rerun, build passes |
| Real Gradle, mirror has the pom but answers 404 for the jar | rerun, build passes |
| Real Gradle, mirror serves a changed jar with a matching `.sha1` file | `Dependency verification failed`, exit 1, no rerun, no request to Maven Central |
| Real Gradle, a task fails for a reason unrelated to the mirror | no rerun |
| Real Gradle, healthy mirror | one run, 0 requests to Maven Central |

#### Risks and open points

- **The fault-injection harness is not in the repository.** The real-Gradle tests above used a harness: local HTTP servers that act as the mirror and answer with chosen faults (429, 500, a missing jar, changed bytes), and a fresh `GRADLE_USER_HOME` per test; the option `--allow-insecure-http` of `select-gradle-repos.zsh` exists for such a local server. The harness lived in a temporary directory and is gone. Only the stub test is kept. Rebuild a harness before you rely on the real-Gradle results again.
- **The exclusion list is measured by hand.** After an update of the Vaadin or Spring Boot plugins, another plugin may differ in bytes between the portal and the mirror. Symptom: a strict verification failure that names the plugin. It is loud and never rerun. Fix: add the module to the exclusions in `scripts/ci/gradle-mirror.init.gradle`, after a check with a fault-injection harness or a `--debug` log.
- **A rerun of `web:ci` repeats all of it.** `web:ci` is a devenv task (defined in `devenv.nix`) that runs `scripts/web/ci.zsh`: engine tests, build, web tests and browser tests, with Gradle inside. The workflows run it as `devenv tasks run --mode single web:ci` (`--mode single` runs only that task, not the tasks it depends on), and the wrapper treats that as one command, so a mirror failure late in that task reruns every step of it, including steps that had passed.
- **First run on GitHub.** The mirror steps and the wrapper calls in `ci.yml` and `pages.yml` (commits `b5d1cf2` to `e61fff1`, 2026-11-19) were first tested locally. The first GitHub Actions run with them (CI run 44514760124, 2026-11-19) passed all jobs; in the Java job the probe reported "mirror healthy" and the init script set the order `[ciMirror, MavenRepo]` for dependencies. Request counts per host on GitHub were not measured; the numbers above are from local runs.
- **The mirror makes no promises.** If it disappears or lags, the probe fails and CI falls back to Maven Central with a warning; it does not break.

**Possible next step** (not done, a decision for the project owner): a repository manager with its own cache, such as a self-hosted or hosted Nexus or Artifactory, as the only repository. It would fetch each artifact from Maven Central once and then serve it from its cache.

### Download retries

Gradle's default is 3 attempts with a 125 ms initial backoff, and it retries on HTTP 429. `gradle.properties` raises both:

```properties
systemProp.org.gradle.internal.repository.max.tentatives=8
systemProp.org.gradle.internal.repository.initial.backoff=1000
```

The backoff doubles after each attempt, so the worst case is 1 + 2 + 4 + … + 64 = 127 seconds of waiting per file. The property names are internal and not documented; they were found with `strings` in `gradle-dependency-management-9.8.2.jar`. The name `max.retries` does not exist. The `systemProp.` prefix is required, because Gradle reads these values as JVM system properties.

Fault injection with a local HTTP server that answers 429 a set number of times and then 200 (measured 2026-11-19):

| Server behaviour | Properties set | Result |
|---|---|---|
| 2 × 429, then 200 | no | resolved (3 requests) |
| 5 × 429, then 200 | no | failed: `Received status code 429` |
| 5 × 429, then 200 | yes | resolved (6 requests) |
| 5 × 429, then 200, for a buildscript classpath dependency of an included build | yes | resolved; the root `gradle.properties` reaches included builds |

Not tested: the resolution of plugin marker artifacts from the Gradle plugin portal itself.

Revisit: the property names are internal, so check them again after each Gradle upgrade (run `strings` over the new `gradle-dependency-management-*.jar`, found under `~/.gradle/wrapper/dists/gradle-<version>-bin/<hash>/gradle-<version>/lib/plugins/`).

### Dependency cache in CI

Both workflows, `.github/workflows/ci.yml` and `.github/workflows/pages.yml`, restore and save the Gradle downloads with `actions/cache` (pinned by commit SHA, v6.1.0).

| Item | Value |
|---|---|
| Cached paths | `~/.gradle/caches/modules-2` (downloaded dependencies), `~/.gradle/wrapper/dists` (Gradle distribution) |
| Key | `gradle-deps-<os>-<hash>`; the hash covers `gradle/verification-metadata.xml`, `gradle/libs.versions.toml`, `**/*.gradle.kts` and `gradle/wrapper/gradle-wrapper.properties` |
| Restore key | prefix `gradle-deps-<os>-`, so a changed key still starts from the newest older cache |
| Not cached | build outputs, the configuration cache, secrets |

Security: GitHub scopes caches to the repository, and a pull request writes only to the scope of its own ref, so it cannot change the cache that `main` reads. An artifact restored from the cache is checked by dependency verification exactly like a downloaded one.

Not yet verified:

- whether `modules-2` alone is enough. Derived caches such as `~/.gradle/caches/jars-9` are left out on purpose.
- the effect on HTTP 429. A warm cache avoids most downloads. A cold run (the first run, or the first run after a dependency change) still downloads everything, from the mirror when it is healthy, otherwise from Maven Central.

`ci.yml` and `pages.yml` with the cache steps passed the workflow checks of `scripts/ci/security.zsh` locally: pinact (actions pinned by SHA), actionlint (workflow syntax), zizmor (workflow security) and gitleaks (secrets).
