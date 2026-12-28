# Checks, tests and proofs

How each check runs and what it holds you to. [testing-and-tooling.md](testing-and-tooling.md) says why these tools were chosen.

## Proving a worker

**Prove it on a real engine.** A worker is done when `pnpm check`, `pnpm check:public`, `pnpm typecheck` and `pnpm test` pass and `pnpm call <function>` returns the right thing from this worktree's scratch engine (`pnpm engine`).

`pnpm call` prints payload key paths instead of values and the trace id of the call it made; `--show-payload` displays full inline payloads only for unprotected inputs when stdout is a terminal, while protected results and errors remain hidden. An agent never passes `--show-payload` and never puts a secret's value in a command; values come from a file a person or the secret card wrote. `pnpm call engine::logs::list '{"trace_id":"…"}'` shows the wide events of that call chain.

**Proofs run on `pnpm engine`, never on a shared engine.** `pnpm engine` starts a scratch engine of the pinned iii in `.iii/engine`, on a free loopback port of this worktree's own, with state, storage (a local bucket), configuration and http (`--with <worker>` adds more, by name or as a compose container in JSON), and writes its `III_URL` into `.env`; `pnpm engine stop` stops it. Local engines start with telemetry off.

It runs its own iii, never one on PATH: the pinned release from iii's GitHub releases, downloaded once into `iii-workers/iii/<version>/` in the user's cache folder (`Library/Caches` in the home folder on macOS, else `$XDG_CACHE_HOME` or `.cache` there) and checked against the SHA-256 in `scripts/iii-release.json`, which a pin upgrade updates; `III_BIN` names another binary (a file called `iii`, of the pinned minor) instead.

`pnpm call` and every worker's `dev` (through `--import ../../scripts/engine-check.ts`, on every watch restart too) refuse to start against an `III_URL` that is not that engine (a running `dev` is checked again on each restart, so stop it before `pnpm engine stop`): it must be `127.0.0.1` on the port the marker `.iii/engine/engine.json` names, and the process the marker names must be this worktree's iii engine, alive and listening there; port 49134 is reserved and always refused.

An `iii` command run directly has none of these checks, so give it the address every time (`iii call --engine <III_URL from .env>`): without one it uses `127.0.0.1:49134`, which can lead to an engine in use, and an `III_URL` exported earlier doesn't reach the next shell.

A shared engine holds other people's sign-ins and keys, so only merged, independently read code goes on one; `III_ALLOW_SHARED_ENGINE=1` is for whoever applies that merged code, on that command's line alone: a `.env` that sets it is refused, and `pnpm engine` leaves it out.

## What may be public

Everything committed here is readable by anyone, old commits included. It holds worker code and docs that would help a stranger run these workers. Plans, hostnames, addresses, account names, personal notes and anything about one particular deployment stay out: the maintainer keeps private notes outside this repository. `pnpm check:public` catches the mechanical cases, including links to agent threads and notes on how the work was organised (who reviewed what, in what order, what comes later). What is private to one person, such as a name, lives in a list outside the repository that the check reads from `CHECK_PUBLIC_DENY`, `.public-deny` or `~/.config/iii-workers/public-deny`, whichever exists first; its first line says which it used. A line of that list may end with the files it does not apply to, ` !<glob>` each (`/word/i !workers/one/**`), for a word that is private in general but right in a worker about it; a title, a description or a commit message is always checked against the whole rule. CI cannot have that list, so run `pnpm check:public` locally before every push. A pull request's title, description and commit messages are public too: CI runs the built-in rules on them (`pnpm check:public --text <file|->`, `--commits <range>`), again whenever the description changes, so write them like the docs, saying what the change does and how it was proven, not who looked at it, where it ran or what comes after it. When it fails on a title, a description or a commit message, reword it; a marker is never the fix there. The rest is your judgement before every commit.

## Slots, free space and scope

**Heavy runs share a few slots on the machine.** `pnpm check`, `typecheck`, `test`, `check:worker` and `check:templates` each take a slot from one pool shared by every worktree on the machine (`scripts/heavy-slot.ts`, under `~/.cache/iii-workers/heavy-slots`); a run with no free slot says how many are ahead, reports free space on the host and waits.

Before waiting for or taking a heavy slot, it checks the free space on the checkout's and the OS temp folder's volumes (`scripts/free-space.ts`): below `III_HEAVY_MIN_FREE_GB` (unless set, 20 GB on a Mac and 10 GB elsewhere, also in place of an invalid value) it refuses, says how much is missing and names three commands that free space without losing anything; free space it cannot read is a warning, and the run starts.

