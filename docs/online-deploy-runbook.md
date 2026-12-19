# Online mode: deploy and publish runbook

- **Status:** written on 2026-12-18; extended on 2026-12-19 by the [Dependabot fixes](#state-on-2026-12-19-dependabot-fixes-and-main) and the [link from the offline build](#link-the-offline-build-to-the-online-build). No step of this runbook has run: nothing was sent to Pulumi Cloud or Cloudflare, and nothing was pushed.
- **Readers:** the project owner and the assistant, together in one session at the end of phase P7.
- **Kind:** how-to, with reference sections for the facts that the steps need.

**TL;DR:** This runbook deploys the signalling Worker of the online mode to Cloudflare with the `just` recipes of the owner's infrastructure repository, checks it on the edge, and then pushes the branch `feat/online-mode` of this repository. The assistant prepares and checks; the owner runs every step that publishes code or changes a shared system: `git push`, `just pulumi-up`, any Cloudflare token, any DNS change ([Who does what](#who-does-what)). The order is: [pre-flight](#pre-flight-checklist), [deploy the stack](#deploy-the-stack), the [edge checks](#post-deploy-checks) P7-1 to P7-4, the [push](#push-the-service-branch), the [publication of the online build](#publish-the-online-build), the [device tests](#device-tests-p7-6-and-the-smoke-test) before anyone links to the online mode, and last the [link from the offline build](#link-the-offline-build-to-the-online-build) to the online build. Sixteen decisions are open before the session starts; [Open decisions](#open-decisions) lists them with a recommendation each. The most important are the web origin of the online build (ADR 0006, D12) and the Cloudflare token. [Kill switch and rollback](#kill-switch-and-rollback) says how to stop the service, and [Cost watch](#cost-watch) why Cloudflare's spending limits only brake the cost.

## Contents

- [Terms](#terms)
- [Who does what](#who-does-what)
- [Pre-flight checklist](#pre-flight-checklist)
- [Cloudflare token: scopes and blast radius](#cloudflare-token-scopes-and-blast-radius)
- [The online build: origin and Pages workflow](#the-online-build-origin-and-pages-workflow)
- [Deploy the stack](#deploy-the-stack)
- [Post-deploy checks](#post-deploy-checks)
- [Kill switch and rollback](#kill-switch-and-rollback)
- [Cost watch](#cost-watch)
- [Push the service branch](#push-the-service-branch)
- [Publish the online build](#publish-the-online-build)
- [Link the offline build to the online build](#link-the-offline-build-to-the-online-build)
- [Open decisions](#open-decisions)
- [Appendix: stack configuration keys](#appendix-stack-configuration-keys)

## Terms

- **Owner:** the project owner. The owner holds the Cloudflare login, the GitHub account, the SSH key that decrypts the secrets of the infrastructure repository, and every decision of this runbook.
- **Assistant:** the AI coding agent that works with the owner in the session.
- **Service repository, `<service>`:** this repository. `<service>` is the path of a clean checkout of the commit that is deployed ([Pre-flight](#pre-flight-checklist), step 1).
- **Infrastructure repository, `<infra>`:** the owner's separate repository that provisions Cloudflare resources with Pulumi ([ADR 0005](adr/0005-signalling-hosting-cloudflare-vs-ionos.md), section "Terms"; its name stays out of this repository). `<infra>` is the root of its checkout that holds the provisioning program `<infra>/infra/src/halma-signal.ts` and the recipes in `justfile`. Until [Deploy the stack](#deploy-the-stack), step 10, only the infrastructure feature branch holds the program and its `halmaSignal:` keys, so `<infra>` is a checkout of that branch. The working notes `<infra>/infra/halma-signal-notes.md` hold the facts of the preparation of 2026-12-18 that this runbook uses.
- **sops:** the tool that keeps the secrets of `<infra>` encrypted in `<infra>/secrets/infra.enc.yaml`; the owner's SSH key decrypts it.
- **Stack:** the Pulumi stack `prod` in Pulumi Cloud. The program declares the four resources of the Worker only when the configuration key `halmaSignal:enabled` is `true`.
- **Bundle:** the built Worker, `index.js`, that `wrangler deploy --dry-run` writes. Pulumi uploads it.
- **`<signal host>`, `<signal URL>`:** the host name `<subdomain>.<zone>` of the Worker, and `wss://<signal host>/v2/ws`, the stack output `halmaSignalWssUrl`.
- **`<app origin>`:** the web origin that serves the app with the online mode, written `https://<host>` ([ADR 0006](adr/0006-online-crypto-suite-and-threat-model.md#key-storage), decision D12).
- **P7-1 to P7-6:** the checks of the [signalling spec](plans/2026-12-06-signal-worker.spec.md#checks-for-phase-p7), section "Checks for phase P7". **M1 to M7:** the manual tests of the [transport spec](plans/2026-12-08-online-transport.spec.md#testing-strategy), section "Testing strategy".
- **Test deployment, public deploy:** as in [ADR 0008](adr/0008-relay-mode-websocket-default.md), section "Terms": a deployment that no player uses, and the first deployment that serves players.
- **Abbreviations:** architecture decision record (ADR), in `docs/adr/`; artificial intelligence (AI); Amazon Web Services (AWS); continuous integration (CI), here the GitHub workflows; Domain Name System (DNS); Internet Protocol (IP); Git Large File Storage (LFS); quick response code (QR), a two-dimensional barcode; Traversal Using Relays around NAT (TURN), where NAT is network address translation; United States dollars (USD); Coordinated Universal Time (UTC); web application firewall (WAF).

## Who does what

| Action | Who |
|---|---|
| Run tests, builds, the bundle build and the scans; read every output | the assistant |
| `just infra-secrets-check`, `just pulumi config ...`, `just pulumi preview ...`, `just pulumi stack output ...` | the owner, or the assistant after the owner says yes to that command |
| `just pulumi-up` | the owner, after both have read the preview |
| Create, extend or delete a Cloudflare token | the owner |
| DNS records, Workers custom domains in the dashboard, the GitHub Pages custom domain, GitHub Actions secrets and variables, spending limits, notifications | the owner |
| `git push`, opening a pull request, merging into `main` in either repository | the owner |
| Commits in either repository | the assistant; the owner pushes |

Without the owner's yes to the exact command in this session, the assistant runs none of these:

- a `just pulumi ...` command, a `just pulumi-*` recipe other than `pulumi-install`, or `just infra-secrets-check`;
- a `wrangler` command other than the bundle build of pre-flight step 7;
- `git push`;
- a `gh` command that writes: `pr create`, `pr merge`, `secret set`, `variable set`, and `api` with `-X POST`, `PUT`, `PATCH` or `DELETE` or with a `-f` or `-F` field (a field makes the request a `POST`).

It creates or changes no Cloudflare token and no DNS record.

- **Origin:** the owner's request of 2026-12-18: "push und deploy (mittels `just`) müssen wir dann am ende gemeinsam machen". In English: push and deploy, with `just`, we do together at the end. Also the owner's instruction for the online mode since 2026-12-06: no push, deploy or Pulumi command runs without a new yes. Neither message is stored in this repository.
- **Rationale:** these actions publish code or change systems that serve players and carry cost. A git revert cannot undo them: pushed history stays public, and a deleted Worker script deletes its Durable Object storage. A token and a DNS record need the owner's Cloudflare login anyway.
- **Limits:** the rule covers this runbook. Reading, testing, local commits and the builds of pre-flight steps 2, 3, 7 and 11 need no yes.

## Pre-flight checklist

Run these steps before the session, or at its start. Each step names its working directory. Every command runs in zsh on the owner's Mac.

1. **Choose the service commit and check it out clean.** On 2026-12-18 the working tree of `feat/online-mode` held uncommitted changes of other work, which must not enter a build. From any checkout of this repository:

   ```sh
   git worktree add --detach "$TMPDIR/ml-deploy" <commit>
   ```

   `<commit>` is the commit that the push will carry ([Open decisions](#open-decisions), item 10). `<service>` is then `$TMPDIR/ml-deploy`. Expected: `git -C "$TMPDIR/ml-deploy" status --short` prints nothing.

2. **Run the signalling suite.** In `<service>/signal`:

   ```sh
   devenv shell -- npm ci --ignore-scripts
   devenv shell -- npm test
   devenv shell -- npm run typecheck
   ```

   Expected: each command exits 0 and Vitest reports 0 failed. On 2026-12-17, 848 tests in 45 files passed; commit `668d56b` adds a test file, so the count can be higher. Use the npm of devenv: `signal/.npmrc` needs npm 11.10 or newer ([supply-chain policy](supply-chain.md), "Limits").

3. **Run the web suites.** In `<service>`:

   ```sh
   devenv tasks run --mode single web:ci
   (cd web && devenv shell -- npm run test:integration)
   (cd web && devenv shell -- npx playwright test -c playwright.online.config.ts --project=chromium --project=firefox)
   ```

   Expected: each command exits 0. `web:ci` is the check of the Pages job; it needs the real `rows2.bin` (not a Git LFS pointer), and its browser step took 53 minutes in CI on 2026-11-23 (comment in `.github/workflows/pages.yml`). Neither GitHub workflow runs `signal/`, the integration tests or `playwright.online.config.ts` (read 2026-12-18), so this step and step 2 are the only gate for the online code.

4. **Run the infrastructure tests.** In `<infra>/infra`: `pnpm test`. If `pnpm` is not on the PATH, run its two steps: `./node_modules/.bin/tsc` and `node --test "dist/**/*.test.js"`. Expected: exit 0; on 2026-12-18 the run reported `tests 49`, `pass 49`, `fail 0`.

5. **Scan what the push makes public.** The repository is public on GitHub (`gh repo view`, 2026-12-18), so every commit of the push becomes public. In any checkout of this repository:

   ```sh
   git diff --no-ext-diff main...<commit> > "$TMPDIR/online.diff"
   git log --format='%H%n%B' main..<commit> > "$TMPDIR/online.log"
   perl -ne '$a++ if /^\+(?!\+\+ )/; $f++ if /^diff --git /; END { print "files $f, added lines $a\n" }' "$TMPDIR/online.diff"
   ```

   Expected: a count above zero. On 2026-12-18, at commit `668d56b`, it printed `files 876, added lines 171236`. A count of zero means that the scans below see nothing (`--no-ext-diff` is needed when git has an external diff program). Then:

   ```sh
   # e-mail addresses on added lines
   perl -ne 'next unless /^\+(?!\+\+ )/; print if /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/' "$TMPDIR/online.diff"
   # 32-digit hex strings (the format of a Cloudflare account or zone ID), outside lock files, fuzz corpora and test vectors
   perl -ne 'if (/^\+\+\+ b\/(\S+)/) { $f = $1; next } next unless /^\+/; next if $f =~ /lock|corpus|vectors/; print "$f: $_" if /\b[0-9a-f]{32}\b/' "$TMPDIR/online.diff"
   # the owner's own names, handles, zones, host names and the file names of the owner's keys: the owner types the pattern into the shell, never into a file
   read -r 'PRIVATE_RE?pattern: '
   PRIVATE_RE="$PRIVATE_RE" perl -ne 'print if /^\+(?!\+\+ )/ && /$ENV{PRIVATE_RE}/i' "$TMPDIR/online.diff"
   PRIVATE_RE="$PRIVATE_RE" perl -ne 'print if /$ENV{PRIVATE_RE}/i' "$TMPDIR/online.log"
   ```

   Expected on 2026-12-18:
   - 7 e-mail lines: two name package versions such as `@noble/curves@2.4.0`, one holds the placeholder addresses in `example.invalid`, and four hold a user name inside a test URL;
   - one hex line, in `web/src/online/game/codec.test.ts`;
   - no line for the owner's pattern.

   Every other line is a finding: stop and show it to the owner before any push. The lines come from commits, so a new commit that replaces the value is not enough; the value stays in the history unless the owner decides to rewrite the branch, which is still unpushed. The two files hold real data of the owner after the scan; delete them: `rm "$TMPDIR/online.diff" "$TMPDIR/online.log"`.

   Then list the refs that must stay local. Since 2026-12-19 a local safety tag holds the service branch as it was before the rewrite. The second command names it ([Push the service branch](#push-the-service-branch), "Never push the safety tag"):

   ```sh
   git for-each-ref --format='%(refname)' | perl -ne 'print unless m{^refs/(heads|remotes)/}'
   git branch -a --contains backup/pre-rewrite-2026-12-19
   git ls-remote --tags origin
   git config --get-regexp '^(push\.followtags|remote\.origin\.(mirror|push|tagopt))$'
   ```

   Expected on 2026-12-19:
   - the first command prints the two refs below; neither may be pushed;
   - the second command prints nothing: no branch carries the old history;
   - the third command prints nothing: `origin` has no tag;
   - the fourth command prints nothing: no setting pushes tags or all refs.

   ```text
   refs/stash
   refs/tags/backup/pre-rewrite-2026-12-19
   ```

   Any other line is a finding: show it to the owner before any push. After the owner has deleted the tag, the first command prints only the stash ref, and the second fails with `malformed object name`.

6. **Check the git state of both repositories.** The first two commands run in any checkout of this repository:

   ```sh
   git rev-list --left-right --count main...feat/online-mode
   git rev-parse main origin/main
   git -C <infra> status --short
   git -C <infra> log --oneline -1
   ```

   Expected:
   - the first command prints `0` on the left: the branch is not behind `main`. On the right it prints the number of commits that the owner's final review of the branch covered; for the reviewed commit, that review number is the output of `git rev-list --count main..<commit>`. A higher number means commits that nobody reviewed: stop and show them to the owner (`git log --oneline <commit>..feat/online-mode`). A lower number means that the branch lost commits: stop;
   - `main` and `origin/main` print the same hash, `588b248…` on 2026-12-18;
   - `<infra>` has no uncommitted change;
   - the newest commit of `<infra>` is the preparation commit "docs(infra): Add the preflight facts for the signalling Worker deploy", or a later one.

7. **Build the bundle.** In `<infra>`:

   ```sh
   OUT="$PWD/infra/.halma-signal-bundle"; rm -rf "$OUT"
   (cd <service>/signal && devenv shell -- npm ci --ignore-scripts \
     && env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_API_KEY XDG_CONFIG_HOME="$(mktemp -d)" WRANGLER_SEND_METRICS=false \
        devenv shell -- npx --no-install wrangler deploy --dry-run --outdir "$OUT")
   ls -l "$OUT"; shasum -a 256 "$OUT/index.js"
   ```

   The empty config directory and the removed token variables hide any stored wrangler login, so the command cannot deploy: without `--dry-run` it stops at the login (inference; not tried). Wrangler 4.166.0 reads its login on macOS from `XDG_CONFIG_HOME` when that is set (read in its `cli.js` on 2026-12-18). Expected: the output ends with `--dry-run: exiting now.`; wrangler asks for no login; the directory holds `index.js`, `index.js.map` and `README.md` only. On 2026-12-18, wrangler 4.166.0 built commit `56caa29` into an `index.js` of 58,010 bytes with SHA-256 `f1db91b76424e6f2cb4d725f81793d2bfde21a3a2d8d2857ef50ef21c996a807`, twice with the same hash. Commit `668d56b` changes only a test file in `signal/test/`, so it should give the same hash (inference). A different hash for one of these two commits is a stop sign: find out why before the deploy. Write the hash down; step 8 of [Deploy the stack](#deploy-the-stack) records it. `infra/.halma-signal-bundle/` is in the `.gitignore` of `<infra>`.

8. **Fill in the decisions.** Items 1 to 9 of [Open decisions](#open-decisions) give the values of the stack configuration. Expected: for each key of [the appendix](#appendix-stack-configuration-keys) that [Deploy the stack](#deploy-the-stack), step 3, sets, the owner has a value. The pepper is the exception: it is generated in that step.

9. **Check the Cloudflare token.** The owner opens the token in the Cloudflare dashboard (My Profile, API Tokens). Expected: it holds the three permissions of [Cloudflare token: scopes and blast radius](#cloudflare-token-scopes-and-blast-radius), for the one account and the one zone of `<signal host>`. A clean `preview` does not prove the token ([Deploy the stack](#deploy-the-stack), step 5).

10. **Prepare the online build.** The owner decides the app origin and the CI build ([Open decisions](#open-decisions), items 1 and 14). The assistant then commits the change of `pages.yml` on `feat/online-mode` ([The online build](#the-online-build-origin-and-pages-workflow)). The change reads the signal URL from the repository variable `ML_SIGNAL_URL` and the values file from the Actions secret `ML_PRIVACY_VALUES_JSON`, so no host name enters the repository. While the variable is unset, the workflow builds and publishes as before. Expected: the owner knows the exact `<app origin>`, and the commit changes no file in `signal/`. The bundle of step 7 stays valid, and the scan of [Push the service branch](#push-the-service-branch), step 2, covers the commit.

11. **Write the operator values file.** The owner writes a JSON file outside every git working tree, for example `~/.config/ml-online/privacy-values.json`. It maps each placeholder of [`docs/online-privacy-page.md`](online-privacy-page.md), section "For maintainers", to an English and a German value:

    ```json
    {
      "<operator name>": { "en": "…", "de": "…" },
      "<postal address>": { "en": "…", "de": "…" },
      "<contact address>": { "en": "…", "de": "…" },
      "<app origin>": { "en": "https://<host>", "de": "https://<host>" },
      "<host of the app>": { "en": "…", "de": "…" },
      "<supervisory authority>": { "en": "…", "de": "…" }
    }
    ```

    Check it with a signal-URL build, because check 7 of `scripts/web/build.zsh` (`web/tooling/privacy-release-check.ts`) runs only in such a build. In `<service>`, after step 3:

    ```sh
    BASE_PATH=/ VITE_ML_SIGNAL_URL=wss://<signal host>/v2/ws ML_PRIVACY_VALUES_FILE="$HOME/.config/ml-online/privacy-values.json" \
      devenv tasks run --mode single web:build
    ```

    Before the deploy, any `wss:` host works for this check. Expected: exit 0, and stderr holds `web:build: privacy values ok (<n> chunks scanned, no placeholder in angle brackets left)`. The check fails in four cases: the variable is unset, the path lies inside the working tree, a placeholder has no value, or a chunk still holds a placeholder. The file holds the operator's personal data; it never enters a repository.

## Cloudflare token: scopes and blast radius

Source: `<infra>/infra/halma-signal-notes.md`, section "Token scopes and blast radius"; Cloudflare docs and the provider's resource comments read on 2026-12-15, not tried against the API.

**Permissions that the deploy needs**, beyond the existing token (R2 admin, DNS edit, Cache Settings edit; R2 is Cloudflare's object storage):

| Permission | Scope | Used by |
|---|---|---|
| Account, Workers Scripts, Edit | the account | the script upload and its `workers.dev` setting |
| Zone, Workers Routes, Edit | the zone of `<signal host>` | the Workers custom domain |
| Zone, Zone WAF, Edit | the zone of `<signal host>` | the `http_ratelimit` ruleset |

The labels of the token editor may differ from these names; the exact labels were not looked up.

**What the permissions allow beyond this Worker** (from the permission names and the API; none tried):

- Workers Scripts Edit covers every Worker script of the account. A holder can upload, replace and delete any script and change its bindings, secrets and routes. Deleting a script deletes its Durable Object storage. The token editor cannot limit the permission to one script.
- Workers Routes Edit can send any host of the zone to any Worker of the account.
- Zone WAF Edit changes the rulesets of every phase of the zone. A holder can turn off the protection of every host of the zone, or block all its traffic.
- Added to the existing token, the three permissions put R2, DNS, cache, Workers and WAF behind one secret, `CLOUDFLARE_API_TOKEN` in `<infra>/secrets/infra.enc.yaml`. A leak of that secret reaches all of them.

**A separate token** with only these three permissions, for the one account and the one zone, keeps a leak of either token smaller. It needs a named `cloudflare.Provider` for the four resources in `<infra>/infra/src/halma-signal.ts`, a second secret in the sops file of `<infra>`, and its entry in `<infra>/infra/secretspec.toml`, so that `just pulumi` passes it. None of these exists on 2026-12-18, and no step of this runbook writes them. This session therefore extends the existing token, and every step below assumes that ([Open decisions](#open-decisions), item 6).

**A clean preview does not prove a scope.** For the cache rule, `preview` passed and `up` then failed with 403 "Authentication error" (`<infra>/infra/README.md`, "The API token needs Cache Settings edit").

## The online build: origin and Pages workflow

**State on 2026-12-18** (read from `.github/workflows/pages.yml` and `scripts/web/ci.zsh`, and with `gh api` for the Pages settings):

- `pages.yml` publishes on every push to `main`. It runs `devenv tasks run --mode single web:ci` with `REPO_NAME` set, so `ci.zsh` sets `BASE_PATH` to the project path `/<repository name>/`. It sets neither `VITE_ML_SIGNAL_URL` nor `ML_PRIVACY_VALUES_FILE`, so the published build holds no online code; check 6 of `scripts/web/build.zsh` asserts that.
- The Pages site has no custom domain.
- The browser step of `ci.zsh` (`scripts/web/e2e.zsh`) sets `BASE_PATH=/marble-lantern/` itself and tests the offline build that the earlier step left in `web/dist`.

**What an online build needs** (ADR 0006, D12; `web/tooling/online-build-check.ts`; `scripts/web/build.zsh`):

- an origin root of its own, so `BASE_PATH=/` exactly; the shared `<account>.github.io` origin is ruled out, because every site of the account shares its IndexedDB, where the identity keys lie;
- `VITE_ML_SIGNAL_URL` set to `<signal URL>`, a `wss:` URL; the build derives the Content Security Policy `connect-src` from it (`buildPolicy` in `web/tooling/csp.ts`) and writes it into a `<meta>` element, because GitHub Pages cannot set response headers;
- `ML_PRIVACY_VALUES_FILE` naming the values file of [Pre-flight](#pre-flight-checklist), step 11.

`build.zsh` stops a signal-URL build without `BASE_PATH=/` or with a URL that is not `wss:`. It sees the build's inputs, not the serving host: a build with `BASE_PATH=/` on the root of the shared `github.io` origin passes. A run-time refusal on such a host is planned since 2026-12-18 ([`docs/online-mode.md`](online-mode.md#the-offline-default-and-the-extra-click)); check before the deploy whether the commit to deploy has it.

**Consequences for `pages.yml`** (inference; nothing tried):

- If the Pages workflow builds the online variant, `ci.zsh` must not derive the project path: set `BASE_PATH=/` in the workflow.
- The browser step then meets a `web/dist` built for `/` while it serves `/marble-lantern/`; it is likely to fail. Either the online variant gets a build of its own after `web:ci` has passed, or `e2e.zsh` learns the base path of the build.
- In CI, the values file must come from outside the repository, for example from a GitHub Actions secret that the job writes to `$RUNNER_TEMP`.
- A build without `VITE_ML_SIGNAL_URL` stays the offline app; with `BASE_PATH=/` it can serve the same origin. That is the way to turn the online mode off and keep the offline app ([Kill switch and rollback](#kill-switch-and-rollback), case D).

The options for the origin itself, with their trade-offs, are item 1 of [Open decisions](#open-decisions).

## Deploy the stack

Preconditions: the [pre-flight checklist](#pre-flight-checklist) passed; items 1 to 9 of [Open decisions](#open-decisions) are decided; the bundle of pre-flight step 7 is in `<infra>/infra/.halma-signal-bundle`. Every command runs in `<infra>`, the checkout of the infrastructure feature branch ([Terms](#terms)). Each `just pulumi ...` call decrypts `<infra>/secrets/infra.enc.yaml` with the owner's sops key, builds the program with `tsc`, and passes four secrets to the `pulumi` process only: `PULUMI_ACCESS_TOKEN`, `CLOUDFLARE_API_TOKEN` and two AWS keys. When `pulumi` or `pnpm` is not on the PATH, the recipe runs inside `nix develop`.

1. **Check the secrets.** `just infra-secrets-check`. Expected: exit 0; it reports that the four keys exist and prints no value.

2. **Install the program's packages** if `<infra>/infra/node_modules` is missing: `just pulumi-install`. Expected: exit 0.

3. **Set the configuration**, with the values of [Open decisions](#open-decisions) in place of the placeholders. `just pulumi config set` writes each key into `<infra>/infra/Pulumi.prod.yaml`, and every later run needs all of them. If item 5 is "no", put the keys that it keeps out of the public repository into a Pulumi ESC (Environments, Secrets and Configuration) environment. There they go under `values.pulumiConfig`, with full names such as `halmaSignal:zone`. List that environment under `environment:` in `Pulumi.prod.yaml`, and leave their lines out below (not tried in `<infra>`). `enabled` goes last, so that the program does not validate a half-set stack:

   ```sh
   just pulumi config set halmaSignal:bundleDir .halma-signal-bundle
   just pulumi config set halmaSignal:scriptName <script name>
   just pulumi config set halmaSignal:zone <zone>
   just pulumi config set halmaSignal:subdomain <subdomain>
   just pulumi config set halmaSignal:allowedOrigins https://<host>
   just pulumi config set halmaSignal:rlConnectNamespaceId <id 1>
   just pulumi config set halmaSignal:rlTurnNamespaceId <id 2>
   just pulumi config set halmaSignal:rlMailboxNamespaceId <id 3>
   openssl rand -base64 32 | just pulumi config set --secret halmaSignal:rlPepper
   just pulumi config set halmaSignal:enabled true
   just pulumi config
   ```

   Expected: the last command lists every key above, including those of an ESC environment; `rlPepper` shows as `[secret]`; `relayMode`, `turnKeyId`, `turnKeyApiToken`, `compatibilityDate` and `appliedMigrationTag` are absent. Pulumi documents stdin as an input for a secret; whether the pipe passes through `just` and `secretspec run` was not tried. If `rlPepper` is missing or empty, run the line without the pipe and paste the output of `openssl rand -base64 32` at the prompt. The pepper is not written down anywhere else.

4. **Preview.** `just pulumi preview --diff`. Read it together. Expected:
   - exactly four creates: `WorkersScript` `halma-signal`, `WorkersScriptSubdomain` `halma-signal-workers-dev`, `WorkersCustomDomain` `halma-signal-domain`, `Ruleset` `halma-signal-waf`;
   - three new outputs: `halmaSignalHostname`, `halmaSignalWssUrl` (the `<signal URL>`) and `halmaSignalMigrationTag`;
   - on the script: a `migrations` block with `newTag` `v1` and `newSqliteClasses` `["Rendezvous"]`, and no `oldTag`; this block appears only on the first deploy;
   - on the script, exactly these eight bindings: the Durable Object binding `RENDEZVOUS` with the class `Rendezvous`; the three rate-limit bindings `RL_CONNECT`, `RL_TURN` and `RL_MAILBOX` with the namespace IDs of step 3; `RELAY_MODE` `ws`; `ALLOWED_ORIGINS` with the one origin of step 3; `STUN_URLS` `stun:stun.cloudflare.com:3478`; `RL_PEPPER` as `[secret]`;
   - on the script: no binding `TURN_KEY_ID` or `TURN_KEY_API_TOKEN`, and observability off;
   - no change to any existing resource of the stack.

   If the preview shows anything else, stop and do not run step 5. Stop signs in particular:
   - any `update`, `replace` or `delete` of an existing resource;
   - a conflict on the zone's `http_ratelimit` ruleset: the zone has one already, and it must be imported first;
   - a conflict on a DNS record for `<signal host>`;
   - a validation error that names a `halmaSignal:` key.

5. **Deploy.** From here until step 10, run every `just pulumi` command only in `<infra>` on the feature branch. The main branch of `<infra>` does not hold the program, so a preview from there shows deletes of `halma-signal-*`; never run `up` there. The owner runs `just pulumi-up` and confirms at Pulumi's prompt only when the plan that it shows equals the preview of step 4. Expected: four resources created, and the three outputs set. If it fails with 403 "Authentication error", the token lacks a scope: stop, fix the token (pre-flight step 9), and start again at step 4.

6. **Record the migration tag.**

   ```sh
   just pulumi stack output halmaSignalMigrationTag
   just pulumi config set halmaSignal:appliedMigrationTag v1
   ```

   Expected: the first command prints `v1`. That the provider fills this output was not verified; if it prints nothing, set the key anyway, because the first `up` applied `v1`. Without the key, the next update sends the migration `v1` a second time, which Cloudflare may reject or ignore (not verified).

7. **Preview again.** `just pulumi preview --diff`. Expected: no change, or an in-place update of `halma-signal` that removes the `migrations` block. A `replace` of `halma-signal` is a stop sign: a replacement deletes the Durable Object storage. `protect: true` on the script blocks it, but do not try.

8. **Check the Worker answers.** `curl -sS -o /dev/null -w '%{http_code}\n' https://<signal host>/v2/ws`. Expected: `426` (the Worker refuses a request without `Upgrade: websocket`; measured on the local service on 2026-12-15). Then note in `<infra>/infra/halma-signal-notes.md`: the date, the service commit, the bundle hash of pre-flight step 7, and the outputs.

9. **Commit the configuration.** In `<infra>`: commit `<infra>/infra/Pulumi.prod.yaml` whole, and the notes. Expected: one commit; no push. The `rlPepper` value is Pulumi ciphertext (`secure: ...`). If item 5 of [Open decisions](#open-decisions) is "no", the file holds the `environment:` entry of step 3 instead of the kept-out values.

10. **Merge the infrastructure branch.** The owner merges the feature branch of `<infra>` into its main branch and pushes it. Expected: in a checkout of that main branch, `just pulumi preview --diff` shows no change. From now on `<infra>` is that checkout.

## Post-deploy checks

Preconditions: the stack is deployed; the online build is not yet linked or announced anywhere, so no player uses the deployment, and it counts as the test deployment of the spec. The test clients send `Origin: https://<host>`, the one entry of `allowedOrigins` ([Open decisions](#open-decisions), item 11). No test client for P7-1 to P7-3 exists in either repository on 2026-12-18; item 11 also names who writes one.

Record each result with its date in [`signal/README.md`](../signal/README.md#measured-and-not-measured), section "Measured and not measured". If a check fails, the online mode does not go live until the owner has decided.

### P7-4: deployed values

1. In the Cloudflare dashboard, open the Worker `<script name>` and read its variables, secrets and bindings.
2. `ALLOWED_ORIGINS` holds exactly `https://<host>`.
3. Each rate-limit `namespace_id` differs from the committed placeholders 1001, 1002 and 1003, and from every other `ratelimit` binding of the account. The program checks the placeholders only.
4. `RELAY_MODE` holds `ws` (owner decision R1 of 2026-12-10; ADR 0008, rules 1 and 2).
5. The secrets `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` do not exist.
6. If a value is wrong: correct it with `just pulumi config set`, preview, and let the owner run `just pulumi-up`.

### Condition 1 of ADR 0005: no other route

1. Run `curl -sS -o /dev/null -w '%{http_code}\n' https://<script name>.<account subdomain>.workers.dev/v2/ws`. `<account subdomain>` is the account's `workers.dev` subdomain, shown in the dashboard.
2. Expected: anything but `426`, which would mean that the Worker answers there. The exact answer of Cloudflare for a turned-off `workers.dev` route was not checked.

### P7-1: logs are off

1. Note the observability state that the dashboard shows for the Worker.
2. From a test client, open three connections and send one each of `claim`, `subscribe`, `relay`, `mailbox.write` and `turn`. In mode `ws`, `turn` gets `turn_unavailable`.
3. Wait 15 minutes.
4. Pass: the dashboard views of the Worker for logs, invocations and traces show no entry of these requests, and the account has no Logpush job for Workers.
5. Fail: the owner turns off the setting that wrote the entry in the dashboard at once. Then a developer adds its key to `signal/wrangler.jsonc` and to `<infra>/infra/src/halma-signal.ts`, and extends criterion 21 of the signalling spec to it. Rebuild the bundle (pre-flight step 7), preview, and the owner runs `just pulumi-up`. Then run P7-1 again.

### P7-2: the exact ping is not billed

1. Note the Durable Object requests of the current UTC day in the account's usage figures and in the Durable Object analytics.
2. Send 20,000 exact `{"t":"ping"}` strings on one connection.
3. When the figures have updated, read them again. The delay of the update was not checked.
4. Pass: the pings add about 1 request (the upgrade). Billed at 20 messages to 1 request, they would add about 1,000. The billed usage decides, not the analytics.
5. Fail: the owner decides between keeping the auto-response and removing it ([signalling spec](plans/2026-12-06-signal-worker.spec.md#checks-for-phase-p7), row P7-2).

### P7-3: a dropped connection that never answers the Close frame

Use a raw WebSocket client that never answers a Close frame, from one test address. The result decides whether the account may move to Workers Paid ([Cost watch](#cost-watch)).

1. Open 8 connections, send a claim on each, and get each dropped with one binary frame (close code 1003).
2. Every 30 seconds, try a ninth upgrade from the same address. The first `101` shows when the platform ended the first dropped socket. Record the time.
3. On one dropped socket, send 1 frame a second for 10 minutes. Read the incoming WebSocket messages in the Durable Object analytics: they show whether the platform delivers and counts the frames of a dropped socket.
4. Let connection A claim connection ID X, then let connection B claim X, so that the server drops A with code 4000; A never answers. Leave both idle for 2 minutes so that the Durable Object is evicted, then send a claim of X on A's socket. B must stay open.
5. Fail: no dropped socket ends within 1 hour, or step 3 shows billed frames without end, or B is closed in step 4. Finding G2-1 of the [security argument](online-signalling-security-argument.md) stays open, and the owner decides before go-live.

### P7-5: not now

P7-5 checks whether a revoke ends a running TURN allocation. It is needed only before the service runs in relay mode `turn` or `both` ([ADR 0008](adr/0008-relay-mode-websocket-default.md#when-to-switch-back), "When to switch back"). In mode `ws` it waits.

### Device tests (P7-6 and the smoke test)

Preconditions: P7-1 to P7-4 passed; [Publish the online build](#publish-the-online-build) has published the online build at `<app origin>`, with `VITE_ML_SIGNAL_URL` set to `<signal URL>`; nobody has linked to it yet ([Open decisions](#open-decisions), item 13). Two real devices; one of them an iPhone. The owner tests iPhones on real devices, not in a simulator.

1. **Build check.** The served page carries the `<meta>` Content Security Policy with the signalling host. Run `curl -s https://<host>/ | perl -ne 'print "$1\n" if /connect-src ([^;]+)/'`. Expected: `'self' wss://<signal host>`.
2. **Pairing on the iPhone (M6).** Scan the QR code of a desktop invite with the iPhone camera. Expected: the join page opens at `<app origin>`, and both devices finish the 6-digit code comparison.
3. **M7, the condition of the public deploy** (ADR 0008, rule 3). Relay mode `ws`, "Hide my IP address" on the iPhone, a full game on mobile data. Expected:
   - the status shows the relay from the start;
   - the other device's `chrome://webrtc-internals` or `about:webrtc` shows no peer connection of this game;
   - the game survives 1 minute with the iPhone screen in the background, or ends with `lost` and a new session resumes it. Record which case occurred.
4. **M1 in mode `ws`** (proposal of ADR 0008): one device on a network that blocks the direct path, neither hides its IP address. Expected: the game starts after the 8-second attempt, and the status shows the relay.
5. **M3 in mode `ws`** (proposal of ADR 0008): a relayed game of more than 20 minutes. Expected: the game goes on past 1,200 seconds.
6. **The back/forward cache.** On the iPhone in Safari, and on the desktop: tap "Go online", open another site in the same tab, then go back. Expected: the app shows offline and connects only after a new tap on "Go online" ([`docs/online-mode.md`](online-mode.md#the-offline-default-and-the-extra-click); since commit `b3361b3`).
7. **The direct path on WebKit.** A game of two without "Hide my IP address", the iPhone against the desktop, both on Wi-Fi. Expected: the game runs. Record whether the path was direct or the relay: in Playwright's WebKit the direct path failed on 2026-12-09 for a reason not found, and no real iPhone has tried it.
8. Record M1, M3 and M7 in the build report of the transport spec (its criterion 70) and in `signal/README.md`, section "Measured and not measured".

## Kill switch and rollback

Each case names its symptom first. Every `just pulumi-up` below is the owner's. Every `just pulumi` command runs in `<infra>`: before [Deploy the stack](#deploy-the-stack), step 10, on the feature branch only. A preview from the main branch of `<infra>` before that step shows deletes of `halma-signal-*`; never run `up` from there.

**A. Stop every new connection, keep the stored data.** Use this when anything goes wrong on the service and the cause is not yet known.

1. `just pulumi config set halmaSignal:allowedOrigins https://off.example.test` (a reserved name that no browser sends; the program refuses an empty list).
2. `just pulumi preview --diff`. Expected: an in-place update of `halma-signal`, changing only `ALLOWED_ORIGINS`.
3. Owner: `just pulumi-up`. Expected: every upgrade then gets 403. The new script version restarts the Durable Object, which closes every open socket (inference from ADR 0008, rule 5, which calls a deploy a restart).
4. To restore: set `allowedOrigins` back to `https://<host>`, preview, up.

The owner can act faster in the dashboard: remove the custom domain of the Worker. The host then stops answering. This deletes the DNS record that the custom domain created, and the Pulumi state no longer matches; the next `just pulumi-up` creates the domain again.

**B. The billing alert fires and the Durable Object requests keep rising** (ADR 0008, rule 5, a proposal of 2026-12-17):

1. Deploy the Worker again: case A does that.
2. If the usage still rises: move the Worker to a Durable Object of a new name. A developer of this repository changes the name `v2` in `idFromName("v2")` of `rendezvousStub` in `signal/src/rendezvous.ts`, and commits. Rebuild the bundle (pre-flight step 7), preview (an in-place update of `halma-signal`; the class `Rendezvous` stays, so no migration step), and the owner runs `just pulumi-up`. The new object starts empty: every pending pairing and the day counters are lost.

**C. Relay mode `turn` or `both` and a TURN cost alarm.** Not part of the first deploy, which runs in mode `ws` without a TURN key. If the mode was switched: delete the TURN key in the Cloudflare dashboard, or set `relayMode` to `ws`, remove `turnKeyId` and `turnKeyApiToken` with `just pulumi config rm`, preview, up ([ADR 0005](adr/0005-signalling-hosting-cloudflare-vs-ionos.md#requirements-for-p7), condition 2).

**D. Turn the online mode off, keep the offline app.** Build and publish the app at `<app origin>` without `VITE_ML_SIGNAL_URL` (`BASE_PATH=/` stays). The players' contacts and saved games stay in their browsers. An installed app or a cached tab can keep the old online build until it updates, so run case A as well: only the Worker refuses those copies.

**E. Roll back the Worker code.** Check out the previous service commit (pre-flight step 1), rebuild the bundle (pre-flight step 7), preview: an in-place update of `halma-signal` only. Then `just pulumi-up`. `appliedMigrationTag` stays `v1` as long as neither version adds a migration step.

**F. Remove the stack.** Not a rollback, and only on the owner's explicit decision: `halmaSignal:enabled false` makes the preview show four deletes. `protect: true` blocks the delete of the script; removing the protection and deleting the script deletes every stored mailbox.

## Cost watch

**Numbers** (inferred from published prices and limits, read 2026-12-09 and 2026-12-10; none measured on the edge; [ADR 0008](adr/0008-relay-mode-websocket-default.md#the-numbers), "The numbers"):

| Case | Cost |
|---|---|
| An honest relayed game of 30 minutes, mode `ws` | about 25 Durable Object requests: 0.025 % of the free 100,000 a day |
| Worst abuse, mode `ws`, Workers Free plan | 0 USD; the daily request quota runs out and the service refuses requests until 00:00 UTC |
| Worst abuse, mode `ws`, Workers Paid, open connections | about 3,000 billed messages a second at the cap of 1,000 connections: about 1.95 USD a day, about 58 USD in 30 days (corrected on 2026-12-17; before, 1.30 USD a day) |
| One dropped socket whose client never answers the Close frame, at 1,000 frames a second | about 0.65 USD a day; up to 1,000 such sockets can exist at once; no code bounds them (check P7-3) |
| Uptime check of ADR 0005, condition 5, every 5 minutes | 288 Worker requests and 288 Durable Object requests a day, under 0.3 % of each free quota |
| Mode `turn` (not deployed) | up to about 75 USD a day without a spending limit, and only under two unconfirmed assumptions |

**The burst close.** Cloudflare bills every frame that reaches the Durable Object, also a frame that the Worker refuses with `rate_limited`. Since commit `483bdc1` of 2026-12-16, more than 10 refusals within 10,000 ms close the connection with code 1008, so an open connection sends at most about 1 refused frame a second on average. The owner confirmed the numbers on 2026-12-18.

**Spending limits are a brake, not a cap.** Cloudflare's page for Durable Objects states that "Messages on WebSocket connections that are already open are not blocked by the limit", and that "a limit does not guarantee a maximum invoice amount" (read 2026-12-10). A limit blocks every Worker or every Durable Object of the account, so it stops the online mode for every player until the next billing period or until the owner raises it. No spending limit covers TURN.

Rules for the account:

1. The account stays on the Workers Free plan until a free daily limit runs out ([ADR 0005](adr/0005-signalling-hosting-cloudflare-vs-ionos.md#decided-items), item 5). A notice tells the owner: a Cloudflare usage notification, or the external uptime check of condition 5.
2. The account moves to Workers Paid only after P7-3 has shown that the platform ends a dropped socket that never answers the Close frame, and within what time (ADR 0008, rule 5).
3. On Workers Paid, the owner sets a spending limit for Workers and one for Durable Objects, each with an e-mail alert below it; ADR 0005 proposes 10 USD a month each. The worst case of open connections reaches 10 USD in about 5 days.
4. A budget alert by e-mail watches the whole bill, 10 USD above the account's other monthly charges (ADR 0005, condition 2). In mode `ws` there is no TURN key, but the alert still shows a cost that nobody expected. Whether the Free plan offers budget alerts was not checked.

- **Origin:** [ADR 0005](adr/0005-signalling-hosting-cloudflare-vs-ionos.md#requirements-for-p7), conditions 2, 5 and 6, and item 5 of its "Decided items" (decided by delegation on 2026-12-06, revisit after the first tests); [ADR 0008](adr/0008-relay-mode-websocket-default.md#decision), rules 4 and 5. Rule 2 is a proposal of 2026-12-17 that the owner has not decided.
- **Rationale:** on the Free plan an attack only stops the service until 00:00 UTC; on Workers Paid it turns into a bill. The spending limit brakes new connections, but not the frames on open sockets, and P7-3 is the only measurement of how long a hostile open socket can last.
- **Limits:** every number is an inference from prices of December 2026; a price change of Cloudflare changes them ([ADR 0008](adr/0008-relay-mode-websocket-default.md#when-to-switch-back), "When to switch back").

## Push the service branch

Preconditions: the edge checks P7-1 to P7-4 of [Post-deploy checks](#post-deploy-checks) passed, or the owner has decided to push before them. State on 2026-12-18: `feat/online-mode` exists only locally and is ahead of `main` by the commits of the owner's final review ([pre-flight](#pre-flight-checklist) step 6); `main` equals `origin/main`; `origin` is the public GitHub repository; `pages.yml` publishes on every push to `main`, and `ci.yml` runs on every pull request to `main`.

1. **Settle the working tree.** In the checkout of `feat/online-mode`: `git status --short`. Expected: nothing, or only changes that the owner decides to leave out of the push. A push carries commits, not the working tree.
2. **Scan the final range.** Run [pre-flight](#pre-flight-checklist) step 5 again with `<commit>` set to the commit that the push carries. Expected: the same kinds of lines as there, no line for the owner's pattern.
3. **Push.** The owner: `git push -u origin feat/online-mode`, with the branch name only: no `--tags`, no `--mirror` and no tag name (see "Never push the safety tag" below). Expected: the branch exists on GitHub, and `git ls-remote --tags origin` still prints nothing.
4. **Open the pull request.** The owner decides title and text; for example `gh pr create --base main --head feat/online-mode`. Expected: `ci.yml` runs its two jobs, "Java build and tests" and "Web build and tests"; both pass. Do not merge yet: the merge is the last step of [Publish the online build](#publish-the-online-build).

Scan before every push:

- **Origin:** the owner's rule that the repository becomes public, so it holds no personal names, e-mail addresses or host names ([ADR 0007](adr/0007-online-consent-and-privacy-notice.md#operator-identification), "Operator identification"; the repository records no date for it). Also the owner's global rule on third-party data and internal infrastructure, which asks for a search by format, not by keyword; it is not stored in this repository.
- **Rationale:** a pushed commit stays in the public history; a later clean-up needs a rewrite of the history and a force push. Identifiers such as an account ID carry no keyword, so only a scan by format finds them.
- **Limits:** the scan finds what its patterns describe; a name that matches none of them passes. The author lines of the commits carry the owner's git identity, which `main` already publishes; the scan of the messages reads `%B` only.

Never push the safety tag. On 2026-12-19 the history of the service branch was rewritten. Some commits were split, one follow-up commit was folded into its predecessor, and the rest were rebased. A local safety tag, named in the commands below, points to the old tip and keeps the old history. While this tag exists, never push this repository with `--tags` or `--mirror`, and never name the tag in a push. The commit citations in the docs were re-pointed after the rewrite. Commit `4cb934a` changed 245 citations of 69 old hashes in 28 files to the new hashes. An old hash resolves only through the tag. After the owner has accepted the rewrite, the owner decides whether to delete the tag. If yes, these commands, in any checkout of this repository, delete the old commits locally:

```sh
git tag -d backup/pre-rewrite-2026-12-19
git reflog expire --expire=now --all
git gc --prune=now
```

- **Origin:** the history rewrite of 2026-12-19 and the safety tag that it left; the rule was written into this runbook on the same day. The owner has not yet accepted the rewrite or decided on the tag.
- **Rationale:** a push of the tag publishes the old history beside the new one, and a pushed commit stays public ("Scan before every push" above). `--tags` pushes every local tag and `--mirror` pushes every local ref, the stash included, so both carry the tag. The plain branch push of step 3 does not carry it, because no branch contains the tag (pre-flight step 5).
- **Limits:** the rule applies while the tag exists in any checkout of this repository. `git reflog expire --expire=now --all` also deletes every stash entry except the newest. Git keeps older stash entries only in the reflog of the stash ref (git documentation of `git stash`). On 2026-12-19 there was one entry. `git gc` keeps every commit that a branch, a worktree or the stash still references.
- **Expiry:** the rule ends when the tag is deleted and `git gc --prune=now` has run.

### State on 2026-12-19: Dependabot fixes and `main`

On 2026-12-19 GitHub reported 8 open Dependabot alerts on `main`, 4 of them critical. The owner asked the same day to fix them before the online mode goes live. The state at the end of that day:

- The local branch `fix/dependabot-alerts` fixes 7 alerts in two commits on `main` at `d6ae7b3`: `vite` 8.3.7 in `web/` and `app/`, and the overrides for `dompurify` 3.5.0 and `ws` 6.2.7 in `app/`. [`docs/supply-chain.md`](supply-chain.md#dependabot-fixes-of-2026-12-19), section "Dependabot fixes of 2026-12-19", lists versions, release dates and the two items that stay open: the alert on `@vaadin/icon` (low) and `semver` in `app/`.
- On 2026-12-19, `main` and `fix/dependabot-alerts` were merged into `feat/online-mode` (merge commit `79ae077`, no rebase). The push of step 3 therefore carries the fixes.
- `pages.yml` builds `main`, so the published site keeps `vite` 8.3.5 until one of the two branches is merged into `main`. The branch `fix/dependabot-alerts` is not pushed; the owner decides whether it goes to `main` in its own pull request, ahead of the service branch.
- The Pages build stays offline-only: it sets no `VITE_ML_SIGNAL_URL`. The link to the online build is built but inactive until `ML_ONLINE_APP_URL` is set ([Link the offline build to the online build](#link-the-offline-build-to-the-online-build)).

## Publish the online build

Preconditions: [Deploy the stack](#deploy-the-stack) is done up to step 10, and P7-1 to P7-4 passed. The Dependabot fixes are on `main` ([State on 2026-12-19](#state-on-2026-12-19-dependabot-fixes-and-main)). Steps 1 to 4 of [Push the service branch](#push-the-service-branch) are done, and the pull request holds the workflow commit of pre-flight step 10. `<host>` is the host of `<app origin>`. Each step names who runs it ([Who does what](#who-does-what)).

1. **DNS record for the app host.** Owner, in the Cloudflare dashboard or through `<infra>`: a `CNAME` record from `<host>` to `<account>.github.io`, not proxied. GitHub needs the unproxied record to issue the certificate (not checked against GitHub's current docs). Expected: `dig +short CNAME <host>` prints `<account>.github.io.`.
2. **The values file as an Actions secret.** Owner, in any checkout of this repository:

   ```sh
   gh secret set ML_PRIVACY_VALUES_JSON < "$HOME/.config/ml-online/privacy-values.json"
   ```

   Expected: `gh secret list` shows `ML_PRIVACY_VALUES_JSON`.
3. **The signal URL as an Actions variable.** In `<infra>`, `just pulumi stack output halmaSignalWssUrl` prints `<signal URL>` (the owner, or the assistant after a yes). Then the owner: `gh variable set ML_SIGNAL_URL --body '<signal URL>'`. Expected: `gh variable list` shows `ML_SIGNAL_URL` with `wss://<signal host>/v2/ws`.
4. **The Pages custom domain.** Owner: in the repository settings, Pages, set the custom domain `<host>`; turn on "Enforce HTTPS" when GitHub offers it. Expected: `gh api 'repos/{owner}/{repo}/pages' --jq '.cname, .https_enforced'` prints `<host>` and `true`. Until step 5, `<host>` serves the offline build of the project path, which is likely to load no assets (inference), so keep this gap short. If the old project URL now redirects to `<host>`, see [Open decisions](#open-decisions), item 13.
5. **Merge.** Owner: merge the pull request into `main`. Expected: `pages.yml` runs on `main` and passes. Then:

   ```sh
   curl -s https://<host>/ | perl -ne 'print "$1\n" if /connect-src ([^;]+)/'
   ```

   prints `'self' wss://<signal host>`. Run the [device tests](#device-tests-p7-6-and-the-smoke-test) next, before anyone links to the online build.

## Link the offline build to the online build

The offline build on the Pages site does not hide the online mode; it names the online build with a link. Since 2026-12-19 the offline build can show this link in the footer and in the menu of the play screen. The link appears only in a build that has the address in the build variable `ML_ONLINE_APP_URL`. Without it, the build is byte-identical to the build before the link existed ([`docs/web-ui.md`](web-ui.md#link-to-the-online-version), section "Link to the online version").

Preconditions:

- The [device tests](#device-tests-p7-6-and-the-smoke-test) passed. The link is the first place that links to the online build, so the conditions of item 15 of [Open decisions](#open-decisions) apply to it.
- The offline build and the online build are on two origins: the offline build on the Pages project path, the online build at `<app origin>` ([Open decisions](#open-decisions), item 16).

1. **Set the address in the Pages workflow.** The assistant adds one line to the `env` block of the job `build` in `.github/workflows/pages.yml`, beside `REPO_NAME`, and commits; the owner pushes it in a pull request:

   ```yaml
       env:
         REPO_NAME: ${{ github.event.repository.name }}
         ML_ONLINE_APP_URL: https://<host>/
   ```

   The value is public, because the page shows it; it needs no secret. `web/tooling/online-app-url.ts` checks it at the start of `scripts/web/build.zsh` and stops the build on a wrong value. The rules: `https` only; the origin root or a path below it; a lower-case host; no user name, password, query or fragment; at most 200 characters.
2. **Check the build locally.** In the root of a checkout of the commit: `ML_ONLINE_APP_URL=https://<host>/ ./scripts/web/build.zsh`. Expected: exit 0, and the line `web:build: link to the online version ok (…; the address stands only as the url of the anchor, in JavaScript, and nowhere else)`. Tried on 2026-12-19 with an invented address: exit 0.
3. **Rebuild the site.** Owner: merge the pull request into `main`, or start `pages.yml` with "Run workflow" when the line is already on `main`. Expected: the run passes, and its log of the step "Test and build the offline UI" holds the line of step 2. `pages.yml` runs `scripts/web/ci.zsh` through `devenv tasks run`; `REPO_NAME` reaches `ci.zsh` that way, so `ML_ONLINE_APP_URL` is expected to reach `build.zsh` as well (not tried in CI). If the log says `no address: the build holds nothing of the link`, the variable did not arrive. The browser tests of `ci.zsh` then run against a `web/dist` that holds the link. On 2026-12-19 no test of the default browser configuration ran against such a build.
4. **Check the published page.** Open the Pages site, play screen and footer. Expected: the notice and the link "Open the online version" (German "Online-Version öffnen"); the link opens `<app origin>` in the same tab.

To remove the link, delete the line of step 1 and rebuild. An installed offline app shows the link until its service worker updates.

The browser test of the link (`web/e2e/app-link.spec.ts`) builds its own site with an invented address and needs no secret and no value from this step.

## Open decisions

The recommendations are proposals of this runbook of 2026-12-18; none is decided. The column "Before" names the step that needs the answer.

| # | Decision | Recommendation | Before |
|---|---|---|---|
| 1 | The app origin (ADR 0006, D12; ADR 0007, open question 2): A. GitHub Pages with a custom domain in a zone of the account; B. Cloudflare static hosting in the same account; C. the IONOS server of ADR 0005; D. a registrable domain of its own | A, with a short host name in an existing zone that is easy to spell: the code comparison asks the invitee to read the address aloud (ADR 0006, rules C3 and C4). A keeps the pipeline and needs no new token scope. Accept that the GitHub account and the Cloudflare DNS are in the trusted code path (ADR 0006, residual risk 12); B widens that to app code, DNS and Worker in one account, C brings the security burden that ADR 0005 avoids, and D asks for more than D12 does. Check first whether the old project URL redirects to the custom domain (not checked) | pre-flight step 10 |
| 2 | `zone` and `subdomain` of the Worker | a zone on the Free plan with no `http_ratelimit` ruleset and no record for `<signal host>`: the WAF rule applies to `/v2/ws` on every host of the zone, and a zone has one ruleset per phase | deploy step 3 |
| 3 | `scriptName` | a short name such as `<short app name>-signal`; the pattern is `^[a-z0-9]([a-z0-9-]*[a-z0-9])?$`, and Cloudflare's own length limit was not checked | deploy step 3 |
| 4 | Three rate-limit namespace IDs | three decimal numbers that no other `ratelimit` binding of the account uses, read from the dashboard; not 1001 to 1003 | deploy step 3 |
| 5 | Yes or no: may `<infra>/infra/Pulumi.prod.yaml` hold every non-secret `halmaSignal:` value in the public infrastructure repository? "No" names the keys that go into a Pulumi ESC environment instead (deploy step 3) | yes: a host with a DNS record or a certificate is public anyway; keep `bundleDir` as `.halma-signal-bundle` | deploy step 3 |
| 6 | The Cloudflare token | for this session, extend the existing token with the three permissions and record the wider blast radius in `<infra>/infra/halma-signal-notes.md`. Move to a separate token in a later change of `<infra>`: the assistant writes the named provider and the `secretspec.toml` entry, the owner adds the second sops key, because only the owner's key decrypts the file | pre-flight step 9 |
| 7 | The pepper | generate it in deploy step 3; store it nowhere else | deploy step 3 |
| 8 | Relay mode | `ws`, no TURN key and no TURN secrets (owner decision R1 of 2026-12-10, ADR 0008, rules 1 and 2); confirm | deploy step 3 |
| 9 | Account plan and notices (ADR 0005, conditions 2, 5 and 6) | stay on Workers Free; set the budget alert and a usage notice or the uptime check before the online build is linked anywhere | post-deploy checks |
| 10 | The service commit | the commit that the push carries: `668d56b` on 2026-12-18, or the newest commit after the other open work is committed; rebuild the bundle from exactly that commit | pre-flight step 1 |
| 11 | Who runs P7-1 to P7-4, and the test origin | the owner reads the dashboard; the assistant writes a small raw WebSocket client for P7-1 to P7-3 before the session (none exists); the test clients send `https://<host>` itself, so `allowedOrigins` holds one entry throughout and P7-4 needs no second deploy | post-deploy checks |
| 12 | The jurisdiction `eu` of the Durable Object (ADR 0005, condition 4) | before go-live, deploy a throwaway test Worker whose stub uses `jurisdiction("eu")` and record in `signal/README.md` whether the Free plan accepts it; nothing for this test is prepared | before the public deploy |
| 13 | Where the device tests run | at `<app origin>` itself, before anyone links to it. If setting the custom domain redirects the old project URL, visitors arrive at once; then test on a second origin, listed in `allowedOrigins` only for the tests, and read P7-4 again after it is removed | device tests |
| 14 | How CI builds the online variant, and where the values file comes from | a build of its own after `web:ci` has passed, with `BASE_PATH=/`, `VITE_ML_SIGNAL_URL` and a values file that the job writes from a GitHub Actions secret to `$RUNNER_TEMP` | pre-flight step 10 |
| 15 | The conditions of ADR 0007, "Before public launch" | announce the online mode only after layer 3 and the imprint carry real values, Cloudflare's Data Privacy Framework listing is checked, a lawyer has checked at least points L1 to L6, and a Cloudflare source confirms the 60-second counter, or the texts drop it | before the public deploy |
| 16 | Where the offline build stays (owner's wish of 2026-12-19: the Pages version names the online version with a link instead of only turning it off) | keep the offline build on the Pages project path and serve the online build from an origin of its own. A repository has one Pages site, so option A of item 1 moves that site to `<host>` and leaves no offline build to carry the link; with the link, choose B (or C, D) for the online build. Option B in an existing Cloudflare zone is the owner's question of 2026-12-19, not yet answered | pre-flight step 10 |

## Appendix: stack configuration keys

Namespace `halmaSignal`. Source: `readHalmaSignalSettings` in `<infra>/infra/src/halma-signal.ts`, as summarised in `<infra>/infra/halma-signal-notes.md`, section "Stack configuration", read on 2026-12-18.

| Key | Needed | Value | Validation by the program |
|---|---|---|---|
| `enabled` | no | `true` switches the feature on; unset or `false` declares nothing | `true` or `false` |
| `bundleDir` | yes | `.halma-signal-bundle` | relative to `infra/`; a directory with `index.js` and no other `.js`, `.mjs`, `.cjs` or `.wasm` file |
| `scriptName` | yes | the Worker's name | `^[a-z0-9]([a-z0-9-]*[a-z0-9])?$` |
| `zone` | yes | an existing zone of the account | a host name with a dot, no scheme; that the zone exists shows only at `preview` |
| `subdomain` | yes | one DNS label | as `scriptName` |
| `allowedOrigins` | yes | `https://<host>`: lower case, no path, no trailing slash, no default port | a comma list of `http` or `https` origins; production holds exactly one `https` entry (P7-4), which the program does not enforce |
| `rlConnectNamespaceId`, `rlTurnNamespaceId`, `rlMailboxNamespaceId` | yes | three unused IDs | decimal, distinct, not 1001 to 1003 |
| `rlPepper` | yes, secret | 32 random bytes, base64 | present; no format check. Without it the Worker answers 500 |
| `relayMode` | no | unset (default `ws`) | `turn`, `ws` or `both` |
| `turnKeyId`, `turnKeyApiToken` | only in `turn` or `both`, secret | unset | both required in `turn` or `both`; both must stay unset in `ws` |
| `stunUrls` | no | unset (default `stun:stun.cloudflare.com:3478`) | none |
| `compatibilityDate` | no | unset (default `2026-11-01`, as in `signal/wrangler.jsonc`) | none |
| `appliedMigrationTag` | no | unset on the first deploy, then `v1` | a tag of the program's migration chain, which holds only `v1` on 2026-12-18 |
| `wafRequestsPerPeriod` | no | unset (default 15) | a positive integer: requests per 10 seconds and IP address before the WAF rule blocks for 10 seconds |
