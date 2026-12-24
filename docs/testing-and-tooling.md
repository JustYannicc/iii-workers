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

- **One package at a time.** A package's `test` script is `vitest run --config ../../vitest.config.ts`, run in its own folder. Vitest 5 reads a config only from the folder it starts in (it does not look in the folders above), so each package names the root's; that folder is then Vitest's root and the tests' working directory, as it was under `node --test`, which tests that read `process.cwd()` rely on. The root's `test:scripts` runs `scripts/*.test.ts` the same way. `examples/shadcn-atoms` and `packages/ui-sdk-effect` install on their own and have a `vitest.config.ts` each.
- **A process per test file** (`pool: "forks"`, `isolate: true`): what a file sets at load (the environment, `iii-effect/private`, signal handlers, child processes) stays in it.
- **One ceiling, 30 s** (`testTimeout`), for every test: `node:test` had none, and `waitFor` gives up at 30 s. It is the one timeout landmines' `no-flake-masking` counts in the config; a test gets no timeout of its own above it. Vitest's default of 5 s is below what about twenty tests take on CI's runners, each of them a whole computation (a cap of 64 MiB, a reconciliation, a page that waits out a step's limit), not a wait on nothing.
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

What it changes in the files read for this page:

| File | Before | With `@effect/vitest` |
| --- | --- | --- |
| `packages/iii-effect/tests/serve.test.ts` | A `run` helper per file builds `testLayer`, collects events, runs `Effect.runPromise(Effect.result(...))`. | The helper stays: it collects the wide events. `it.effect` saves the `runPromise` line. Little shorter. |
| `packages/iii-effect-adapters/tests/lock.test.ts` | `Effect.runPromise(program.pipe(Effect.provide(worker()), Effect.provide(TestClock.layer())))` at the end of each test. | `it.effect(name, () => Effect.gen(...).pipe(Effect.provide(worker())))`; `TestClock` comes with `it.effect`. One test converted: 71 lines to 68, still passing. The first test sleeps on the real clock and needs `it.live`: a choice per test, not a pattern. |
| `packages/iii-effect-workflow/tests/engine.test.ts` | `boot` starts a worker and each test ends with `await worker.close()`, outside any `finally`: a failed assertion leaves the worker running. | The worker as a scoped layer closes on failure and on timeout. More correct, about as long. |
| `workers/todoist/tests/*.test.ts` | Promise style through `withConnect(...).run(call(...))`. | Only the import changes. |
| `packages/iii-effect-workflow/tests/effect-suite/shim.ts` | 188 lines rebuilding `it.effect`, `it.live`, `describe` and chai's `assert` on `node:test`. | Done: `it` and `describe` come from `@effect/vitest`, beside the skip list (each skip with its reason as its note), chai's `assert` as far as the cases use it, and the engine layer. Effect's 42 cases pass and 7 skip, as before. |

The gain is correctness at the edges (cleanup on failure, interrupt on timeout, full Causes) more than length. About 61 test files, almost all in `packages/iii-effect*`, run Effects by hand and would benefit; the worker tests mostly call through promise helpers and would not.

### What the test linters see