On a Mac, `pnpm install` and `pnpm add` in the repository's workspace make the same check through `.pnpmfile.mjs`, which needs a Node of `engines` on PATH on every system; only a plain `pnpm install` with nothing to do is not checked (one with `--frozen-lockfile` is), and the folders with a lockfile of their own (`packages/ui-sdk-effect`, `examples/shadcn-atoms`, `packages/console-blocks/regenerate`) do not.

A run already started is never stopped. `III_HEAVY_SLOTS` sets the pool's size (default 3); a slot whose process died is freed on the next take; what a run starts runs inside its slot. CI has no pool and skips the free-space check because each job has its own disk. The work itself is in the matching `<script>:run`.

On a branch, `pnpm check`, `typecheck` and `test` run only on what the change can affect against `origin/main` (`scripts/scope.ts`: the packages it touches, everything depending on them, and `scripts/` where it imports them, with the tests of `scripts/` always; a change outside `workers/*/` and `packages/*/` selects everything), and in full on `main`, on CI (the lander's proof included) and with `--all`.

Inside a heavy slot a run keeps to its share of the cores, the machine's divided by the pool's size (`III_RUN_CORES`, `scripts/run-cores.ts`), in oxlint's threads, tsgolint's and tsc's `GOMAXPROCS`, tsrs's threads, Vitest's workers and `pnpm -r`'s concurrency; CI is uncapped.

## The type check

**The type check is tsrs with Effect's diagnostics, and CI runs tsc beside it as the gate.** Run `pnpm typecheck`, or `pnpm typecheck workers/<name>` for one package, never `tsc` or a package's own `typecheck` by hand (a folder that installs on its own, such as `packages/ui-sdk-effect`, has its own `pnpm typecheck`): tsrs takes a fraction of tsc's time and memory, and many worktrees share one machine.

A package's `typecheck` is `tsc --noEmit -p tsconfig.json`, with `&& tsc --noEmit -p ui/tsconfig.json` for a worker's page, which says which projects it has. `pnpm typecheck` (`scripts/typecheck.ts`) runs [`@effect/tsgo`](https://github.com/Effect-TS/tsgo)'s Effect-patched [tsrs](https://github.com/oxc-project/tsrs) (the Rust port of TypeScript 7, checking as 7.1) on every project those scripts name, and on the root's `scripts/`; on CI, or with `--tsc`, tsc runs beside it.

TypeScript's errors fail, Effect's diagnostics at error or warning fail, and a TypeScript diagnostic the two report differently fails with both reports. Effect's diagnostics are configured in `tsconfig.effect.json`, where a rule that had no finding here is an error although Effect only suggests it, with a reason beside each exception: `tsconfig.base.json` extends it, and a page's `ui/tsconfig.json` extends `iii-effect-ui/tsconfig.page.json`, which extends it beside iii's console config, so every project gets them; canaries with a known floating Effect, one configured as a package and one as a page, fail the check if they stop loading.

Fix what they report; `pnpm schema-number` rewrites `Schema.Number` to `Schema.Finite` where that is mechanical. One you keep on purpose is `// @effect-diagnostics-next-line <rule>:off -- <why>` on the line before, counted per file in `scripts/lint-directives.ts`; an unstable Effect module used on purpose goes in `allowedUnstableApis`.

Where @effect/tsgo ships no tsrs (anywhere but macOS, Linux with glibc and Windows, each on x64 or arm64: Linux with musl and 32-bit ARM among them), tsrs is skipped with a notice and tsc checks alone.

VS Code on macOS and Linux runs the same tsrs through `.vscode/tsdk`, with the TypeScript 7 extension `.vscode/extensions.json` recommends: install it, since the workspace setting turns VS Code's built-in TypeScript off.

## Lint

**Lint is ultracite on oxlint, with its optional presets on, and landmines.** `oxlint.config.ts` extends ultracite's `core`, `anti-slop` and `gdp`, `react` for pages (`**/ui/**/*.{ts,tsx}`, `packages/iii-effect-ui/src/**/*.{ts,tsx}`), and registers landmines' rules against shortcuts that make a check green without making it true (a mocked subject, a fixed sleep, a retried flake). Its type-aware rules run on `tsrs-lint`, from the `tsrs` package pinned beside `@effect/tsgo`'s build, in tsrs's default mode (`oxlint.config.ts` sets `TSRS_FAST=0` and says why).

Findings that were there when a rule was adopted are counted per file, in `lint-counts.json` for the presets and in each landmines rule's `allow`; the counts are exact, so `pnpm check` fails when a file has more findings than counted and when it has fewer (`pnpm lint:counts --lower` lowers the entry). A new finding is fixed, never counted: code you add meets every rule, tests and stand-ins included. Code moved to a new file takes its count along with `pnpm lint:counts --move <from> <to>`, never more than the old file lost.

### What CI compares

In a pull request, CI runs `pnpm lint:counts --since` against the merge base and fails when a count rose, a new one appeared, the config (as oxlint resolves it) turned a rule off, made it a warning or hid a file from it, or an `oxlint-disable` comment turned a landmines or preset rule off (a comment in what the shadcn CLI writes from the free Dashboard Blocks, `packages/console-blocks/src/generated/`, which a test holds byte for byte to the CLI's output, is its authors' and passes).

A change to `oxlint.config.ts` text is by hand unless it lowers numeric values in landmines `allow` entries; changes to the resolved version or integrity of `ultracite`, `oxlint`, `oxlint-tsgolint`, `@interfere/landmines`, `tsrs`, any `@oxlint/*` or `oxlint-*` package in `pnpm-lock.yaml`, or to `pnpm.overrides`, `pnpm.patchedDependencies` or `patches/` for those packages, are by hand too.

It reads both commits' git objects, never a diff or the working tree, and compares each changed file's disable comments with those at the same path at the merge base, by scope, by rule name (oxlint matches `x/no-test-doubles` and a bare `no-test-doubles` to `landmines/no-test-doubles`, and a comment naming no rule turns every rule off) and by the code each covers, whitespace aside (a next-line disable the next line, a line disable its own line, a range up to its enable or the end of the file): one more than the base had over the same code fails, so moving a disable or an enable onto other code fails and reformatting does not, a renamed or copied file has no base, and only a file the head pins for `lint directives`, with exactly its pinned bytes, is left out.

It fails too on an oxlint config besides the root's `oxlint.config.ts` that the merge base does not have as it is (`.oxlintrc.json`, `.oxlintrc.jsonc`, `oxlint.config.*` in a folder), and every lint runs oxlint with `--disable-nested-config`; and, with every other mode of `lint:counts`, on a tracked file oxlint would lint that a `.gitignore` hides, since oxlint skips it whatever it is given.

A pull request whose count check fails fixes the finding. `pnpm lint:counts --adopt` raises counts: an integrator runs it on `main`'s replay of a merge, and when a rule set is adopted, never in a change of one's own.

[docs/iii-way.md](iii-way.md#lint-ultracites-presets) has the table. `ultracite init`, `ultracite upgrade` and turning a rule off are not for this repository, whatever ultracite's skill says: `lint-counts.json` and `AGENTS.md` win over it.

## Tests

**Tests run on Vitest, one package at a time.** A package's `test` script is `vitest run --config ../../vitest.config.ts`, run in the package's folder, which is then Vitest's root and the tests' working directory; each test file runs in a process of its own.

Every test has 30 seconds, the one ceiling `vitest.config.ts` sets and the one timeout landmines' `no-flake-masking` counts there; a test of its own gets no timeout above it, and one over 5 seconds is printed as slow in every run and listed by CI's test jobs, to be made faster.

CI runs a shard's packages one at a time, dealt to as many shards as their number or their time asks for, by how long they take (`scripts/test-weights.json`, one too long for a shard in parts: `PARTS` in `scripts/affected.ts`).

A test file imports `test` and its hooks from `vitest`, asserts with `node:assert/strict`, and cleans up with its context's `onTestFinished`; `@effect/vitest`'s `it.effect` and `layer` are there for Effect tests.

`node:test` is gone: `pnpm check:runners` (in CI) fails when a test file is run by no runner or by two, when any file imports `node:test`, or when a test script runs `node --test`.

**Tests wait for what they assert and test the real thing.** `pnpm check` runs [@interfere/landmines](https://github.com/interfere-inc/landmines) (`oxlint.config.ts`): no fixed sleeps, no raised timeouts or retries, no test doubles of the subject, no processes started in a test body. A finding that is deliberate is counted in its rule's `allow`, never disabled; [docs/iii-way.md](iii-way.md#lint-interferelandmines) says which rules are on, which are off and why.

A check that another worker's function is there asks `engine::functions::list` with `include_internal: true`, since the engine leaves internal functions out otherwise, and a test's stand-in of that list leaves them out unless asked, as the engine does.

## Hooks

**Ultracite's hooks, skill and rules come with the repository.** After an agent writes or edits a file, Claude Code runs `scripts/agent-edit-hook.ts` (`.claude/settings.json`): ultracite's own `ultracite fix --hook` in the file's checkout, which hands back what it could not fix; a commit runs `ultracite fix` on what it stages, then `check:public` with the private list on the staged files and on the commit message (`lefthook.yml`, run from `.githooks/`, which `pnpm install` sets as the hooks folder; `pnpm check` is too slow for a hook and runs in CI).

A hook that refuses a commit is answered by fixing the finding, or by asking; `--no-verify` is not for agents here.

The ultracite skill is in `.agents/skills/ultracite`, linked for Claude Code from `.claude/skills/ultracite` and pinned in `skills-lock.json`. A fresh clone or worktree gets all of it with `pnpm install`.
