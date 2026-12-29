# Testing and tooling

How the tests here run, what `@effect/vitest` adds, what iii itself offers for tests, and which of VoidZero's tools are used here. Checked against Effect 4.2.1, `iii-sdk` 0.27.1, Vitest 5.1.2, `@effect/vitest` 4.2.1, Rolldown 1.4.0, tsdown 0.23.9 and Vite+ 1.12.0.

## Where it stands

1. Every test runs on Vitest 5.1.2, with `@effect/vitest` 4.2.1 beside it; `node:assert/strict` stays the assertion library. `node:test` is gone, and `pnpm check:runners` keeps it gone.
2. New Effect tests may use `it.effect`, `it.live` and `layer(...)`; an existing test moves to them when it is touched. Effect's own workflow-engine suite already runs on them.
3. `testLayer` stays as it is. iii has no Vitest worker and no test harness to build on; its own TypeScript workers run Vitest over private fakes.
4. VoidZero's tools do the work here: Vitest runs the tests, Oxlint and Oxfmt lint and format, `tsrs` type-checks beside `tsc`, and Rolldown bundles every worker, the settings form, the `pools` command and the Obsidian plugin.
5. Vite+, the one command over them, is not adopted yet: `vp lint`, `vp fmt` and `vp check` run the versions Vite+ carries, not the ones pinned here ([below](#c-the-voidzero-stack)).
6. esbuild is left where iii's own page driver runs it (`buildWorkerUi` in `@iii-dev/console-ui`), in `console-blocks`, whose build plugs into that driver, in `packages/ui-sdk-effect`, which builds a vendored library the way its authors do, in the example that packs its commands with esbuild's command line, and in a few of the gateway's tests.

## (a) Vitest and `@effect/vitest`

### How the tests run

- **One package at a time.** A package's `test` script is `vitest run --config ../../vitest.config.ts`, run in its own folder. Vitest 5 reads a config only from the folder it starts in (it does not look in the folders above), so each package names the root's; that folder is then Vitest's root and the tests' working directory, which tests that read `process.cwd()` rely on. The root's `test:scripts` runs `scripts/*.test.ts` the same way. `examples/shadcn-atoms` and `packages/ui-sdk-effect` install on their own and have a `vitest.config.ts` each.
- **A process per test file** (`pool: "forks"`, `isolate: true`): what a file sets at load (the environment, `iii-effect/private`, signal handlers, child processes) stays in it.
- **One ceiling, 30 s** (`testTimeout`), for every test: `node:test` had none, and `waitFor` gives up at 30 s. It is the one timeout landmines' `no-flake-masking` counts in the config; a test gets no timeout of its own above it. Vitest's default of 5 s is below what about twenty tests take on CI's runners, each of them a whole computation (a cap of 64 MiB, a reconciliation, a page that waits out a step's limit), not a wait on nothing.
- **No code between tests.** Vitest runs every top-level statement of a file while it collects the tests, before any of them runs: a teardown belongs in `afterAll` or the test's `onTestFinished`, and a value computed between two tests sees nothing the first one changed.
- **Slow tests are listed** (`slowTestThreshold: 5_000`, `scripts/slow-tests.ts`): every run prints each test over 5 s, and CI's test jobs list them after the tests. They are the ones to make faster, one at a time, wherever that keeps the test testing what it is for.
- **CI's shards** run their packages one at a time, so a test's time is its own and not its neighbours'; `scripts/affected.ts` deals the packages into up to six shards by how long each takes (`scripts/test-weights.json`), the longest first onto the shard with the least.
- **The transform.** Vitest compiles `.ts` itself through Vite's Oxc transform, reading `tsconfig.base.json` for every file (`tsconfig` in `vitest.config.ts`), which keeps imports as written, as Node's type stripping does. A page's own `ui/tsconfig.json` is not read: it extends `iii-effect-ui/tsconfig.page.json` through the package's symlink, and Vite resolves that file's `extends` from the link and misses. Vitest does not type-check; `pnpm typecheck` does, with Vitest's and `@effect/vitest`'s types.

### What `@effect/vitest` adds

From its source at 4.2.1 (`src/index.ts`, `src/internal/internal.ts` in the [npm package](https://www.npmjs.com/package/@effect/vitest/v/4.2.1)):

- **`it.effect`** runs a scoped Effect with `TestClock` and `TestConsole` already provided. `it.live` runs it on the real clock. Both run the test in `Effect.scoped`, so finalizers run when the test ends, passes or fails.
- **Timeouts interrupt.** The test's `AbortSignal` goes to `Effect.runPromise`, so a test that times out interrupts its fiber; Vitest then waits for the finalizers and reports a defect raised in one. With `node:test` and a hand-written `Effect.runPromise`, a test has no timeout here, and a stuck fiber runs on until `waitFor` gives up after 30 seconds.
- **Failures print as Causes.** Each failure is logged with `Cause.prettyErrors`, all reasons of the Cause, not only the first.
- **`layer(L)("suite", (it) => ...)`** builds a layer once for a block of tests, with `buildPerTest`, `excludeTestServices` and nested `it.layer` for layers that each test needs fresh.
- **`it.prop`** runs a property test over `Schema`s or `Arbitrary`s. No test here is a property test today; a round-trip of every contract's input and output schema would be the first candidate.
- **`it.flakyTest`**, `it.effect.each`, `skipIf`, `runIf`, and assertion helpers (`assertSome`, `assertSuccess`, `assertExitFailure` and others).

The gain is correctness at the edges (cleanup on failure, interrupt on timeout, full Causes) more than length. Tests that run Effects by hand benefit; worker tests mostly call through promise helpers and would not.

### What the test linters see

Each rule of [`@interfere/landmines`](https://www.npmjs.com/package/@interfere/landmines) 0.4.0 was checked with one fixture written for each runner. `no-fixed-sleep`, `no-flake-masking`, `no-unsignaled-poll`, `no-shared-signal`, `no-cold-start-in-test`, `no-cold-import-in-test` and `no-imported-mutation` see the tests under either. `no-test-doubles` sees Vitest's `vi` (a `mockImplementation` replaces behaviour; a bare `vi.spyOn` only watches, which is how the tests that read what was logged do it) and was blind to `node:test`'s `mock`. `no-conditional-expect` and `no-elapsed-time-bound` read `expect` only, so they guard nothing `node:assert` does. Ultracite's `vitest` preset keys on Vitest's and Jest's APIs too; adopting it is a decision of its own.

## (b) iii and Vitest

**iii has no Vitest worker, no test runner and no published test helpers:** nothing in the registry, in its docs or in what `iii-sdk` and `@iii-dev/helpers` export (0.27.1). The SDK and iii's own TypeScript workers run Vitest over private fakes, such as an in-memory client in `claude-code/tests/_helpers/fake-iii.ts`.

So `testLayer` stands on its own. It does what those fakes do, through the same contracts the worker serves, with wide events and an `intercept` hook. If iii publishes a fake engine or a test package, a `testLayer` backed by it would check our assumptions about the engine; [upstream.md](upstream.md) is where to record the ask.

## (c) The VoidZero stack

### Rolldown

`scripts/pack-worker.ts` bundles each worker into one ES module for Node 24 with [Rolldown](https://rolldown.rs) 1.4.0, the version Vite brings for the tests, so the repository holds one. `scripts/settings-asset.ts`, the checks that bundle a page to look inside it (`scripts/worker-ui.ts`), `packages/pools-cli/build.ts` and `workers/markdown-notes/plugin/build.ts` use it too. `scripts/bundle.ts` has what they share.

It was chosen so that the repository, and iii after it, builds with the same family of tools that tests, lints and formats it. Against esbuild 0.27.7, on the same sources, all bundles together were 34 % smaller, and bundling 31 of them took about half the processor time (24 December 2026). They are smaller because Rolldown leaves out more unused code and drops documentation comments. The gateway packs slower: its guard (`scripts/gateway-bundle.ts`) reads the source for loads the graph cannot name, which esbuild reported itself. Packing the same source twice gives the same bytes, from any folder.

What to know when changing one of these builds:

- **An import nothing answers is only a warning**, and stays in the bundle to fail where it runs. `refuseUnresolved` makes it an error.
- **A string in `external` is that id alone**, not its subpaths; `packages(…)` takes both.
- **Two entries share a chunk.** A file that must stand alone is a build of its own with `codeSplitting: false`.
- **Constants are folded before the graph is built**, and a computed `import()` or `require` is left for the runtime without a word, so a rule about what a bundle may load reads the source.
- **A module's `isExternal` is not there** in a plugin's module info; an external module is one whose `code` is null.
- **CSS is not bundled**: Rolldown refuses a stylesheet.
- **A `tsconfig.json` that extends a package's file by name** is followed from the link in `node_modules`, so what that file extends by a relative path is not found. A page's check names `tsconfig.base.json` instead.

[tsdown](https://tsdown.dev) is Rolldown with defaults for publishing a library: type declarations, `exports`, dependencies left out. Neither build here is one. For `pools-cli` it needs a configuration per file as well (its bins must share no chunk), and has to be told not to leave out the dependencies of the counter, which can load none. For the Obsidian plugin it ignores `platform: "browser"` in CommonJS unless that is passed on to Rolldown, and the plugin must run where there is no Node. Both use Rolldown itself; a package that publishes a library with types would be tsdown's.

### Vite+

[Vite+](https://viteplus.dev/guide) is one CLI, `vp`, over Vite, Vitest, Oxlint, Oxfmt, Rolldown, tsdown and Vite Task, all open source under MIT or Apache-2.0. Looked at in 1.12.0, of 24 December 2026.

`vp test`, `vp lint`, `vp fmt`, `vp check` and `vp run` were run on this repository, from an install outside it; the rest is from the guide:

- **`vp test`** runs a package's tests with `vitest.config.ts` as it is: the same Vitest. It would replace nothing but the word `vitest` in each `test` script; its guide also asks for `vite-plus/test` in place of `vitest` in every test file.
- **`vp lint` and `vp fmt`** refuse `oxlint.config.ts` and `oxfmt.config.ts` (`Expected a lint field`). With a `vite.config.ts` that hands both on, they pass on 300 files of this repository, as the pinned ones do. But they run the Oxlint, Oxfmt and `tsrs` that Vite+ carries (1.99.0, 0.84.0, 7.1.0) and not the ones pinned here (1.96, 0.80, 7.1.0); Oxlint 1.99.0 already counts one rule more. Which linter decides what may land is pinned and changed by hand here, and every Vite+ release would move it. `ultracite` and `pnpm lint:counts` start Oxlint themselves, so two versions would judge the same code.
- **`vp check`** has no place for `tsc` as the gate, or for Effect's diagnostics from the patched `tsrs`. It would be a second, weaker check beside `pnpm check` and `pnpm typecheck`.
- **`vp pack`** is tsdown; see above.
- **`vp run`** runs the `package.json` scripts in this pnpm workspace, without a cache unless asked. `pnpm -r` does that here, and the heavy slots and the choice of what a change affects are scripts of the repository's own.
- **`vp env`** overlaps with `packageManager` and `devEngines.runtime`, which already pin pnpm and Node.
- **The Git hooks** stay lefthook's: `vp migrate` leaves them alone and says so.

## What would change this

- `@effect/vitest` dropping support for Vitest, or Effect's own tests leaving Vitest: the main gain would go.
- iii publishing a fake engine or test package: `testLayer` should then be checked against it, and possibly built on it.
- Vite+ running the project's own Oxlint, Oxfmt and `tsrs`, or the pins here moving to the versions a Vite+ release carries: then `vp lint` and `vp fmt` can stand in for them.
- iii's page driver moving to Rolldown: then a page takes the same plugins as a worker's bundle, and esbuild leaves every worker.
- The suite growing past a few minutes: `vp run` caching or Vitest's `--changed` and `--since-last-run` would start to pay.
- A need Node's runner meets and Vitest does not, such as running tests on Node's own type stripping to catch syntax it rejects. `tsc` with `erasableSyntaxOnly` catches that today, and workers run on Node in `pnpm call` and in their bundles.
