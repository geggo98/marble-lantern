# Online mode: deploy and publish runbook

- **Status:** written on 2026-12-18; revised on 2026-12-19 for the app Worker and for the [link from the offline build](#link-the-offline-build-to-the-network-version); revised on 2026-12-26 for the go-live: the owner's decisions of that day ([Open decisions](#open-decisions)), the merge of `feat/online-mode` into `main`, the separate Cloudflare token, and the test of the EU jurisdiction. On 2026-12-26 the owner created the separate token and checked three settings of the zone (pre-flight steps 9 and 10). Nothing was deployed, and no step had touched Pulumi Cloud.
- **Readers:** the project owner and the assistant, together in one session at the end of phase P7.
- **Kind:** how-to, with reference sections for the facts that the steps need.

**TL;DR:** This runbook takes the online mode live on Cloudflare: first the signalling Worker, then the network build, which a second Worker serves as static assets. The [go-live checklist](#go-live-checklist) gives the order and names who does each step; the chapters after it hold the commands and the expected results. The assistant prepares and checks. The owner runs every step that publishes code or changes a shared system: `git push`, `just pulumi-up`, the Cloudflare token, DNS ([Who does what](#who-does-what)). The owner decided the open points on 2026-12-26, except four questions of ADR 0007 ([Open decisions](#open-decisions), item 17, part (c)). [Kill switch and rollback](#kill-switch-and-rollback) says how to stop the service. [Cost watch](#cost-watch) says why the worst case on Workers Free is an outage until 00:00 UTC, not a bill.

## Contents

- [Go-live checklist](#go-live-checklist)
- [Terms](#terms)
- [Who does what](#who-does-what)
- [Bring the service commits to `main`](#bring-the-service-commits-to-main)
- [Pre-flight checklist](#pre-flight-checklist)
- [Cloudflare token: scopes and blast radius](#cloudflare-token-scopes-and-blast-radius)
- [The network build: origin and app Worker](#the-network-build-origin-and-app-worker)
- [Deploy the stack](#deploy-the-stack)
- [Post-deploy checks](#post-deploy-checks)
- [Kill switch and rollback](#kill-switch-and-rollback)
- [Cost watch](#cost-watch)
- [Publish the network build](#publish-the-network-build)
- [Link the offline build to the network version](#link-the-offline-build-to-the-network-version)
- [Open decisions](#open-decisions)
- [Appendix: stack configuration keys](#appendix-stack-configuration-keys)

## Go-live checklist

One row per step, in this order. The linked section holds the commands and the expected result. If a result differs from the expected one, stop at that row; the owner decides how to go on.

**Before the session**

| # | Who | Step | Section |
|---|---|---|---|
| 1 | owner | Answer the open questions 4 to 7 of ADR 0007. Question 4 is needed before row 9, because the build stops without the name of the supervisory authority. Questions 5 to 7 are needed before row 3 if an answer changes a text of the app, otherwise before row 17. The other open items were decided on 2026-12-26 | [Open decisions](#open-decisions), item 17, part (c) |
| 2 | assistant | Merge `main` of the infrastructure repository into its feature branch and run its tests. This comes before row 5, which changes a file that `main` has re-encrypted. Merged on 2026-12-26; still open: install the packages and run the tests again | [Pre-flight](#pre-flight-checklist), step 4 |
| 3 | assistant, then owner | The assistant scans the commits of `feat/online-mode` that are not on `main` yet. The owner reviews them, brings them to `main` and pushes | [Bring the service commits to `main`](#bring-the-service-commits-to-main) |
| 4 | assistant | Check out the pushed `main`, run the suites, check both repositories | [Pre-flight](#pre-flight-checklist), steps 1 to 3 and 6 |
| 5 | owner | Create the separate Cloudflare token and add it to the secrets file. Done on 2026-12-26; still open: check its expiry date and that the secrets file is committed | [Pre-flight](#pre-flight-checklist), step 9 |
| 6 | owner | Check the zone, the operator values file and the contact address. The settings that add something to the pages are off since 2026-12-26; still open in the zone: the plan, the DNS records and the rate-limiting rules | [Pre-flight](#pre-flight-checklist), steps 10 and 11 |
| 7 | owner | Test on Cloudflare whether the Free plan accepts the EU jurisdiction; delete the test Worker | [Pre-flight](#pre-flight-checklist), step 12 |
| 8 | assistant, then owner | The assistant picks three rate-limit IDs; the owner checks in the dashboard that no other Worker uses them | [Pre-flight](#pre-flight-checklist), step 8 |
| 9 | assistant | Build the bundle of the signalling Worker and the network build | [Pre-flight](#pre-flight-checklist), steps 7 and 11 |

**In the session**

| # | Who | Step | Section |
|---|---|---|---|
| 10 | owner | Set the configuration of the signalling Worker; read the preview with the assistant; run `just pulumi-up` | [Deploy the stack](#deploy-the-stack), steps 1 to 5 |
| 11 | assistant, after the owner's yes to each `just` command | Record the migration tag, preview again, check that the Worker answers, commit the configuration | [Deploy the stack](#deploy-the-stack), steps 6 to 9 |
| 12 | owner | Merge the infrastructure branch and push it | [Deploy the stack](#deploy-the-stack), step 10 |
| 13 | assistant and owner | Edge checks P7-1 to P7-4: the assistant runs the test client, the owner reads the dashboard | [Post-deploy checks](#post-deploy-checks) |
| 14 | owner | Set the configuration of the app Worker; read the preview with the assistant; run `just pulumi-up` | [Publish the network build](#publish-the-network-build), steps 1 to 4 |
| 15 | assistant, then owner | The assistant checks the served files and commits the configuration; the owner checks the dashboard and pushes | [Publish the network build](#publish-the-network-build), steps 5 and 6 |
| 16 | owner | Device tests on the live address, while nothing links to it | [Device tests](#device-tests-p7-6-and-the-smoke-test) |

**Go live**

| # | Who | Step | Section |
|---|---|---|---|
| 17 | assistant, then owner | The assistant commits the address for the offline build; the owner publishes it. With this link the online mode is public | [Link the offline build to the network version](#link-the-offline-build-to-the-network-version) |

## Terms

- **Owner:** the project owner. The owner holds the Cloudflare login, the GitHub account, the SSH key that decrypts the secrets of the infrastructure repository, and every decision of this runbook.
- **Assistant:** the AI coding agent that works with the owner in the session.
- **Service repository, `<service>`:** this repository. `<service>` is the path of a clean checkout of the commit that is deployed ([Pre-flight](#pre-flight-checklist), step 1).
- **Infrastructure repository, `<infra>`:** the owner's separate repository that provisions Cloudflare resources with Pulumi ([ADR 0005](adr/0005-signalling-hosting-cloudflare-vs-ionos.md), section "Terms"; its name stays out of this repository). `<infra>` is the root of its checkout that holds the provisioning program `<infra>/infra/src/halma-signal.ts` and the recipes in `justfile`. Until [Deploy the stack](#deploy-the-stack), step 10, only the infrastructure feature branch holds the program and its `halmaSignal:` keys, so `<infra>` is a checkout of that branch. Three of its commits matter here: `1d78b99` of 2026-12-19 adds the app Worker ([The network build](#the-network-build-origin-and-app-worker)), `c6729e0` of the same day sets the Content Security Policy per page, and `9bb2570` of 2026-12-26 adds the separate token and the key for the EU jurisdiction. The working notes `<infra>/infra/halma-signal-notes.md` hold the facts that this runbook uses.
- **sops:** the tool that keeps the secrets of `<infra>` encrypted in `<infra>/secrets/infra.enc.yaml`; the owner's SSH key decrypts it.
- **Stack:** the Pulumi stack `prod` in Pulumi Cloud. The program declares the four resources of the Worker, and the Pulumi provider `halma-cloudflare` that creates them, only when the configuration key `halmaSignal:enabled` is `true`.
- **Bundle:** the built Worker, `index.js`, that `wrangler deploy --dry-run` writes. Pulumi uploads it.
- **`<zone>`:** the owner's DNS zone for both Workers. Only the first labels of the two host names stand in this runbook. The zone stays a placeholder, so that no full host name enters this repository ([ADR 0007](adr/0007-online-consent-and-privacy-notice.md#operator-identification), "Operator identification").
- **`<signal host>`, `<signal URL>`:** the host name `lantern-signal.<zone>` of the signalling Worker, and `wss://<signal host>/v2/ws`, the stack output `halmaSignalWssUrl`.
- **Offline build, network build, server engines build:** the builds of the web UI, as defined in [`docs/web-ui.md`](web-ui.md#the-two-modes), "The two modes" (owner's terms of 2026-12-19). The offline build is the static site on GitHub Pages, without the online mode. The network build, also called the network version, is the same site built with `VITE_ML_SIGNAL_URL`; it holds the opt-in **online mode**. The server engines build, the Hilla app, plays no part in this runbook.
- **App Worker:** the second Worker of the stack, which serves the files of the network build as static assets on `<host>` (resources `halma-app*` of `<infra>`).
- **`<app origin>`, `<host>`:** the web origin that serves the network build, written `https://<host>` ([ADR 0006](adr/0006-online-crypto-suite-and-threat-model.md#key-storage), decision D12). `<host>` is `lantern.<zone>`, the custom domain of the app Worker.
- **P7-1 to P7-6:** the checks of the [signalling spec](plans/2026-12-06-signal-worker.spec.md#checks-for-phase-p7), section "Checks for phase P7". **M1 to M7:** the manual tests of the [transport spec](plans/2026-12-08-online-transport.spec.md#testing-strategy), section "Testing strategy".
- **Test deployment, public deploy:** as in [ADR 0008](adr/0008-relay-mode-websocket-default.md), section "Terms": a deployment that no player uses, and the first deployment that serves players.
- **Abbreviations:** architecture decision record (ADR), in `docs/adr/`; artificial intelligence (AI); Amazon Web Services (AWS); continuous integration (CI), here the GitHub workflows; Domain Name System (DNS); European Union (EU); Internet Protocol (IP); Git Large File Storage (LFS); quick response code (QR), a two-dimensional barcode; Traversal Using Relays around NAT (TURN), where NAT is network address translation; United States dollars (USD); Coordinated Universal Time (UTC); web application firewall (WAF).

## Who does what

| Action | Who |
|---|---|
| Run tests, builds, the bundle build and the scans; read every output | the assistant |
| `just infra-secrets-check`, `just pulumi config ...`, `just pulumi preview ...`, `just pulumi stack output ...` | the owner, or the assistant after the owner says yes to that command |
| `just pulumi-up` | the owner, after both have read the preview |
| Create, change or delete a Cloudflare token; add it to the secrets file of `<infra>` | the owner |
| `wrangler login`, `deploy`, `delete` and `logout` for the test Worker of pre-flight step 12 | the owner |
| DNS records, Workers custom domains in the dashboard, GitHub repository settings, spending limits, notifications | the owner |
| `git push`, a pull request, bringing commits to `main` in either repository | the owner |
| Commits in either repository | the assistant; the owner pushes |

Without the owner's yes to the exact command in this session, the assistant runs none of these:

- a `just pulumi ...` command, a `just pulumi-*` recipe other than `pulumi-install`, or `just infra-secrets-check`;
- a `wrangler` command other than the bundle build of pre-flight step 7;
- `git push`;
- a `gh` command that writes: `pr create`, `pr merge`, `workflow run`, `secret set`, `variable set`, and `api` with `-X POST`, `PUT`, `PATCH` or `DELETE` or with a `-f` or `-F` field (a field makes the request a `POST`).

It creates or changes no Cloudflare token and no DNS record.

- **Origin:** the owner's request of 2026-12-18: "push und deploy (mittels `just`) müssen wir dann am ende gemeinsam machen". In English: push and deploy, with `just`, we do together at the end. Also the owner's instruction for the online mode since 2026-12-06: no push, deploy or Pulumi command runs without a new yes. Neither message is stored in this repository.
- **Rationale:** these actions publish code or change systems that serve players and carry cost. A git revert cannot undo them: pushed history stays public, and a deleted Worker script deletes its Durable Object storage. A token and a DNS record need the owner's Cloudflare login anyway.
- **Limits:** the rule covers this runbook. Reading, testing, local commits and the tests and builds of pre-flight steps 2, 3, 4, 7 and 11 need no yes.

## Bring the service commits to `main`

On 2026-12-25 `feat/online-mode` went into `main` by fast-forward, without a pull request, and `main` was pushed. `origin` is the public GitHub repository, so the online mode has been public source code since that day; on 2026-12-26 `main` and `origin/main` stood at `84e3bd7`. Later commits, such as the texts and tools of 2026-12-26, go the same way before the deploy. The deploy uses the pushed `main` ([Open decisions](#open-decisions), item 10).

1. **Settle the working tree and scan.** The assistant, in the checkout of `feat/online-mode`: `git status --short`. Expected: nothing, or only changes that the owner leaves out. Then [pre-flight](#pre-flight-checklist) step 5. Expected: the results named there.
2. **Review.** The owner reads the commits: `git log --oneline origin/main..feat/online-mode` lists them, and `git rev-list --count origin/main..feat/online-mode` counts them. Note the number for pre-flight step 6. Texts for players and the imprint are among them.
3. **Fast-forward and push.** The owner, in the checkout of `main`:

   ```sh
   git merge --ff-only feat/online-mode
   git push origin main
   ```

   Name the branch only: no `--tags`, no `--mirror` and no tag name ("Never push the safety tags" below). Expected: both commands exit 0, `git rev-parse main origin/main feat/online-mode` prints one hash three times, and `git ls-remote --tags origin` still prints nothing. If the merge refuses, `main` has commits of its own: the assistant merges `main` into `feat/online-mode`, and this procedure starts again.
4. **Watch the Pages run.** The push starts `pages.yml`, which tests and publishes the offline build, without the online mode and, while `ML_ONLINE_APP_URL` is unset, without the link. Expected: the run passes. The run for `84e3bd7` took 1 hour 25 minutes on 2026-12-25. If it fails, repair the cause and start again at step 1; nothing is deployed until then.
5. **Start the CI by hand.** `ci.yml` runs on pull requests and on request only, so a fast-forward push starts none of its jobs. The owner, or the assistant after a yes: `gh workflow run ci.yml --ref main`. Expected: the three jobs "Java build and tests", "Web build and tests" and "Action pins, workflow analysis, secret scan" pass. The job "Dependency review" runs only on pull requests. A failed job stops the deploy as in step 4.

The network build does not come from `main` on GitHub: [Publish the network build](#publish-the-network-build) uploads the local build of pre-flight step 11.

**Dependabot.** The fixes of 2026-12-19 for the 8 alerts of that day are in `main` since 2026-12-25 ([`docs/supply-chain.md`](supply-chain.md#dependabot-fixes-of-2026-12-19), section "Dependabot fixes of 2026-12-19"). On 2026-12-26 GitHub reported no open alert (`gh api`: 13 alerts, all fixed). Four Dependabot pull requests with version updates are open; their CI runs failed, and the go-live does not need them.

Scan before every push:

- **Origin:** the owner's rule that the repository becomes public, so it holds no personal names, e-mail addresses or host names ([ADR 0007](adr/0007-online-consent-and-privacy-notice.md#operator-identification), "Operator identification"; the repository records no date for it). Also the owner's global rule on third-party data and internal infrastructure, which asks for a search by format, not by keyword; it is not stored in this repository.
- **Rationale:** a pushed commit stays in the public history; a later clean-up needs a rewrite of the history and a force push. Identifiers such as an account ID carry no keyword, so only a scan by format finds them.
- **Limits:** the scan finds what its patterns describe; a name that matches none of them passes. The author lines of the commits carry the owner's git identity, which `main` already publishes; the scan of the messages reads `%B` only.

Never push the safety tags. The history of the service branch was rewritten on 2026-12-19 and again on 2026-12-22, before its first push. The two local tags `backup/pre-rewrite-2026-12-19` and `backup/pre-structure-2026-12-22` hold the old histories. While one of them exists, never push this repository with `--tags` or `--mirror`, and never name a tag in a push. After the first rewrite, commit `4cb934a` changed 245 citations of 69 old hashes in 28 files of the docs to the new hashes; an old hash resolves only through a tag. The owner decides whether to delete the tags. If yes, these commands, in any checkout of this repository, delete the old commits locally:

```sh
git tag -d backup/pre-rewrite-2026-12-19 backup/pre-structure-2026-12-22
git reflog expire --expire=now --all
git gc --prune=now
```

- **Origin:** the history rewrites of 2026-12-19 and 2026-12-22 and the safety tags that they left. On 2026-12-26 both tags existed, and no decision to delete them was recorded.
- **Rationale:** a push of a tag publishes the old history beside the new one, and a pushed commit stays public ("Scan before every push" above). `--tags` pushes every local tag and `--mirror` pushes every local ref, the stash included, so both carry the tags. The plain branch push of step 3 does not carry them, because no branch contains them (pre-flight step 5).
- **Limits:** the rule applies while a tag exists in any checkout of this repository. `git reflog expire --expire=now --all` also deletes every stash entry except the newest. Git keeps older stash entries only in the reflog of the stash ref (git documentation of `git stash`). On 2026-12-26 there was one entry. `git gc` keeps every commit that a branch, a worktree or the stash still references.
- **Expiry:** the rule ends when both tags are deleted and `git gc --prune=now` has run.

## Pre-flight checklist

Run these steps before the session. The [go-live checklist](#go-live-checklist) gives their order. It differs from the order of the numbers, which other documents cite: step 4 comes first, and step 5 belongs to [Bring the service commits to `main`](#bring-the-service-commits-to-main). The assistant runs steps 1 to 8, the owner steps 9, 10 and 12. Step 11 has a part for each. Every command runs in zsh on the owner's Mac.

1. **Check out the service commit clean.** `<commit>` is the tip of `main` after [Bring the service commits to `main`](#bring-the-service-commits-to-main) ([Open decisions](#open-decisions), item 10). From any checkout of this repository:

   ```sh
   git fetch origin
   git rev-parse origin/main
   git worktree add --detach /Users/Shared/ml-deploy <commit>
   ```

   `<service>` is then `/Users/Shared/ml-deploy`. Expected: `git -C /Users/Shared/ml-deploy status --short` prints nothing. Keep this directory after the session: [Publish the network build](#publish-the-network-build), step 2, writes its path into the stack configuration, and from then on every preview and every `up` needs it ([Kill switch and rollback](#kill-switch-and-rollback)). `$TMPDIR` is therefore the wrong place, because macOS may empty it. A build in `/Users/Shared` was not tried.

2. **Run the signalling suite.** In `<service>/signal`:

   ```sh
   devenv shell -- npm ci --ignore-scripts
   devenv shell -- npm test
   devenv shell -- npm run typecheck
   ```

   Expected: each command exits 0 and Vitest reports 0 failed. On 2026-12-26, at commit `ec03210`, 906 tests in 50 files passed. Use the npm of devenv: `signal/.npmrc` needs npm 11.10 or newer ([supply-chain policy](supply-chain.md), "Limits").

3. **Run the web suites.** In `<service>`:

   ```sh
   devenv tasks run --mode single web:ci
   (cd web && devenv shell -- npm run test:integration)
   (cd web && devenv shell -- npx playwright test -c playwright.online.config.ts --project=chromium --project=firefox)
   ```

   Expected: each command exits 0. `web:ci` is the check of the Pages job; it needs the real `rows2.bin` (not a Git LFS pointer), and its browser step took 53 minutes in CI on 2026-11-23 (comment in `.github/workflows/pages.yml`). Neither GitHub workflow runs `signal/`, the integration tests or `playwright.online.config.ts` (read on 2026-12-26), so this step and step 2 are the only gate for the online code.

4. **Bring the infrastructure branch up to date and run its tests.** The merge ran on 2026-12-26 without a conflict: commit `e2fe47e` on the feature branch of `<infra>`, which was 77 commits behind `main` until then. Run this step all the same. `main` may have new commits, and the merge changed the lock file. Its new packages are not installed yet: `protobufjs` 7.6.6 instead of 7.6.5, `semver` 7.8.6 instead of 7.8.5. Finish this step before step 9 adds a secret to `secrets/infra.enc.yaml`. `main` re-encrypted that file on 2026-12-19, and git cannot merge two versions of an encrypted file. In `<infra>`:

   ```sh
   git merge main
   git rev-list --left-right --count main...HEAD
   just pulumi-install
   (cd infra && pnpm test)
   ```

   Merge, and do not rebase: this runbook and the working notes cite commit hashes of the branch. If `pnpm` is not on the PATH, prefix the last two commands: `nix develop --no-pure-eval -c just pulumi-install` and `nix develop --no-pure-eval -c zsh -c 'cd infra && pnpm test'` (the shell provides `pnpm`, checked on 2026-12-26; the install itself was not run). Expected: the merge reports no conflict, or `Already up to date.`; the second command prints `0` on the left; after the install, `ls infra/node_modules/.pnpm` lists `protobufjs@7.6.6` and `semver@7.8.6`, or newer versions if `main` has changed the lock file again; the tests report `fail 0`. The tests alone do not show a missing install: on 2026-12-26, after the merge, 87 tests passed with the old packages.

5. **Scan what the push makes public.** Run this step before the push of [Bring the service commits to `main`](#bring-the-service-commits-to-main); after the push the range is empty. The repository is public on GitHub (`gh repo view`, 2026-12-18), so every commit of the push becomes public. In any checkout of this repository:

   ```sh
   git fetch origin
   git diff --no-ext-diff origin/main...feat/online-mode > "$TMPDIR/online.diff"
   git log --format='%H%n%B' origin/main..feat/online-mode > "$TMPDIR/online.log"
   perl -ne '$a++ if /^\+(?!\+\+ )/; $f++ if /^diff --git /; END { print "files $f, added lines $a\n" }' "$TMPDIR/online.diff"
   ```

   Expected: a count above zero. On 2026-12-26, at commit `ec03210`, it printed `files 27, added lines 897`. A count of zero means that the scans below see nothing (`--no-ext-diff` is needed when git has an external diff program). Then:

   ```sh
   # e-mail addresses on added lines
   perl -ne 'next unless /^\+(?!\+\+ )/; print if /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/' "$TMPDIR/online.diff"
   # 32-digit hex strings (the format of a Cloudflare account or zone ID), outside lock files, fuzz corpora and test vectors
   perl -ne 'if (/^\+\+\+ b\/(\S+)/) { $f = $1; next } next unless /^\+/; next if $f =~ /lock|corpus|vectors/; print "$f: $_" if /\b[0-9a-f]{32}\b/' "$TMPDIR/online.diff"
   # the owner's own names, handles, zones, host names and the file names of the owner's keys: the owner types the pattern into the shell, never into a file
   read -r 'PRIVATE_RE?pattern: '
   PRIVATE_RE="$PRIVATE_RE" perl -ne 'print if /^\+(?!\+\+ )/ && /$ENV{PRIVATE_RE}/i' "$TMPDIR/online.diff"
   PRIVATE_RE="$PRIVATE_RE" perl -ne 'print if /$ENV{PRIVATE_RE}/i' "$TMPDIR/online.log"
   # secrets in the whole history (gitleaks), and checks of the GitHub workflows; needs GITHUB_TOKEN or a login of gh
   devenv tasks run ci:security
   ```

   Expected: no e-mail line and no hex line, as on 2026-12-26 at `ec03210`; no line for the owner's pattern; the last command exits 0. The first labels `lantern` and `lantern-signal` stand in this runbook on purpose ([Terms](#terms), `<zone>`).

   Every other line is a finding: stop and show it to the owner before any push. The lines come from commits, so a new commit that replaces the value is not enough; the value stays in the history unless the owner decides to rewrite the unpushed commits. The two files can hold real data of the owner; delete them after the scan: `rm "$TMPDIR/online.diff" "$TMPDIR/online.log"`.

   Then list the refs that must stay local. Two local safety tags hold old histories of the service branch ([Bring the service commits to `main`](#bring-the-service-commits-to-main), "Never push the safety tags"):

   ```sh
   git for-each-ref --format='%(refname)' | perl -ne 'print unless m{^refs/(heads|remotes)/}'
   git branch -a --contains backup/pre-rewrite-2026-12-19
   git branch -a --contains backup/pre-structure-2026-12-22
   git ls-remote --tags origin
   git config --get-regexp '^(push\.followtags|remote\.origin\.(mirror|push|tagopt))$'
   ```

   Expected, as on 2026-12-26: the first command prints the three refs below, and none of them may be pushed. The other commands print nothing: no branch carries an old history, `origin` has no tag, and no setting pushes tags or all refs.

   ```text
   refs/stash
   refs/tags/backup/pre-rewrite-2026-12-19
   refs/tags/backup/pre-structure-2026-12-22
   ```

   Any other line is a finding: show it to the owner before any push. After the owner has deleted a tag, the first command no longer prints it, and the command that names it fails with `malformed object name`.

6. **Check the git state of both repositories.** The first four commands run in any checkout of this repository:

   ```sh
   git fetch origin
   git rev-parse <commit> main origin/main
   git rev-list --count origin/main..feat/online-mode
   git rev-list --count 84e3bd7..<commit>
   git -C <infra> status --short
   git -C <infra> merge-base --is-ancestor 9bb2570 HEAD; echo $?
   git -C <infra> rev-list --left-right --count main...HEAD
   ```

   Expected:
   - `<commit>`, `main` and `origin/main` have the same hash;
   - the first count is `0`: every commit of the service branch is pushed;
   - the second count equals the number of commits that the owner reviewed in [Bring the service commits to `main`](#bring-the-service-commits-to-main), step 2. `84e3bd7` is the commit that `main` held on 2026-12-26 before that push. A higher number means commits that nobody reviewed: stop and show them to the owner (`git log --oneline 84e3bd7..<commit>`);
   - `<infra>` has no uncommitted change;
   - the ancestor check prints `0`: the branch holds the app Worker, the policy per page and the separate token. Any other number is a stop sign;
   - the last command prints `0` on the left; otherwise repeat step 4.

7. **Build the bundle.** In `<infra>`:

   ```sh
   OUT="$PWD/infra/.halma-signal-bundle"; rm -rf "$OUT"
   (cd <service>/signal && devenv shell -- npm ci --ignore-scripts \
     && env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_API_KEY XDG_CONFIG_HOME="$(mktemp -d)" WRANGLER_SEND_METRICS=false \
        devenv shell -- npx --no-install wrangler deploy --dry-run --outdir "$OUT")
   ls -l "$OUT"; shasum -a 256 "$OUT/index.js"
   ```

   The empty config directory and the removed token variables hide any stored wrangler login, so the command cannot deploy: without `--dry-run` it stops at the login (inference; not tried). Wrangler 4.166.0 reads its login on macOS from `XDG_CONFIG_HOME` when that is set (read in its `cli.js` on 2026-12-18). Expected: the output ends with `--dry-run: exiting now.`; wrangler asks for no login; the directory holds `index.js`, `index.js.map` and `README.md` only. Run the commands twice: both runs give the same hash, as two builds of commit `56caa29` did on 2026-12-18 (58,010 bytes). Two different hashes are a stop sign: find out why before the deploy. The hash of that day no longer applies, because four later commits change `signal/src` (`ca7cad1`, `149dccd`, `845629b`, `18d95d8`). Write the new hash down; step 8 of [Deploy the stack](#deploy-the-stack) records it. `infra/.halma-signal-bundle/` is in the `.gitignore` of `<infra>`.

8. **Collect the configuration values.** For each key of [the appendix](#appendix-stack-configuration-keys) that [Deploy the stack](#deploy-the-stack), step 3, sets, the value follows from [Open decisions](#open-decisions). Two values are not known in advance: the pepper is generated in that step, and the assistant picks the three rate-limit IDs now:

   ```sh
   perl -e 'my %s; $s{1_000_000 + int rand 9_000_000} = 1 while keys %s < 3; print "$_\n" for sort keys %s'
   ```

   Expected: three different numbers of seven digits. The owner opens each existing Worker of the account in the dashboard and checks that none has a rate-limit binding with one of these numbers; two bindings with the same `namespace_id` in one account share their counters ([Cloudflare docs, rate-limit binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/), read on 2026-12-26).

9. **Create the Cloudflare token.** The owner, after step 4:

   1. Create an API token in the Cloudflare dashboard (My Profile, API Tokens) with the four permissions of [Cloudflare token: scopes and blast radius](#cloudflare-token-scopes-and-blast-radius) (Workers Scripts Edit, Workers Routes Edit, Zone WAF Edit, Zone Read), limited to the one account and to `<zone>`, with the expiry date 2027-12-26. The existing token stays as it is.
   2. Add it to the secrets file. The second command asks for the value, so the token does not reach the shell history:

      ```sh
      cd <infra>/infra
      secretspec set --reason "add the Halma Cloudflare token" HALMA_CLOUDFLARE_API_TOKEN
      cd .. && just infra-secrets-check
      ```

      Expected: exit 0, and the output names `HALMA_CLOUDFLARE_API_TOKEN` as present. Read that line: the secret is optional, so the check also exits 0 without it. The prompt was not tried; `secretspec` 0.21.0 passed a test with a throwaway file on 2026-12-26.
   3. Commit `secrets/infra.enc.yaml` on the feature branch of `<infra>`.

   State on 2026-12-26: the token exists, the secrets file on the feature branch of `<infra>` holds it, and `just infra-secrets-check` reports `HALMA_CLOUDFLARE_API_TOKEN` as present. Two things are not confirmed. The owner checks in the dashboard that the token expires on 2027-12-26, and in `<infra>` that `git status --short secrets/` prints nothing.

   A clean `preview` does not prove the token ([Deploy the stack](#deploy-the-stack), step 5).

10. **Check the zone.** The host names are decided: `<signal host>` is `lantern-signal.<zone>`, `<host>` is `lantern.<zone>`. The owner checks three things in the Cloudflare dashboard: `<zone>` is on the Free plan, it has no DNS record for either host name, and it has no rate-limiting rule. Expected: all three hold. An existing record or rule collides with the deploy; the owner decides first whether it can go. The deploy itself adds one rate-limiting rule, which applies to the path `/v2/ws` on every host of `<zone>`; a zone has one ruleset of this kind.

    Then the owner checks three settings of `<zone>`, because the privacy notice says that the app sets no cookies and contains no analytics ([ADR 0007](adr/0007-online-consent-and-privacy-notice.md#consequences), "Additions of Cloudflare to the page"):

    - **Web Analytics** (real user monitoring) is off. Cloudflare enables it by default for "all free domains" since 2025-10-15 ([Cloudflare blog](https://blog.cloudflare.com/the-rum-diaries-enabling-web-analytics-by-default), read on 2026-12-26), so a zone can have it on although nobody switched it on.
    - **Bot Fight Mode** is off. It would write a script into the pages and set the cookie `cf_clearance`. It may also stop the test client of [Post-deploy checks](#post-deploy-checks) (inferred).
    - **Network Error Logging** is off.

    State on 2026-12-26: all three are off, read by the owner in the dashboard. The setting "Share site and page insights", which tells search and AI services about the pages of the zone, is off too. A request from outside to `www.<zone>` got neither a `NEL` nor a `Report-To` header on the same day. That says nothing about `<host>`, which does not exist yet, so step 5 of [Publish the network build](#publish-the-network-build) checks the headers there after the deploy.

    Where the dashboard shows the three settings was not recorded. Each one applies to the whole zone. If another site of the zone needs one of them, stop: the owner decides. If the setting stays on, heading 3 of the privacy notice changes first, and the go-live starts again at row 3 of the [go-live checklist](#go-live-checklist).

11. **Check the operator values file and build the network build.** The values stand in a JSON file outside every git working tree, for example `~/.config/ml-online/privacy-values.json`. If the file does not exist yet, the owner writes it. It maps each placeholder of [`docs/online-privacy-page.md`](online-privacy-page.md), section "For maintainers", to an English and a German value:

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

    The owner reads all six values. `<host of the app>` must name Cloudflare, because the texts around it do. The owner sends a message to the contact address and checks that it arrives: the imprint publishes this address.

    Then the assistant builds the network build with the file, without opening it. Check 7 of `scripts/web/build.zsh` (`web/tooling/privacy-release-check.ts`) checks the file, and it runs only in a signal-URL build. In `<service>`, after steps 3 and 10:

    ```sh
    BASE_PATH=/ VITE_ML_SIGNAL_URL=wss://<signal host>/v2/ws ML_PRIVACY_VALUES_FILE="$HOME/.config/ml-online/privacy-values.json" \
      devenv tasks run --mode single web:build
    ```

    Use the real `<signal host>`: `<service>/web/dist` is then the network build that [Publish the network build](#publish-the-network-build) uploads. Expected: exit 0, and stderr holds `web:build: privacy values ok (<n> chunks scanned, no placeholder in angle brackets left)`. The check fails in four cases: the variable is unset, the path lies inside the working tree, a placeholder has no value, or a chunk still holds a placeholder. The file holds the operator's personal data; it never enters a repository. Run no other web build in `<service>`: it would overwrite `web/dist`.

12. **Test the EU jurisdiction.** The owner deploys a throwaway Worker, reads its answer and deletes it: steps 1 to 6 of [`signal/README.md`](../signal/README.md#test-whether-the-free-plan-accepts-eu), section "Test whether the Free plan accepts eu", in `<service>/signal`. This comes before the first deploy, because a later change of the jurisdiction starts with a new, empty Durable Object.

    | The probe answers | Then |
    |---|---|
    | `eu` starts with `ok:` | set `halmaSignal:doJurisdiction` to `eu` in [Deploy the stack](#deploy-the-stack), step 3 |
    | `plain` starts with `ok:` and `eu` with `failed:`, or the deploy fails with an error about the jurisdiction or the plan | leave the key out; the go-live continues without the EU limit |
    | `plain` starts with `failed:` | the test says nothing; repair the probe and repeat it |

    When the probe is deleted, log out: `devenv shell -- npx --no-install wrangler logout`. No later step needs this login, which reaches far beyond this one Worker (inferred). Expected: the dashboard lists no Worker `jurisdiction-probe`. The assistant records the date, the plan and both strings in `signal/README.md`. That commit changes documentation only: `<commit>` stays the deployed commit, and the new one goes to `main` with the next push.

## Cloudflare token: scopes and blast radius

The Halma resources use an API token of their own (owner's decision of 2026-12-26, [Open decisions](#open-decisions), item 6). The other resources of the stack keep the existing token, `CLOUDFLARE_API_TOKEN`, which gets no new permission. Sources: `<infra>/infra/halma-signal-notes.md`, section "Cloudflare token of the Halma resources", and Cloudflare's documentation, both read on 2026-12-26; nothing was tried against the API.

**Permissions of the separate token:**

| Permission | Scope | Used by |
|---|---|---|
| Account, Workers Scripts, Edit | the one account | the script uploads, the static assets of the app Worker, and the `workers.dev` settings |
| Zone, Workers Routes, Edit | `<zone>` | the Workers custom domains of both Workers |
| Zone, Zone WAF, Edit | `<zone>` | the `http_ratelimit` ruleset |
| Zone, Zone, Read | `<zone>` | the lookup of the zone by its name |

Two of the rows rest on Cloudflare's API reference, checked on 2026-12-26:

- **Asset upload.** The request that starts an upload of static assets accepts a token with "Workers Scripts Write" ([Create Worker Assets Upload Session](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/assets/subresources/upload/methods/create/)). The API reference says "Write" where the token editor says "Edit" (inferred from the names). So the upload needs no permission beyond the first row.
- **Zone lookup.** The program finds `<zone>` by its name, through the request "List Zones". For it the reference names Zone Read ([List Zones](https://developers.cloudflare.com/api/resources/zones/methods/list/)). Without this permission, `preview` may already fail at the lookup.

The labels of the token editor may differ from these names; the exact labels were not looked up.

**How the program gets it.** The secrets file of `<infra>` holds the token under the key `halma_cloudflare_api_token`. `just pulumi` passes it to the `pulumi` process only, as `HALMA_CLOUDFLARE_API_TOKEN`, and the program gives it to the provider `halma-cloudflare`, which creates every Halma resource. If `halmaSignal:enabled` is `true` and the variable is missing, the program stops with an error that names the variable. It does not fall back to `CLOUDFLARE_API_TOKEN`. Not tried: that the explicit token wins over the `CLOUDFLARE_API_TOKEN` in the same process.

**Expiry.** The token is to expire on 2027-12-26 (owner's decision of 2026-12-26). From that day `just pulumi preview` and `just pulumi-up` fail for the Halma resources, while the deployed Workers keep running (both inferred). Before that day the owner creates a new token as in [Pre-flight](#pre-flight-checklist), step 9, and replaces the value in the secrets file. Then the owner deletes the old token. No notice about the date is set up.

**What the permissions allow beyond the two Workers** (from the permission names and the API; none tried):

- Workers Scripts Edit covers every Worker script of the account. A holder can upload, replace and delete any script and change its bindings, secrets and routes. Deleting a script deletes its Durable Object storage. The token editor cannot limit the permission to one script.
- Workers Routes Edit can send any host of the zone to any Worker of the account.
- Zone WAF Edit changes the rulesets of every phase of the zone. A holder can turn off the protection of every host of the zone, or block all its traffic.
- A leak of this token does not reach R2 (Cloudflare's object storage) or the cache settings, and it reaches DNS only through the records that a Workers custom domain creates (inferred). Those rights stay with the existing token. Both tokens lie in one secrets file, so a leak of the owner's sops key reaches both.

**A clean preview does not prove a scope.** For the cache rule, `preview` passed and `up` then failed with 403 "Authentication error" (`<infra>/infra/README.md`, "The API token needs Cache Settings edit").

## The network build: origin and app Worker

**Decision of 2026-12-19.** The owner chose option B of [Open decisions](#open-decisions), item 1: a Cloudflare Worker with static assets serves the network build at `<app origin>`, in the zone of the signalling Worker. Option A, GitHub Pages with a custom domain, is dropped: a repository has one Pages site, and a custom domain would move the offline build away from the Pages project path. The offline build stays on the Pages project path, and `pages.yml` keeps building it without `VITE_ML_SIGNAL_URL`. The only later change of `pages.yml` is the line of [Link the offline build to the network version](#link-the-offline-build-to-the-network-version), step 1.

**The deploy path** is the program of `<infra>`, as of commit `9bb2570` on its feature branch (read on 2026-12-26 in `<infra>/infra/src/halma-signal.ts` and `<infra>/infra/halma-signal-notes.md`, section "The app on a Worker with static assets"). It changes nothing while `halmaSignal:appEnabled` is unset. With `appEnabled` set to `true`:

- The program declares three more resources: the app Worker `halma-app`, its `workers.dev` setting `halma-app-workers-dev` (off, so no second origin serves the same code), and its custom domain `halma-app-domain` on `<host>`.
- The program uploads the files of the directory in `halmaSignal:appDistDir` as static assets. A relative path resolves against `<infra>/infra`. The directory must hold `index.html` and must not hold a `_headers` or `_redirects` file.
- The program writes the response headers itself, from the build. For each HTML page (`index.html` and `join/index.html`) it reads the Content Security Policy from the `<meta>` element of that page and adds `frame-ancestors 'none'`, which a `<meta>` element cannot carry. It sends the result as a header on the paths of that page only, so no path gets two policies. On every path it sends `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin` and a `Permissions-Policy` that turns off camera, microphone, geolocation and nine more device features. Files under `/assets/` are cached for a year; the paths of the HTML pages, `/sw.js` and `/manifest.webmanifest` get `no-cache`.
- The program refuses a build whose root page does not have exactly `connect-src 'self' wss://<signal host>`. An offline build, or a build for another signal host, therefore fails at configuration time.
- `appEnabled` needs `halmaSignal:enabled`. The defaults of `appSubdomain` and `appScriptName` are the decided names `lantern` and `lantern-app`. While `appEnabled` is on, `allowedOrigins` defaults to the app origin, and a set value must contain it.

**What the network build needs** (ADR 0006, D12; `web/tooling/online-build-check.ts`; `scripts/web/build.zsh`):

- `BASE_PATH=/` exactly, because the build is the root of an origin of its own. The shared `<account>.github.io` origin is ruled out, because every site of the account shares its IndexedDB, where the identity keys lie.
- `VITE_ML_SIGNAL_URL` set to `<signal URL>`. The build derives `connect-src` from it (`buildPolicy` in `web/tooling/csp.ts`) and writes the policy into a `<meta>` element, which the app Worker copies into the header of the page.
- `ML_PRIVACY_VALUES_FILE` naming the values file of [Pre-flight](#pre-flight-checklist), step 11.

`build.zsh` stops a signal-URL build without `BASE_PATH=/` or with a URL that is not `wss:`. Since commit `e644274` of 2026-12-18 the consent gate also refuses to go online on `github.io` hosts at run time ([`docs/web-ui.md`](web-ui.md#offline-build)).

### Open points of the app Worker

State on 2026-12-26. Nothing was tried against Cloudflare; the program was tested with mocks only.

1. **The policy of the join page: fixed, not yet seen on Cloudflare.** The first version sent the policy of the root page on every path. A browser enforces the header and the `<meta>` policy together, so it would have blocked the inline script of the join page, and invite links would have failed. Since commit `c6729e0` of `<infra>` (2026-12-19) each page gets its own policy, so the header of `/join/` carries the SHA-256 hash of that script. [Publish the network build](#publish-the-network-build), step 5, checks the header, and device test 2 (M6) checks the page in a browser.
2. **The asset upload.** That `WorkersScript` with `content` and `assets.directory` uploads the files and accepts `assets.config.headers` in the Pulumi Cloudflare provider 6.22.1 is untested. [Publish the network build](#publish-the-network-build), step 5, compares a served file with the local one. A later upload that changes only the assets has a risk of its own. The Pulumi provider wraps Cloudflare's Terraform provider, and there such an apply can end with "Provider produced inconsistent result after apply" for `startup_time_ms` or `etag` ([issue 7446](https://github.com/cloudflare/terraform-provider-cloudflare/issues/7446), [issue 7532](https://github.com/cloudflare/terraform-provider-cloudflare/issues/7532), both read on 2026-12-26). According to the reporters, the upload itself had succeeded. The fix for `etag` was merged on 2026-12-21 for the release after v5.30.0, so the Pulumi provider 6.22.1 of October 2026 cannot hold it (inferred from the dates). Whether Pulumi shows the same error is unknown. The first deploy creates the Worker and is not affected (inferred). [Publish a later build](#publish-a-later-build) says what to do.
3. **The token scope: settled by the documentation, not yet tried.** The upload of static assets needs Workers Scripts Edit, which the separate token gets ([Cloudflare token](#cloudflare-token-scopes-and-blast-radius), "Asset upload").
4. **`notFoundHandling: none`.** A path without a file gets a 404, not `index.html`. The app uses hash routes such as `#/play` and one second page, `/join/`, built from `web/join/index.html`. Invite links have the form `<app URL>join/#i=…` (`web/src/online/crypto/invite.ts`). With `htmlHandling: auto-trailing-slash`, `none` should therefore serve every address that the app writes (by reading on 2026-12-19; not tried). Step 5 of [Publish the network build](#publish-the-network-build) checks `/join/`.
5. **Caching of `/models/`, `/engines/` and `/tables/`: settled.** These files have names without a content hash, and the program sets no `Cache-Control` for them. Cloudflare's default for static assets is `public, max-age=0, must-revalidate` (Cloudflare docs, read on 2026-12-26). A browser therefore asks for the current version each time, and an update reaches it.
6. **Cost of the app Worker: settled.** "Requests to static assets are free and unlimited" ([Cloudflare docs, billing of static assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/), read on 2026-12-26). One case remains: a request for a path without a file runs the 404 code of the app Worker and counts as a Worker request (inferred from the program). Such requests share the account's free daily quota with the signalling Worker.

## Deploy the stack

Preconditions: the [pre-flight checklist](#pre-flight-checklist) passed; the bundle of pre-flight step 7 is in `<infra>/infra/.halma-signal-bundle`; the secrets file of `<infra>` holds the separate token (pre-flight step 9). This section deploys the signalling Worker only; `halmaSignal:appEnabled` stays unset until [Publish the network build](#publish-the-network-build). Every command runs in `<infra>`, the checkout of the infrastructure feature branch ([Terms](#terms)). Each `just pulumi ...` call decrypts `<infra>/secrets/infra.enc.yaml` with the owner's sops key, builds the program with `tsc`, and passes five secrets to the `pulumi` process only: `PULUMI_ACCESS_TOKEN`, `CLOUDFLARE_API_TOKEN`, `HALMA_CLOUDFLARE_API_TOKEN` and two AWS keys. When `pulumi` or `pnpm` is not on the PATH, the recipe runs inside `nix develop`.

1. **Check the secrets.** `just infra-secrets-check`. Expected: exit 0; it reports that the five keys exist, `HALMA_CLOUDFLARE_API_TOKEN` among them, and prints no value.

2. **Install the program's packages** if `<infra>/infra/node_modules` is missing: `just pulumi-install`. Expected: exit 0.

3. **Set the configuration.** `just pulumi config set` writes each key into `<infra>/infra/Pulumi.prod.yaml`, and every later run needs all of them. That file is public; the owner allowed the values that are not secret there ([Open decisions](#open-decisions), item 5). `enabled` goes last, so that the program does not validate a half-set stack:

   ```sh
   just pulumi config set halmaSignal:bundleDir .halma-signal-bundle
   just pulumi config set halmaSignal:scriptName lantern-signal
   just pulumi config set halmaSignal:zone <zone>
   just pulumi config set halmaSignal:subdomain lantern-signal
   just pulumi config set halmaSignal:allowedOrigins https://lantern.<zone>
   just pulumi config set halmaSignal:rlConnectNamespaceId <id 1>
   just pulumi config set halmaSignal:rlTurnNamespaceId <id 2>
   just pulumi config set halmaSignal:rlMailboxNamespaceId <id 3>
   openssl rand -base64 32 | just pulumi config set --secret halmaSignal:rlPepper
   just pulumi config set halmaSignal:enabled true
   just pulumi config
   ```

   If pre-flight step 12 showed that the free plan accepts `eu`, also run `just pulumi config set halmaSignal:doJurisdiction eu`, before the first `up`.

   Expected: `just pulumi config` lists every key above; `rlPepper` shows as `[secret]`; `relayMode`, `turnKeyId`, `turnKeyApiToken`, `compatibilityDate`, `appliedMigrationTag` and every `app…` key are absent. Without `relayMode` the program deploys the decided mode `ws`. Pulumi documents stdin as an input for a secret; whether the pipe passes through `just` and `secretspec run` was not tried. If `rlPepper` is missing or empty, run the line without the pipe and paste the output of `openssl rand -base64 32` at the prompt. The pepper is not written down anywhere else.

4. **Preview.** `just pulumi preview --diff`. Read it together. Expected:
   - exactly five creates: the provider `halma-cloudflare`, `WorkersScript` `halma-signal`, `WorkersScriptSubdomain` `halma-signal-workers-dev`, `WorkersCustomDomain` `halma-signal-domain`, `Ruleset` `halma-signal-waf`;
   - three new outputs: `halmaSignalHostname`, `halmaSignalWssUrl` (the `<signal URL>`) and `halmaSignalMigrationTag`;
   - on the script: a `migrations` block with `newTag` `v1` and `newSqliteClasses` `["Rendezvous"]`, and no `oldTag`; this block appears only on the first deploy;
   - on the script, exactly these eight bindings: the Durable Object binding `RENDEZVOUS` with the class `Rendezvous`; the three rate-limit bindings `RL_CONNECT`, `RL_TURN` and `RL_MAILBOX` with the namespace IDs of step 3; `RELAY_MODE` `ws`; `ALLOWED_ORIGINS` with the one origin of step 3; `STUN_URLS` `stun:stun.cloudflare.com:3478`; `RL_PEPPER` as `[secret]`. If step 3 set `doJurisdiction`, a ninth binding `DO_JURISDICTION` `eu`;
   - on the script: no binding `TURN_KEY_ID` or `TURN_KEY_API_TOKEN`, and observability off;
   - no change to any existing resource of the stack.

   If the preview shows anything else, stop and do not run step 5. Stop signs in particular:
   - any `update`, `replace` or `delete` of an existing resource;
   - a conflict on the zone's `http_ratelimit` ruleset: the zone has one already, and it must be imported first;
   - a conflict on a DNS record for `<signal host>`;
   - a validation error that names a `halmaSignal:` key or `HALMA_CLOUDFLARE_API_TOKEN`.

5. **Deploy.** From here until step 10, run every `just pulumi` command only in `<infra>` on the feature branch. The main branch of `<infra>` does not hold the program, so a preview from there shows deletes of `halma-signal-*`; never run `up` there. The owner runs `just pulumi-up` and confirms at Pulumi's prompt only when the plan that it shows equals the preview of step 4. Expected: five resources created, and the three outputs set. If it fails with 403 "Authentication error", the separate token lacks a scope: stop, fix the token (pre-flight step 9), and start again at step 4.

6. **Record the migration tag.**

   ```sh
   just pulumi stack output halmaSignalMigrationTag
   just pulumi config set halmaSignal:appliedMigrationTag v1
   ```

   Expected: the first command prints `v1`. That the provider fills this output was not verified; if it prints nothing, set the key anyway, because the first `up` applied `v1`. Without the key, the next update sends the migration `v1` a second time, which Cloudflare may reject or ignore (not verified).

7. **Preview again.** `just pulumi preview --diff`. Expected: no change, or an in-place update of `halma-signal` that removes the `migrations` block. A `replace` of `halma-signal` is a stop sign: a replacement deletes the Durable Object storage. `protect: true` on the script blocks it, but do not try.

8. **Check the Worker answers.** `curl -sS -o /dev/null -w '%{http_code}\n' https://<signal host>/v2/ws`. Expected: `426` (the Worker refuses a request without `Upgrade: websocket`; measured on the local service on 2026-12-15). Cloudflare issues the certificate and the DNS record of a new custom domain itself and names no duration ([Cloudflare docs, custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/), read on 2026-12-26). While `curl` prints `000`, the name or the certificate is not ready: repeat the command once a minute for at most 15 minutes, then stop (the limit is a choice of this runbook). Then note in `<infra>/infra/halma-signal-notes.md`: the date, the service commit, the bundle hash of pre-flight step 7, and the outputs.

9. **Commit the configuration.** In `<infra>`: commit `<infra>/infra/Pulumi.prod.yaml` whole, and the notes. Expected: one commit; no push. The `rlPepper` value is Pulumi ciphertext (`secure: ...`).

10. **Merge the infrastructure branch.** The owner merges the feature branch of `<infra>` into its main branch and pushes it. From now on `<infra>` is the checkout of that main branch. The bundle is not in git, so the owner copies it from the checkout of the feature branch, `<feature checkout>`, and then checks:

    ```sh
    cp -R <feature checkout>/infra/.halma-signal-bundle <infra>/infra/
    just pulumi-install
    just pulumi preview --diff
    ```

    Expected: the preview shows no change. Without the bundle the program stops with `halmaSignal:bundleDir is not a directory`, and then no preview and no `up` of the whole stack works, not even for other resources (read in `<infra>/infra/src/halma-signal.ts` on 2026-12-26).

## Post-deploy checks

Preconditions: the stack is deployed; the network build is not yet deployed, linked or announced anywhere, so no player uses the deployment, and it counts as the test deployment of the spec. The test clients send `Origin: https://<host>`, the one entry of `allowedOrigins` ([Open decisions](#open-decisions), item 11). The test client for P7-1 to P7-3 is `signal/tools/edge-check.mjs` (added on 2026-12-26; it needs Node and no package). The assistant runs it from the root of `<service>`, one command at a time, from one address; every step below that reads the dashboard is the owner's:

```sh
devenv shell -- node signal/tools/edge-check.mjs <command> <signal URL> https://<host>
```

| `<command>` | Check | Duration |
|---|---|---|
| `p7-1` | the requests of P7-1, step 2 | up to about 1 minute (connect delay) |
| `p7-2` | P7-2, step 2: 20,000 exact pings (`--count`) | not measured on the edge |
| `p7-3a` | P7-3, steps 1 and 2; start it at least 60 seconds after the last connection from this address (P7-3, step 1) | until the first `101`, at most 60 minutes (`--minutes`), one try every 30 s (`--interval`) |
| `p7-3b` | P7-3, step 3 | 10 minutes (`--minutes`), or until the connection is gone |
| `p7-3c` | P7-3, step 4 | about 2 minutes (`--idle`, seconds) plus the connect delay |

Each result line carries the UTC time. Exit code 0 means that the part the client can see passed; the dashboard still decides P7-1, P7-2 and step 3 of P7-3. Exit code 1 means failed or inconclusive, 2 a wrong call, 130 or 143 interrupted. The client cannot resume: an interrupted check starts again.

With exit code 1, the last line reads `<UTC time> FAIL <command>: <reason>`. If the reason starts with `inconclusive:`, the client could not carry out the check in full: the result counts neither as passed nor as failed. Only `p7-3b` and `p7-3c` report it. Three other reasons also mean that the check did not take place: `ninth upgrade before the drop answered ...`, `upgrade answered 429, expected 101` and `error: ...` (for example a network error). In all these cases, wait 60 seconds and run the command once more. If the same reason comes back, record the line; the owner decides how to go on.

On 2026-12-26 all five commands ran against `wrangler dev`. There `p7-3a` ended with `FAIL` after its shortened limit of 2 minutes, because local workerd did not end a dropped socket in that time. That says nothing about the edge. These runs used the client before commit `ac479d5` of the same day, which added the `429` before the drop to `p7-3a` and new inconclusive results to `p7-3b` and `p7-3c`. `signal/test/pure/edge-check.test.ts` tests the changed client against a stand-in server.

Record each result with its date in [`signal/README.md`](../signal/README.md#measured-and-not-measured), section "Measured and not measured". If a check fails, the online mode does not go live until the owner has decided.

### P7-4: deployed values

1. The owner opens the Worker `lantern-signal` in the Cloudflare dashboard and reads its variables, secrets and bindings.
2. `ALLOWED_ORIGINS` holds exactly `https://<host>`.
3. Each rate-limit `namespace_id` differs from the committed placeholders 1001, 1002 and 1003, and from every other `ratelimit` binding of the account. The program checks the placeholders only.
4. `RELAY_MODE` holds `ws` (owner decision R1 of 2026-12-10; ADR 0008, rules 1 and 2).
5. The secrets `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` do not exist.
6. `DO_JURISDICTION` holds `eu` if pre-flight step 12 allowed it; otherwise the variable does not exist.
7. If a value is wrong: correct it with `just pulumi config set`, preview, and let the owner run `just pulumi-up`.

### Condition 1 of ADR 0005: no other route

1. Run `curl -sS -o /dev/null -w '%{http_code}\n' https://lantern-signal.<account subdomain>.workers.dev/v2/ws`. `<account subdomain>` is the account's `workers.dev` subdomain, shown in the dashboard.
2. Expected: anything but `426`, which would mean that the Worker answers there. The exact answer of Cloudflare for a turned-off `workers.dev` route was not checked.

### P7-1: logs are off

1. Note the observability state that the dashboard shows for the Worker.
2. From a test client, open three connections and send one each of `claim`, `subscribe`, `relay`, `mailbox.write` and `turn`. In mode `ws`, `turn` gets `turn_unavailable`.
3. Wait 15 minutes.
4. Pass: the dashboard views of the Worker for logs, invocations, traces and issues show no entry of these requests, and the account has no Logpush job for Workers. The Security Analytics of the zone do not count here: they show the owner a sample of all requests with their IP addresses for up to 31 days on the Free plan, whatever the Worker logs, and the privacy notice says so ([ADR 0007](adr/0007-online-consent-and-privacy-notice.md), row D11).
5. Fail: the owner turns off the setting that wrote the entry in the dashboard at once. Then a developer adds its key to `signal/wrangler.jsonc` and to `<infra>/infra/src/halma-signal.ts`, and extends criterion 21 of the signalling spec to it. Rebuild the bundle (pre-flight step 7), preview, and the owner runs `just pulumi-up`. Then run P7-1 again.

### P7-2: the exact ping is not billed

1. Note the Durable Object requests of the current UTC day in the account's usage figures and in the Durable Object analytics.
2. Send 20,000 exact `{"t":"ping"}` strings on one connection.
3. When the figures have updated, read them again. The delay of the update was not checked.
4. Pass: the pings add about 1 request (the upgrade). Billed at 20 messages to 1 request, they would add about 1,000. The billed usage decides, not the analytics.
5. Fail: the owner decides between keeping the auto-response and removing it ([signalling spec](plans/2026-12-06-signal-worker.spec.md#checks-for-phase-p7), row P7-2).

### P7-3: a dropped connection that never answers the Close frame

Use a raw WebSocket client that never answers a Close frame, from one test address. The result decides whether the account may move to Workers Paid ([Cost watch](#cost-watch)).

1. Open 8 connections and send a claim on each. Try a ninth upgrade from the same address (an addition to the steps of the spec): it must get `429`, because one address may hold at most 8 connections ([signalling spec](plans/2026-12-06-signal-worker.spec.md#connections), "Connections"). Then get each of the 8 dropped with one binary frame (close code 1003).
   - Any other status ends `p7-3a` with `FAIL p7-3a: ninth upgrade before the drop answered <status>, expected 429 from the cap of 8 per address`. Then either the connections do not share one address, or the cap does not hold, and a later `101` would say nothing about the dropped sockets.
   - The `429` does not say which limit refused. The connect rate limiter gives the same answer to every upgrade beyond 20 in 60 seconds from one address (`RL_CONNECT`). `p7-3a` itself makes only 9 upgrades up to this point. So open no other connection from this address in the 60 seconds before `p7-3a` starts; then the `429` comes from the cap (inferred). The pause also keeps the WAF rule out of the result, which blocks an address after 15 requests in 10 seconds.
2. Every 30 seconds, try a ninth upgrade from the same address. The first `101` shows when the platform ended the first dropped socket. Record the time.
3. On one dropped socket, send 1 frame a second for 10 minutes. Read the incoming WebSocket messages in the Durable Object analytics: they show whether the platform delivers and counts the frames of a dropped socket.
   - `p7-3b` exits with 0 only if it wrote all 600 frames. If the connection is gone earlier, it ends with `FAIL p7-3b: inconclusive: the socket was gone after <n> of 600 frames`, and the analytics speak only for the frames before that.
   - The line `the server ended the TCP stream after <n> frames` can appear in both cases, because the client goes on writing for a while. If it appears, compare the analytics with the `<n>` of this line: later frames may never have reached the platform.
   - If the first `101` of `p7-3a` came in less than 10 minutes, a second run of `p7-3b` may be inconclusive for the same cause: the platform ends the dropped connection (inferred). By step 5 that is not a failure. Record the time of the `101` and `<n>` for the owner.
4. Let connection A claim connection ID X, then let connection B claim X, so that the server drops A with code 4000; A never answers. Leave both idle for 2 minutes so that the Durable Object is evicted, then send a claim of X on A's socket. B must stay open.
   - `p7-3c` ends with `FAIL p7-3c: inconclusive: the server ended A's TCP stream, so the claim cannot be shown to arrive` if the platform ends A's connection before the second claim or in the 5 seconds after it. That B is open then proves nothing, because the claim may never have arrived. If the first `101` of `p7-3a` came in less than 2 minutes, a second run will probably end the same way (inferred).
   - It is also inconclusive if B closes while both are idle (`inconclusive: B closed with <code> while idle`).
5. Fail: no dropped socket ends within 1 hour, or step 3 shows billed frames without end, or B is closed in step 4. Finding G2-1 of the [security argument](online-signalling-security-argument.md) stays open, and the owner decides before go-live.

### P7-5: not now

P7-5 checks whether a revoke ends a running TURN allocation. It is needed only before the service runs in relay mode `turn` or `both` ([ADR 0008](adr/0008-relay-mode-websocket-default.md#when-to-switch-back), "When to switch back"). In mode `ws` it waits.

### Device tests (P7-6 and the smoke test)

Preconditions: P7-1 to P7-4 passed; [Publish the network build](#publish-the-network-build) has deployed the network build at `<app origin>`, built with `VITE_ML_SIGNAL_URL` set to `<signal URL>`; nothing links to it yet. The owner runs the tests on this live address ([Open decisions](#open-decisions), item 13). They need two real devices; one is an iPhone, not a simulator.

1. **Build check.** The served page carries the Content Security Policy with the signalling host, in its `<meta>` element and in the header. Run `curl -s https://<host>/ | perl -ne 'print "$1\n" if /connect-src ([^;]+)/'` and `curl -sI https://<host>/ | perl -ne 'print "$1\n" if /^content-security-policy:.*connect-src ([^;]+)/i'`. Expected: `'self' wss://<signal host>` from each.
2. **Pairing on the iPhone (M6).** Scan the QR code of a desktop invite with the iPhone camera. Expected: the join page opens at `<app origin>`, and both devices finish the 6-digit code comparison. This test also shows in a browser that the header policy no longer blocks the join page ([Open points of the app Worker](#open-points-of-the-app-worker), item 1).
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

Every preview and every `up` reads two build directories: the bundle in `<infra>/infra/.halma-signal-bundle` and, while `appEnabled` is `true`, `<service>/web/dist`. Keep both. If one is missing, the program stops, and every case that needs `just pulumi-up` waits until it is rebuilt (pre-flight steps 7 and 11). The dashboard ways of case A need neither.

**A. Stop every new connection, keep the stored data.** Use this when anything goes wrong on the service and the cause is not yet known. The way depends on `halmaSignal:appEnabled`, because the program accepts no `allowedOrigins` without the app origin while `appEnabled` is `true` ([The network build](#the-network-build-origin-and-app-worker)).

*While `appEnabled` is `true`*, that is, from [Publish the network build](#publish-the-network-build) on, the owner acts in the Cloudflare dashboard (not tried):

1. Open the Worker `lantern-signal`, set the variable `ALLOWED_ORIGINS` to `https://off.example.test` (a reserved name that no browser sends) and deploy the change. Expected: every upgrade then gets 403. To see it, the assistant runs `devenv shell -- node signal/tools/edge-check.mjs p7-1 <signal URL> https://<host>` in the root of `<service>`: it ends with exit code 1 and `upgrade answered 403, expected 101`. The new script version restarts the Durable Object, which closes every open socket (inference from ADR 0008, rule 5, which calls a deploy a restart).
2. Run no `just pulumi-up` that updates `halma-signal` while the stop must last. Pulumi does not know the change, and such an update puts the app origin back and ends the stop (inferred).
3. To restore: set `ALLOWED_ORIGINS` back to `https://<host>` in the dashboard and deploy. A preview then shows no change.

*While `appEnabled` is unset or `false`*, the configuration does it:

1. `just pulumi config set halmaSignal:allowedOrigins https://off.example.test` (the program refuses an empty list).
2. `just pulumi preview --diff`. Expected: an in-place update of `halma-signal`, changing only `ALLOWED_ORIGINS`.
3. Owner: `just pulumi-up`. Expected: every upgrade then gets 403, and every open socket closes, as above.
4. To restore: set `allowedOrigins` back to `https://<host>`, preview, up.

If the variable cannot be changed, the owner removes the custom domain of the Worker in the dashboard. The host then stops answering; whether open sockets close was not checked. The Pulumi state no longer matches, and only a later `just pulumi-up` that notices the missing domain creates it again (inferred).

**B. The Durable Object requests keep rising without players** (ADR 0008, rule 5, a proposal of 2026-12-17). On Workers Paid the billing alert shows it; on Workers Free the service refuses requests before 00:00 UTC, and the usage figures in the dashboard show it:

1. Deploy the Worker again: case A does that.
2. If the usage still rises: move the Worker to a Durable Object of a new name. A developer of this repository changes the name `v2` in `idFromName("v2")` of `rendezvousStub` in `signal/src/rendezvous.ts`, and commits. Rebuild the bundle (pre-flight step 7), preview (an in-place update of `halma-signal`; the class `Rendezvous` stays, so no migration step), and the owner runs `just pulumi-up`. The new object starts empty: every pending pairing and the day counters are lost.

**C. Relay mode `turn` or `both` and a TURN cost alarm.** Not part of the first deploy, which runs in mode `ws` without a TURN key. If the mode was switched: delete the TURN key in the Cloudflare dashboard, or set `relayMode` to `ws`, remove `turnKeyId` and `turnKeyApiToken` with `just pulumi config rm`, preview, up ([ADR 0005](adr/0005-signalling-hosting-cloudflare-vs-ionos.md#requirements-for-p7), condition 2).

**D. Turn the online mode off.** Run case A: the signalling Worker then refuses every copy of the network build, also an installed app or a cached tab. The app at `<app origin>` stays and plays offline. An offline build cannot replace it there: the program of `<infra>` refuses a build whose `connect-src` is not the signal host ([The network build](#the-network-build-origin-and-app-worker)). To take the app off `<app origin>` as well, set `halmaSignal:appEnabled false`, preview (three deletes: `halma-app`, `halma-app-workers-dev`, `halma-app-domain`, and no change to `halma-signal`), and the owner runs `just pulumi-up`. The host then stops answering. The players' contacts and saved games stay in their browsers, but no page of that origin can reach them until the app is back. The offline build on the Pages site is not touched.

**E. Roll back the Worker code.** In `<service>`, check out the previous service commit with `git checkout --detach <previous commit>`, rebuild the bundle (pre-flight step 7), preview: an in-place update of `halma-signal` only. Then `just pulumi-up`. `appliedMigrationTag` stays `v1` as long as neither version adds a migration step.

**F. Remove the stack.** Not a rollback, and only on the owner's explicit decision: `halmaSignal:enabled false`, with `appEnabled` off as well, makes the preview show five deletes, the provider included. `protect: true` blocks the delete of the script; removing the protection and deleting the script deletes every stored mailbox.

## Cost watch

**Numbers** (inferred from published prices and limits, read 2026-12-09 and 2026-12-10; none measured on the edge; [ADR 0008](adr/0008-relay-mode-websocket-default.md#the-numbers), "The numbers"):

| Case | Cost |
|---|---|
| An honest relayed game of 30 minutes, mode `ws` | about 25 Durable Object requests: 0.025 % of the free 100,000 a day |
| Worst abuse, mode `ws`, Workers Free plan | 0 USD; the daily request quota runs out and the service refuses requests until 00:00 UTC |
| Worst abuse, mode `ws`, Workers Paid, open connections | about 3,000 billed messages a second at the cap of 1,000 connections: about 1.95 USD a day, about 58 USD in 30 days (corrected on 2026-12-17; before, 1.30 USD a day) |
| One dropped socket whose client never answers the Close frame, at 1,000 frames a second | about 0.65 USD a day; up to 1,000 such sockets can exist at once; no code bounds them (check P7-3) |
| The app Worker, requests for existing files | 0 USD, and no use of the free Worker quota ([Open points of the app Worker](#open-points-of-the-app-worker), item 6) |
| Uptime check of ADR 0005, condition 5, every 5 minutes (not set up) | 288 Worker requests and 288 Durable Object requests a day, under 0.3 % of each free quota |
| Mode `turn` (not deployed) | up to about 75 USD a day without a spending limit, and only under two unconfirmed assumptions |

**The burst close.** Cloudflare bills every frame that reaches the Durable Object, also a frame that the Worker refuses with `rate_limited`. Since commit `483bdc1` of 2026-12-16, more than 10 refusals within 10,000 ms close the connection with code 1008, so an open connection sends at most about 1 refused frame a second on average. The owner confirmed the numbers on 2026-12-18.

**Spending limits are a brake, not a cap.** Cloudflare's page for Durable Objects states that "Messages on WebSocket connections that are already open are not blocked by the limit", and that "a limit does not guarantee a maximum invoice amount" (read 2026-12-10). A limit blocks every Worker or every Durable Object of the account, so it stops the online mode for every player until the next billing period or until the owner raises it. No spending limit covers TURN.

**Notices on Workers Free.** The two notices of Cloudflare that ADR 0005 names probably do not help here (both pages read on 2026-12-26; the owner's account was not checked):

- **Budget alerts** "are available to Pay-as-you-go accounts only" ([Cloudflare docs, budget alerts](https://developers.cloudflare.com/billing/manage/budget-alerts/)). They watch USD. A free quota that runs out costs nothing, so no budget alert fires.
- **Usage notifications** for one product need "a Professional plan or higher" ([Cloudflare docs, usage-based billing](https://developers.cloudflare.com/billing/understand/usage-based-billing/#usage-based-billing-notifications)).

That leaves the external uptime check of ADR 0005, condition 5. The owner decided on 2026-12-26 to start without it ([Open decisions](#open-decisions), item 9).

Rules for the account:

1. The account stays on the Workers Free plan until a free daily limit runs out ([ADR 0005](adr/0005-signalling-hosting-cloudflare-vs-ionos.md#decided-items), item 5). Until external monitoring exists ([Open decisions](#open-decisions), item 9), nothing tells the owner about such a day. The usage figures of the dashboard show it, and games fail.
2. The account moves to Workers Paid only after P7-3 has shown that the platform ends a dropped socket that never answers the Close frame, and within what time (ADR 0008, rule 5).
3. On Workers Paid, the owner sets a spending limit for Workers and one for Durable Objects, each with an e-mail alert below it; ADR 0005 proposes 10 USD a month each. The worst case of open connections reaches 10 USD in about 5 days.
4. If the dashboard offers budget alerts to the account (Manage Account, Billing, Billable Usage), one by e-mail watches the whole bill, 10 USD above the account's other monthly charges (ADR 0005, condition 2). In mode `ws` there is no TURN key, but the alert still shows a cost that nobody expected. On Workers Free the online mode itself costs nothing, so a missing alert is no obstacle there. At a move to Workers Paid, the owner sets it together with the limits of rule 3.

- **Origin:** [ADR 0005](adr/0005-signalling-hosting-cloudflare-vs-ionos.md#requirements-for-p7), conditions 2, 5 and 6, and item 5 of its "Decided items" (decided by delegation on 2026-12-06, revisit after the first tests); [ADR 0008](adr/0008-relay-mode-websocket-default.md#decision), rules 4 and 5. On 2026-12-26 the owner confirmed Workers Free (rule 1). Rule 2 is a proposal of 2026-12-17 that the owner has not decided; it matters only at a move to Workers Paid.
- **Rationale:** on the Free plan an attack only stops the service until 00:00 UTC; on Workers Paid it turns into a bill. The spending limit brakes new connections, but not the frames on open sockets, and P7-3 is the only measurement of how long a hostile open socket can last.
- **Limits:** every number is an inference from prices of December 2026; a price change of Cloudflare changes them ([ADR 0008](adr/0008-relay-mode-websocket-default.md#when-to-switch-back), "When to switch back").

## Publish the network build

Preconditions:

- [Deploy the stack](#deploy-the-stack) is done up to step 10, so `<infra>` is the checkout of its main branch, and P7-1 to P7-4 passed.
- Pre-flight step 11 built the network build in `<service>/web/dist`, from `<commit>` and with the real `<signal URL>`.
- The owner has read the [Open points of the app Worker](#open-points-of-the-app-worker).

Each step names who runs it ([Who does what](#who-does-what)).

1. **Check the build.** The assistant, in `<service>`:

   ```sh
   perl -ne 'print "$1\n" if /connect-src ([^;"]+)/' web/dist/index.html
   ls web/dist/_headers web/dist/_redirects
   ```

   Expected: the first command prints `'self' wss://<signal host>`; the second finds neither file. Any other host is a stop sign: rebuild with pre-flight step 11.

2. **Set the app configuration.** In `<infra>` (the owner, or the assistant after a yes). `appSubdomain` and `appScriptName` stay unset, because their defaults are the decided names `lantern` and `lantern-app`. `appEnabled` goes last:

   ```sh
   just pulumi config set halmaSignal:appDistDir /Users/Shared/ml-deploy/web/dist
   just pulumi config set halmaSignal:appEnabled true
   just pulumi config
   ```

   Expected: the last command lists the two keys above. `allowedOrigins` still holds `https://<host>` from deploy step 3, which is the app origin.

3. **Preview.** `just pulumi preview --diff`. Read it together. Expected:
   - exactly three creates: `WorkersScript` `halma-app`, `WorkersScriptSubdomain` `halma-app-workers-dev`, `WorkersCustomDomain` `halma-app-domain`;
   - two new outputs: `halmaAppHostname` (`<host>`) and `halmaAppUrl` (`<app origin>`);
   - on `halma-app`: no binding, observability off, and an `assets` block with the headers of [The network build](#the-network-build-origin-and-app-worker);
   - no change to `halma-signal` or any other existing resource.

   Stop signs: any `update`, `replace` or `delete`; an error that names `connect-src` (the build is for another signal host); an error that names `appDistDir`; a conflict on a DNS record for `<host>`.

4. **Deploy.** The owner runs `just pulumi-up` and confirms only when the plan equals the preview of step 3. Expected: three resources created. If it fails with 403 "Authentication error", the separate token lacks the scope for the asset upload: stop, fix the token (pre-flight step 9), and start again at step 3.

5. **Check what the app Worker serves.** The assistant, after `curl -sI https://<host>/` answers (wait as in step 8 of [Deploy the stack](#deploy-the-stack)):

   ```sh
   curl -sI https://<host>/ | perl -ne 'print if /^(content-security-policy|x-content-type-options|referrer-policy|cross-origin-opener-policy|cache-control):/i'
   curl -sI https://<host>/join/ | perl -ne 'print if /^content-security-policy:/i'
   curl -s https://<host>/sw.js | shasum -a 256; shasum -a 256 <service>/web/dist/sw.js
   curl -s https://<host>/ | shasum -a 256; shasum -a 256 <service>/web/dist/index.html
   curl -sI https://<host>/ | perl -ne 'print if /^(set-cookie|nel|report-to):/i'
   for p in /join/ /join /no-such-file; do curl -s -o /dev/null -w "$p %{http_code}\n" "https://<host>$p"; done
   ```

   Expected:
   - for `/`, one policy header with `connect-src 'self' wss://<signal host>` and `frame-ancestors 'none'`, and without a `sha256-` hash; the other headers are `nosniff`, `no-referrer`, `same-origin` and `no-cache`;
   - for `/join/`, exactly one policy header, with a `sha256-` hash and `frame-ancestors 'none'`. Two policies, or the policy of `/`, are a stop sign: invite links would not work;
   - the two hashes of `sw.js` are equal, which shows that the upload carries this build;
   - the two hashes of `index.html` are equal, and the next command prints nothing: Cloudflare adds no script, no cookie and no error reporting. Otherwise a setting of pre-flight step 10 is on: stop, because heading 3 of the privacy notice is then wrong. Equal hashes do not prove that Web Analytics is off, because its default leaves out visitors in the EU; the dashboard check of pre-flight step 10 decides;
   - `/join/` answers `200`, `/join` answers a redirect to `/join/` or `200`, and `/no-such-file` answers `404`.

   The owner opens the Worker `lantern-app` in the dashboard. Expected: logs, traces and issues are off, and it has no route on `workers.dev`. The privacy notice says that the operator keeps no log of page loads, and that holds only in this state.

   Then the assistant notes in `<infra>/infra/halma-signal-notes.md` the date, `<commit>` and the results.

6. **Commit the configuration.** In `<infra>`: commit `Pulumi.prod.yaml` and the notes. Expected: one commit; the owner pushes it.

Run the [device tests](#device-tests-p7-6-and-the-smoke-test) next, before anything links to the network build.

### Publish a later build

An update of the app changes only the files in `appDistDir`. The provider may then report an error although the upload succeeded ([Open points of the app Worker](#open-points-of-the-app-worker), item 2). Every `just` command runs in `<infra>`.

1. The assistant, in `<service>`: `git fetch origin && git checkout --detach origin/main`, then the build command of pre-flight step 11 without `--mode single`. devenv then first runs the tasks that the build depends on, so the engines, the tables and the npm packages are those of the new commit and not the leftovers of the old one (read in `devenv.nix` and `devenv tasks run --help` on 2026-12-26; not tried with a signal URL).
2. The owner, or the assistant after a yes: `just pulumi preview --diff`. Expected: an in-place update of `halma-app` only. If the preview shows no change although the build changed, go to step 5.
3. The owner runs `just pulumi-up`. If it fails with "Provider produced inconsistent result after apply", do not repeat it yet.
4. The assistant compares the two hashes of `sw.js` as in step 5 of [Publish the network build](#publish-the-network-build). If they are equal, the new build is live: run the preview again, and expect no change. If the preview still shows the update, the owner runs `just pulumi-up` once more.
5. If the hashes differ, the old build is still live. The assistant adds an input to `halma-app` in `<infra>/infra/src/halma-signal.ts` that changes with every build, for example `annotations` with a hash of all files (the workaround of issue 7532; not tried with Pulumi), and this procedure starts again at step 2.

## Link the offline build to the network version

The offline build on the Pages site does not hide the online mode: it links to the network version. The offline build can show this link in three places. The first, since 2026-12-19, is the footer. The second, since the same day, is the play screen, in the row that the network build uses for "Online privacy": in the side column on a wide screen, in the menu on a small screen. The third, since 2026-12-27, is the end of the dialog "New game". The link opens the online lobby of the network version. The link appears only in a build that has the address in the build variable `ML_ONLINE_APP_URL`. On 2026-12-19 a build without the address was byte-identical to a build of the commit before the link existed (one comparison with `diff -r`; [`docs/web-ui.md`](web-ui.md#link-to-the-network-version), section "Link to the network version").

Preconditions:

- The [device tests](#device-tests-p7-6-and-the-smoke-test) passed. The link is the first place that links to the network build, so items 15 and 17 of [Open decisions](#open-decisions) must be settled before it.
- The offline build is on the Pages project path, and the app Worker serves the network build at `<app origin>` (items 1 and 16 of [Open decisions](#open-decisions)).

1. **Set the address in the Pages workflow.** The assistant adds one line to the `env` block of the job `build` in `.github/workflows/pages.yml`, beside `REPO_NAME`, and commits; the owner pushes it in a pull request:

   ```yaml
       env:
         REPO_NAME: ${{ github.event.repository.name }}
         ML_ONLINE_APP_URL: https://<host>/
   ```

   The value is public, because the page shows it; it needs no secret. `scripts/web/build.zsh` runs `web/tooling/online-app-url-check.ts` before any work, which applies the rules of `web/tooling/online-app-url.ts` and stops the build on a wrong value. [`docs/web-ui.md`](web-ui.md#link-to-the-network-version), "The address", lists the rules.

2. **Check the build locally.** In the root of a checkout of the commit, but not in `<service>`: this build overwrites `web/dist`, and `<service>/web/dist` must stay the network build. Run `ML_ONLINE_APP_URL=https://<host>/ ./scripts/web/build.zsh`. Expected: exit 0, and the line `web:build: link to the online version ok (…; the address stands only as the url of the anchor, in JavaScript, and nowhere else)`. The line keeps the old term; it is the literal output of `web/tooling/online-app-url-dist-check.ts`. Tried on 2026-12-19 with an invented address: exit 0.

3. **Run the browser tests against a build with the link.** On 2026-12-19 no test of the default browser configuration ran against such a build. Run them locally before the pull request is merged, in the root of the same checkout:

   ```sh
   ML_ONLINE_APP_URL=https://play.example.test/ devenv tasks run --mode single web:ci
   ```

   `scripts/web/ci.zsh`, which the task runs, builds `web/dist` with the link and then runs the browser tests against it; the browser step took 53 minutes in CI on 2026-11-23. Expected: exit 0. If a test fails, run it again on the same commit without the variable. If it passes there, the link caused the failure: do not merge. The assistant fixes the test or the page in a new commit on the pull request, and this step runs again.

4. **Rebuild the site.** Owner: merge the pull request into `main`, or start `pages.yml` with "Run workflow" when the line is already on `main`. Expected: the run passes, and its log of the step "Test and build the offline UI" holds the line of step 2. `pages.yml` runs `scripts/web/ci.zsh` through `devenv tasks run`; `REPO_NAME` reaches `ci.zsh` that way, so `ML_ONLINE_APP_URL` is expected to reach `build.zsh` as well (not tried in CI). If the log says `no address: the build holds nothing of the link`, the variable did not arrive.

5. **Check the published page.** Open the Pages site: the dialog "New game", the footer, and the play screen on a wide and on a small screen. Expected in each place: the notice "The network version lets you play with friends over the internet. It loads from Cloudflare servers, also outside the EU, and its online mode stays off until you turn it on. This page sends nothing there." and the link "Open the network version" (German "Netzwerk-Version öffnen"); the link opens the online lobby, `<app origin>/#/online`, in the same tab. On a first visit the lobby shows the consent screen at once; in a Safari tab on an iPhone or iPad, the storage warning comes first.

To remove the link, delete the line of step 1 and rebuild. An installed offline app shows the link until its service worker updates.

The browser test of the link (`web/e2e/app-link.spec.ts`) builds its own site with an invented address and needs no secret and no value from this step.

## Open decisions

Only part (c) of item 17 is open. The owner decided the rest on the dates given, in working sessions whose messages are not stored in this repository. The numbers stay, because other documents cite them. The column "Used in" names the step that needs the answer.

| # | Decision | State | Used in |
|---|---|---|---|
| 1 | The app origin (ADR 0006, D12; ADR 0007, open question 2): A. GitHub Pages with a custom domain in a zone of the account; B. Cloudflare static hosting in the same account; C. the IONOS server of ADR 0005; D. a registrable domain of its own | **Decided on 2026-12-19: B**, a Worker with static assets in the zone of the signalling Worker, with flat host names one level below the zone ([The network build](#the-network-build-origin-and-app-worker)). A is dropped, because it would move the Pages site and leave no offline build for the link (item 16). Accepted with B: app code, DNS and Worker sit in one Cloudflare account, which widens the trusted code path of ADR 0006, residual risk 12 | — |
| 2 | The host names | **Decided on 2026-12-26:** `lantern.<zone>` for the app and `lantern-signal.<zone>` for the signalling Worker. Both are flat names, one level below the zone, because Universal SSL covers one level only. The app name is short and easy to spell, because the code comparison asks the invitee to read the address aloud (ADR 0006, rules C3 and C4). The zone name stays out of this repository ([Terms](#terms)) | pre-flight step 10 |
| 3 | The Worker names | **Decided on 2026-12-26:** `lantern-signal` (`scriptName`) and `lantern-app` (`appScriptName`), each like the first part of its address. Cloudflare's own length limit was not checked | deploy step 3 |
| 4 | Three rate-limit namespace IDs | **Decided on 2026-12-26:** the assistant picks three free decimal numbers, not 1001 to 1003; the owner checks them in the dashboard | pre-flight step 8, deploy step 3 |
| 5 | May `<infra>/infra/Pulumi.prod.yaml` hold the `halmaSignal:` values that are not secret in the public infrastructure repository? | **Decided on 2026-12-26: yes**, for the zone, the host names, the Worker names and the rate-limit IDs. The token and the pepper stay encrypted | deploy step 3 |
| 6 | The Cloudflare token | **Decided on 2026-12-26:** a separate token for the Halma resources; the existing token is not extended. The program supports it since commit `9bb2570` of `<infra>` ([Cloudflare token](#cloudflare-token-scopes-and-blast-radius)). The token exists since that day and is to expire on 2027-12-26 | pre-flight step 9 |
| 7 | The pepper | **Decided on 2026-12-26:** generated at the deploy, stored nowhere else | deploy step 3 |
| 8 | Relay mode | **Decided on 2026-12-10 (R1), confirmed on 2026-12-26:** `ws`, no TURN key and no TURN secrets (ADR 0008, rules 1 and 2) | deploy step 3 |
| 9 | Account plan and notices (ADR 0005, conditions 2, 5 and 6) | **Decided on 2026-12-26.** Plan: Workers Free. Notice for an outage: none at the start. When the free quota runs out or the service fails, nobody is told; without quota the service refuses requests until 00:00 UTC ([Cost watch](#cost-watch)). This departs from ADR 0005, condition 5, which asks for an external uptime check. External monitoring comes later, with Grafana, a service for dashboards and alerts. The owner says that the secrets file of `<infra>` holds an account for it; nobody has checked that. No date is set | no step of the go-live |
| 10 | The service commit | **Decided on 2026-12-26:** the reviewed `main` at the time of the deploy; the bundle and the network build come from exactly that commit | pre-flight step 1 |
| 11 | Who runs P7-1 to P7-4, and the test origin | **Decided on 2026-12-26:** the assistant runs the client `signal/tools/edge-check.mjs`, the owner reads the dashboard. The client sends `https://<host>` itself, so `allowedOrigins` holds one entry throughout and P7-4 needs no second deploy | post-deploy checks |
| 12 | The jurisdiction `eu` of the Durable Object (ADR 0005, condition 4) | **Decided on 2026-12-26: yes**, if the Free plan accepts it. The test Worker is prepared; nobody has deployed it | pre-flight step 12, deploy step 3 |
| 13 | Where the device tests run | **Decided on 2026-12-26:** on the live address, before anything links to it. With option B no existing address redirects to `<host>`, so no visitor is led there before the link (inferred) | device tests |
| 14 | Where `appDistDir` points | **Decided on 2026-12-26:** to `web/dist` of a clean checkout on the owner's Mac. No CI job builds the network build, and the values file stays on that Mac. This runbook uses `/Users/Shared/ml-deploy`, a path that names no person, because the path enters `Pulumi.prod.yaml`. It is valid only on that Mac | publish step 2 |
| 15 | The conditions of ADR 0007, "Before public launch" | Announce the online mode only after layer 3 and the imprint carry real values. **Decided or done on 2026-12-26:** Cloudflare's Data Privacy Framework listing is checked ("Active"); the owner goes live without a lawyer's check of points L1 to L6 and accepts the risk; no Cloudflare source confirms the 60-second counter, so the texts dropped it | before the link |
| 16 | Where the offline build stays (owner's wish of 2026-12-19: the Pages version links to the network version instead of only turning the online mode off) | **Decided on 2026-12-19 with item 1:** the offline build stays on the Pages project path, and the app Worker serves the network build at `<app origin>` | — |
| 17 | The gaps of the imprint and the privacy notice, found on 2026-12-26 | (a) **Decided and done on 2026-12-26:** the link in the footer, on the About page and on "Online privacy" says "Privacy notice and imprint", in German "Datenschutz und Impressum" (`web/src/online-shell/texts.ts`). Before, no link named the imprint. (b) **Decided on 2026-12-26:** the offline build gets no privacy notice and no imprint. The known consequence: GitHub receives the IP address of every visitor, and ADR 0007 had required a notice ([Consequences](adr/0007-online-consent-and-privacy-notice.md#consequences), "The static app"). (c) **Open.** ADR 0007 records no answer to its [open questions](adr/0007-online-consent-and-privacy-notice.md#open-questions-for-the-owner) 4 to 7: the supervisory authority, the minimum age, local data after a withdrawal, and the firewall events. Recommendation: answer them there. An answer that changes a text of the app after pre-flight step 11 needs a new build, and after the deploy also a second upload ([Publish a later build](#publish-a-later-build)) | (c) question 4 before pre-flight step 11, the rest before the link |

## Appendix: stack configuration keys

Namespace `halmaSignal`. Source: `readHalmaSignalSettings` in `<infra>/infra/src/halma-signal.ts`, as summarised in `<infra>/infra/halma-signal-notes.md`, section "Stack configuration", read on 2026-12-18 and, at commit `9bb2570`, on 2026-12-26. The secret `HALMA_CLOUDFLARE_API_TOKEN` is an environment variable, not a key ([Cloudflare token](#cloudflare-token-scopes-and-blast-radius)).

| Key | Needed | Value | Validation by the program |
|---|---|---|---|
| `enabled` | no | `true` switches the feature on; unset or `false` declares nothing | `true` or `false` |
| `bundleDir` | yes | `.halma-signal-bundle` | relative to `infra/`; a directory with `index.js` and no other `.js`, `.mjs`, `.cjs` or `.wasm` file |
| `scriptName` | yes | `lantern-signal` | `^[a-z0-9]([a-z0-9-]*[a-z0-9])?$` |
| `zone` | yes | `<zone>`, an existing zone of the account | a host name with a dot, no scheme; that the zone exists shows only at `preview` |
| `subdomain` | yes | `lantern-signal` | one DNS label, as `scriptName` |
| `allowedOrigins` | yes | `https://<host>`: lower case, no path, no trailing slash, no default port | a comma list of `http` or `https` origins; production holds exactly one `https` entry (P7-4), which the program does not enforce |
| `rlConnectNamespaceId`, `rlTurnNamespaceId`, `rlMailboxNamespaceId` | yes | three unused IDs | decimal, distinct, not 1001 to 1003 |
| `rlPepper` | yes, secret | 32 random bytes, base64 | present; no format check. Without it the Worker answers 500 |
| `relayMode` | no | unset (default `ws`) | `turn`, `ws` or `both` |
| `turnKeyId`, `turnKeyApiToken` | only in `turn` or `both`, secret | unset | both required in `turn` or `both`; both must stay unset in `ws` |
| `stunUrls` | no | unset (default `stun:stun.cloudflare.com:3478`) | none |
| `compatibilityDate` | no | unset (default `2026-11-01`, as in `signal/wrangler.jsonc`) | none |
| `appliedMigrationTag` | no | unset on the first deploy, then `v1` | a tag of the program's migration chain, which holds only `v1` on 2026-12-26 |
| `doJurisdiction` | no | `eu` if pre-flight step 12 allows it, otherwise unset | exactly `eu` or unset; sets the binding `DO_JURISDICTION` |
| `wafRequestsPerPeriod` | no | unset (default 15) | a positive integer: requests per 10 seconds and IP address before the WAF rule blocks for 10 seconds |
| `appEnabled` | no | unset until [Publish the network build](#publish-the-network-build), step 2, then `true` | `true` or `false`; `true` needs `enabled` |
| `appDistDir` | with `appEnabled` | `/Users/Shared/ml-deploy/web/dist` ([Open decisions](#open-decisions), item 14) | a directory with `index.html` and without `_headers` or `_redirects`; every HTML page needs a policy in a `<meta>` element, and the policy of `index.html` must have `connect-src 'self' wss://<signal host>` |
| `appSubdomain` | no | unset (default `lantern`) | one DNS label, not equal to `subdomain` |
| `appScriptName` | no | unset (default `lantern-app`) | as `scriptName`, not equal to `scriptName` |

The four `app…` keys come from commit `1d78b99` of `<infra>`, read on 2026-12-19 (`readAppSettings` in `<infra>/infra/src/halma-signal.ts`). While `appEnabled` is `true`, `subdomain` and `allowedOrigins` also have defaults, the same values as here; this runbook sets both explicitly in deploy step 3, because `appEnabled` is still off there.