Each rule of [`@interfere/landmines`](https://www.npmjs.com/package/@interfere/landmines) 0.4.0 was checked with one fixture written for each runner. `no-fixed-sleep`, `no-flake-masking`, `no-unsignaled-poll`, `no-shared-signal`, `no-cold-start-in-test`, `no-cold-import-in-test` and `no-imported-mutation` see the tests under either. `no-test-doubles` sees Vitest's `vi` (a `mockImplementation` replaces behaviour; a bare `vi.spyOn` only watches, which is how the tests that read what was logged do it) and was blind to `node:test`'s `mock`. `no-conditional-expect` and `no-elapsed-time-bound` read `expect` only, so they guard nothing `node:assert` does. Ultracite's `vitest` preset keys on Vitest's and Jest's APIs too; adopting it is a decision of its own.

## (b) iii and Vitest

**iii has no Vitest worker and no Vitest integration.** What exists is Vitest as a development tool inside iii's own repositories:

- **The registry.** A search for `vitest` on [the registry](https://iii.dev/registry/search?q=vitest) returns no Vitest worker (it matches `document`, `voice`, `web`, `vscode`, `system`, `configuration` and the `registry-cli` executable on loose terms). Searches for `test`, `testing`, `test runner`, `unit test` and `jest` return no test runner either. The closest workers are [`harness-e2e`](https://iii.dev/registry/workers/harness-e2e), a Rust binary that measures an agent harness against E2E scenarios (`e2e::dashboard::*`), and [`eval`](https://github.com/iii-hq/workers/tree/main/eval), which analyses agent sessions. Neither runs unit tests.
- **The docs.** None of the 69 pages in https://iii.dev/docs/llms.txt (0.27.x) mentions Vitest or a test harness for workers.
- **The SDK.** [`iii-sdk`](https://github.com/iii-hq/iii/tree/main/sdk/packages/node/iii) 0.27.1 tests itself with Vitest 4.1 (`vitest run`, `@vitest/coverage-v8`), against a real engine at `III_URL` and a fake WebSocket engine (`tests/observe-fake-engine.ts`). The npm package ships its `vitest.config.ts` but no test helpers: its exports are `.`, `stream`, `state`, `helpers`, `runtime`, `errors`, `internal`, `engine`, `protocol`. [`@iii-dev/helpers`](https://www.npmjs.com/package/@iii-dev/helpers) 0.27.1 exports `http`, `queue`, `stream`, `observability` and `worker-connection-manager`: no test helpers.
- **The stock workers** ([iii-hq/workers](https://github.com/iii-hq/workers) at `c5c9e5b`). Six TypeScript workers run Vitest 3 on their own fakes: `claude-code`, `pi`, `cursor`, `opencode`, `vscode` and `control-plane`; `claude-code/tests/_helpers/fake-iii.ts` is an in-memory `IIIClient` with `state::*` on a `Map`, recorded calls and observers. About forty worker UIs (`<worker>/ui`, `packages/native-ui*`) run Vitest 4.1 from the workspace catalog. None of these fakes is published.
- **GitHub.** A code search across the `iii-hq` organisation for `vitest` finds only these configs and lockfiles.

So `testLayer` should ignore it: there is nothing to sit on or beside. `testLayer` already does what those private fakes do, through the same contracts the worker serves, with wide events and an `intercept` hook. If iii publishes a fake engine or a test package later, a `testLayer` backed by it would check our assumptions about the engine; [upstream.md](upstream.md) is where to record the ask. Moving to Vitest puts this repository on the same runner as iii's TypeScript code, which makes such a package easier to adopt if it comes.

## (c) The VoidZero stack

### Rolldown

`scripts/pack-worker.ts` bundles each worker into one ES module for Node 24 with [Rolldown](https://rolldown.rs) 1.4.0, the version Vite brings for the tests, so the repository holds one. `scripts/settings-asset.ts`, the checks that bundle a page to look inside it (`scripts/worker-ui.ts`), `packages/pools-cli/build.ts` and `workers/obsidian/plugin/build.ts` use it too. `scripts/bundle.ts` has what they share.

It was chosen so that the repository, and iii after it, builds with the same family of tools that tests, lints and formats it. What changed against esbuild 0.27.7, on the same sources, measured on 24 December 2026:

|  | esbuild | Rolldown |
| --- | --- | --- |
| All 93 bundles together | 376.1 MB | 247.7 MB (34% less; about 30% less gzipped) |
| `greeter`, `dist/index.js` and archive | 3.71 MB, 862 KB | 2.35 MB, 628 KB |
| `connect` | 5.34 MB, 1,636 KB | 3.62 MB, 1,328 KB |
| `gateway` | 5.74 MB, 1,361 KB | 3.91 MB, 1,075 KB |
| Processor time to bundle 31 workers in one process | 28.3 s | 15.3 s |
| Processor time of `pack-worker media` | 1.9 s | 1.3 s |
| Processor time of `pack-worker gateway` | 3.4 s | 4.1 s |
| Processor time of a started `greeter` in its first 1.5 s | 174 ms | 143 ms |
| The settings form | 23.3 KB | 22.7 KB |
| `pools.js` | 81.7 KB | 72.5 KB |
| The Obsidian plugin | 423 KB | 351 KB |

The bundles are smaller because Rolldown leaves out more unused code, indents with tabs, and drops documentation comments, which esbuild kept in part. The gateway packs slower: its guard (`scripts/gateway-bundle.ts`) now reads the source for loads the graph cannot name, which esbuild reported itself. Packing a worker with a page gains less, since most of that time is the page's, which iii's driver still builds. The times of `pack-worker` are one run each on a busy machine; the start is the median of eight.

Every worker's old and new bundle was started on a scratch engine and registered the same functions. Packing the same source twice gives the same bytes, from any folder.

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

**Vite+** is one CLI, `vp`, over Vite, Vitest, Oxlint, Oxfmt, Rolldown, tsdown and Vite Task. [Vite+ 1.0](https://voidzero.dev/posts/announcing-vite-plus-1-0) was released on 28 September 2026, "stable, MIT licensed" and free; 1.12.0 is from 24 December. The [guide](https://viteplus.dev/guide) and the 1.12.0 package say what each command runs:

| Command | Runs | Status | Here now |
| --- | --- | --- | --- |
| `vp test` | Vitest 5.1.2, config in a `test` block of `vite.config.ts`, APIs from `vite-plus/test` ([guide](https://viteplus.dev/guide/test)) | stable | Vitest 5.1.2, `vitest.config.ts` |
| `vp lint`, `vp fmt` | Oxlint 1.99.0, Oxfmt 0.84.0 | Oxfmt is beta | Oxlint 1.96, Oxfmt 0.80 through `ultracite` 8.3.2 |
| `vp check` | Oxfmt, Oxlint, and type checks through `tsrs` (7.1.0), a Rust port of the TypeScript 7 checker by the Oxc project (Apache-2.0), when `typeAware` and `typeCheck` are on ([guide](https://viteplus.dev/guide/check)) | stable | `pnpm typecheck`: `@effect/tsgo`'s Effect-patched `tsrs` 7.1.0-rc.2 on every project, with `tsc` 7.0.2 beside it on CI as the gate; and Oxlint's type-aware rules on `tsrs-lint` from `tsrs` 7.1.0-rc.2 |
| `vp pack` | tsdown 0.23 on Rolldown; executables through tsdown's experimental `exe`, Node 25.7 or later ([guide](https://viteplus.dev/guide/pack)) | tsdown is pre-1.0 | Rolldown 1.4.0 itself |
| `vp build` | Vite 8.4 (Rolldown 1.5) for apps | in 1.0 | nothing: workers have no web app; views are single HTML files |
| `vp run` | Vite Task: workspace tasks with caching | in 1.0 | `pnpm -r` scripts, no cache |
| `vp env` | manages the Node version and the package manager | in 1.0 | `packageManager: pnpm@12.26.0`; Node 26.15.0 from `.node-version` and `devEngines.runtime`, `engines.node ^24.22.1 \|\| >=26.12.1` |

`vp test`, `vp lint`, `vp fmt`, `vp check` and `vp run` were run on this repository, from an install outside it; the rest is from the guide:

- **`vp test`** runs a package's tests with `vitest.config.ts` as it is: the same Vitest. It would replace nothing but the word `vitest` in each `test` script; its guide also asks for `vite-plus/test` in place of `vitest` in every test file.
- **`vp lint` and `vp fmt`** refuse `oxlint.config.ts` and `oxfmt.config.ts` (`Expected a lint field`). With a `vite.config.ts` that hands both on, they pass on 300 files of this repository, as the pinned ones do. But they run the Oxlint, Oxfmt and `tsrs` that Vite+ carries (1.99.0, 0.84.0, 7.1.0) and not the ones pinned here (1.96, 0.80, 7.1.0-rc.2); Oxlint 1.99.0 already counts one rule more. Which linter decides what may land is pinned and changed by hand here, and every Vite+ release would move it. `ultracite` and `pnpm lint:counts` start Oxlint themselves, so two versions would judge the same code.
- **`vp check`** has no place for `tsc` as the gate, or for Effect's diagnostics from the patched `tsrs`. It would be a second, weaker check beside `pnpm check` and `pnpm typecheck`.
- **`vp pack`** is tsdown; see above.
- **`vp run`** runs the `package.json` scripts in this pnpm workspace, without a cache unless asked. `pnpm -r` does that here, and the heavy slots and the choice of what a change affects are scripts of the repository's own.
- **`vp env`** overlaps with `packageManager` and `devEngines.runtime`, which already pin pnpm and Node.
- **The Git hooks** stay lefthook's: `vp migrate` leaves them alone and says so.

The licence is no obstacle: Vite+, Vitest, Rolldown, tsdown, Oxlint, Oxfmt and `tsrs` are open source under MIT or Apache-2.0.

## How the move was done

`scripts/to-vitest.ts [<folder>…]` moved each package: its files that imported `node:test`, rewritten on their syntax tree (`to-vitest-transform.ts`, `to-vitest-context.ts`), and its `test` script. The import moves to `vitest` (`after` and `before` becoming `afterAll` and `beforeAll`); `await test(` loses its `await`, since Vitest's `test` registers and returns nothing, and a helper left with no `await` loses its `async` and its callers their `await`; an awaited `Promise.all(xs.map(…))` that only registers tests becomes a `for … of`; a `no-await-in-loop` disable above an `await test(` goes; a context's `after(` becomes `onTestFinished(`. What has no mechanical form it prints, `<file>:<line>: <what>`, and leaves for a person:

- **Top-level code after a test.** Vitest runs every top-level statement while it collects the tests, before any runs: a teardown at the end of a file moved into `afterAll`, and setup or a computed value between tests was read to check that it touches nothing an earlier test changes.
- **`node:test`'s mocks** became a pass-through `vi.spyOn`, restored in `onTestFinished`, where a test only reads what was logged, and `vi.useFakeTimers` for a clock; **`context.diagnostic`** became `await context.annotate`; **a `skip` or `todo` option** became `context.skip(reason)` or `{ todo: true }`.
- **A frame regex** that expected `(file:line:col)` also takes Vitest's frame for an anonymous function, `at file:line:col`; **an export list** read from a module is sorted by name, as Node lists a namespace's keys and Vitest's loader does not.
- **Two tests that waited out a real interval** (five one-second retries of a flow stage; a five-second shutdown grace) take a short one through a parameter instead.

Each package found and passed the same tests under Vitest as under `node --test` on the commit before. A second run of the script changes nothing; a branch that adds `node:test` files runs it again after its rebase.

### What would change this

- `@effect/vitest` dropping support for Vitest, or Effect's own tests leaving Vitest: the main gain would go.
- iii publishing a fake engine or test package: `testLayer` should then be checked against it, and possibly built on it.
- Vite+ running the project's own Oxlint, Oxfmt and `tsrs`, or the pins here moving to the versions a Vite+ release carries: then `vp lint` and `vp fmt` can stand in for them.
- iii's page driver moving to Rolldown: then a page takes the same plugins as a worker's bundle, and esbuild leaves every worker.
- The suite growing past a few minutes: `vp run` caching or Vitest's `--changed` and `--since-last-run` would start to pay.
- A need Node's runner meets and Vitest does not, such as running tests on Node's own type stripping to catch syntax it rejects. `tsc` with `erasableSyntaxOnly` catches that today, and workers run on Node in `pnpm call` and in their bundles.
