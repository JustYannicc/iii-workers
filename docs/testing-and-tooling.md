# Testing and tooling

How the tests here run, what Vitest and `@effect/vitest` would change, what iii itself offers for tests, and which parts of VoidZero's Vite+ would replace anything here. Checked against Effect 4.2.1, `iii-sdk` 0.27.1, Vitest 5.1.2, `@effect/vitest` 4.2.1 and Vite+ 1.9.0.

## Recommendation

1. Vitest 5.1 with `@effect/vitest` 4.2.1 suits these tests better than `node:test`, and moving to it is mechanical: a script and about fifteen edits by hand. `node:assert/strict` stays: no assertion changes.
2. Write new Effect tests with `it.effect`, `it.live` and `layer(...)`; convert an existing test only when it is touched. The migration rewrites no test body.
3. Leave `testLayer` as it is. iii has no Vitest worker and no test harness to build on; its own TypeScript workers run Vitest over private fakes.
4. Do not adopt Vite+ now. `vp test` is the same Vitest, its lint and format are the Oxlint and Oxfmt used here, and its type check is `tsrs`, which runs here without Vite+, with Effect's diagnostics, through `@effect/tsgo`.
5. Keep esbuild in `scripts/pack-worker.ts`. Rolldown or tsdown would replace one `build()` call with no measured gain.

Cost, measured: 202 test files, 1,647 tests, about 5,900 assertions. The change touches 246 files and about 2,000 lines, all but about fifteen sites by script. Wall time is the same as now.

## (a) Vitest and `@effect/vitest`

### What the tests do now

Every package runs `node --test "tests/*.test.ts"` on Node 24 type stripping; the root adds `node --test "scripts/*.test.ts"`. Counted over the tracked files:

| What | Count |
| --- | --- |
| Test files (`*.test.ts`) | 202, in 42 packages and `scripts/` (57,669 lines) |
| `test(...)` calls | 1,647, every one `await test(...)` at the top level |
| `describe(...)` | 2, both in the Effect suite's shim |
| `import assert from "node:assert/strict"` | 200 files |
| `assert.*` calls | 5,887: `equal` 2,403, `deepEqual` 1,725, `ok` 1,291, `match` 300, the rest under 40 each |
| Context helpers | `t.after` 53, `t.mock.method` 3, `context.diagnostic` 3, `afterEach` 1 |
| Effect run by hand | `Effect.runPromise` 184, `runPromiseExit` 24, `runSync` 22 |
| `Effect.provide(TestClock.layer())` | 35, in 13 files |
| Files using `testLayer` | 31 |

`pnpm test` on the tree as committed: 1,827 tests in 42 packages, all passing, in 29 to 43 seconds of wall time (four runs). `workers/obsidian` alone takes 23 seconds; the other packages take under 7 seconds each.

One gap: `packages/iii-effect-workflow/tests/effect-suite/suite.test.ts` (Effect's 49 workflow-engine cases) does not match `tests/*.test.ts`. It runs only through that package's `test:effect-suite` script, which CI does not call.

### What `@effect/vitest` adds

From its source at 4.2.1 (`src/index.ts`, `src/internal/internal.ts` in the [npm package](https://www.npmjs.com/package/@effect/vitest/v/4.2.1)):

- **`it.effect`** runs a scoped Effect with `TestClock` and `TestConsole` already provided. `it.live` runs it on the real clock. Both run the test in `Effect.scoped`, so finalizers run when the test ends, passes or fails.
- **Timeouts interrupt.** The test's `AbortSignal` goes to `Effect.runPromise`, so a test that times out interrupts its fiber; Vitest then waits for the finalizers and reports a defect raised in one. With `node:test` and a hand-written `Effect.runPromise`, a test has no timeout here, and a stuck fiber runs on until `waitFor` gives up after 30 seconds.
- **Failures print as Causes.** Each failure is logged with `Cause.prettyErrors`, all reasons of the Cause, not only the first.
- **`layer(L)("suite", (it) => ...)`** builds a layer once for a block of tests, with `buildPerTest`, `excludeTestServices` and nested `it.layer` for layers that each test needs fresh.
- **`it.prop`** runs a property test over `Schema`s or `Arbitrary`s. No test here is a property test today; a round-trip of every contract's input and output schema would be the first candidate.
- **`it.flakyTest`**, `it.effect.each`, `skipIf`, `runIf`, and assertion helpers (`assertSome`, `assertSuccess`, `assertExitFailure` and others).

What it would change in the files read for this page:

| File | Today | With `@effect/vitest` |
| --- | --- | --- |
| `packages/iii-effect/tests/serve.test.ts` | A `run` helper per file builds `testLayer`, collects events, runs `Effect.runPromise(Effect.result(...))`. | The helper stays: it collects the wide events. `it.effect` saves the `runPromise` line. Little shorter. |
| `packages/iii-effect-adapters/tests/lock.test.ts` | `Effect.runPromise(program.pipe(Effect.provide(worker()), Effect.provide(TestClock.layer())))` at the end of each test. | `it.effect(name, () => Effect.gen(...).pipe(Effect.provide(worker())))`; `TestClock` comes with `it.effect`. One test converted: 71 lines to 68, still passing. The first test sleeps on the real clock and needs `it.live`: a choice per test, not a pattern. |
| `packages/iii-effect-workflow/tests/engine.test.ts` | `boot` starts a worker and each test ends with `await worker.close()`, outside any `finally`: a failed assertion leaves the worker running. | The worker as a scoped layer closes on failure and on timeout. More correct, about as long. |
| `workers/todoist/tests/*.test.ts` | Promise style through `withConnect(...).run(call(...))`. | Only the import changes. |
| `packages/iii-effect-workflow/tests/effect-suite/shim.ts` | 188 lines rebuilding `it.effect`, `it.live`, `describe` and chai's `assert` on `node:test`. | 95 lines: the skip list and the engine layer over `@effect/vitest`'s own `it`. Effect's 42 cases pass and 7 skip, as before. |

The gain is correctness at the edges (cleanup on failure, interrupt on timeout, full Causes) more than length. About 61 test files, almost all in `packages/iii-effect*`, run Effects by hand and would benefit; the worker tests mostly call through promise helpers and would not.

### What the test linters see

Lint rules about tests are written for Vitest, so some guard nothing on `node:test`. Each rule of [`@interfere/landmines`](https://www.npmjs.com/package/@interfere/landmines) 0.4.0 was checked with one fixture written twice, once per runner:

- **Fire on both:** `no-fixed-sleep`, `no-flake-masking`, `no-unsignaled-poll`, `no-shared-signal`, `no-cold-start-in-test`, `no-cold-import-in-test`, `no-imported-mutation`.
- **Fire on Vitest only:** `no-test-doubles` (it does not see `node:test`'s `mock.method`, `t.mock.fn` or `mock.module`), `no-conditional-expect` (it does not see `node:assert` under an `if`), `no-elapsed-time-bound` (it does not see `assert.ok(Date.now() - start < 100)`).
- **Written with Vitest in mind:** `no-cold-start-in-test` and `no-cold-import-in-test` reason from Vitest's 5-second default timeout, which `node:test` does not have, and `no-flake-masking` reads `node:test`'s `{ timeout }` as raising a limit where it sets one.

Ultracite's `vitest` preset (`vitest/no-conditional-expect` and the rest) likewise sees only Vitest. They key on Vitest's and Jest's APIs, so `node:test`'s mocks and `node:assert` pass them unseen. So three test rules guard nothing on `node:test` that they would guard on Vitest; teaching landmines `node:test` would be the other way to close that. That is one more point for the move, not the deciding one.

### Does it run here

With Vitest 5.1.2 and `@effect/vitest` 4.2.1 at the root of a copy of this tree:

- **TypeScript files and settings.** Vitest transforms `.ts` itself through Vite's Oxc transform, not Node's type stripping. Imports with `.ts` extensions resolve; `erasableSyntaxOnly` and `verbatimModuleSyntax` are compile-time settings that the transform does not need. All 199 package test files ran.
- **TypeScript 7.** Vitest does not type-check. `pnpm -r typecheck` with `tsc` 7.0.2 passes over the converted tests with Vitest's and `@effect/vitest`'s types, after the one fix listed below.
- **`node:assert` under Vitest.** Works unchanged: a failing `assert.match` is reported with expected and received values. Nothing has to move to `expect`.
- **Versions.** `@effect/vitest` 4.2.1 has peers `vitest >=5.0.0 <6.0.0` and `effect ^4.2.1`. It does not support Vitest 4. Vitest 5.1.2 needs Node `^22.18.0 || ^24.11.0 || >=26.0.0` and Vite 6.4, 7 or 8; the repository's `engines` (`>=24.11`) and CI (Node 24) fit. [Vitest 5.0](https://vitest.dev/blog/vitest-5.html) came out on 3 September 2026, [5.1](https://vitest.dev/blog/vitest-5-1) on 2 November; 5.1.2 is from 25 November.
- **Result.** 199 files, 1,869 tests passed and 7 skipped: the 1,827 from before plus Effect's 49 suite cases, which Vitest's `tests/**/*.test.ts` include picks up.
- **Footprint.** About 40 packages (Vite, Rolldown, Lightning CSS, chai and Vitest's own), and 645 more lines in `pnpm-lock.yaml`.

Configuration: one `vitest.config.ts` at the root, with one project per package, and a four-line setup file. No package needs its own config.

```ts
// vitest.config.ts
const packages = ["packages", "workers"].flatMap((group) =>
  readdirSync(group).map((name) => `${group}/${name}`)
);
export default defineConfig({
  test: {
    testTimeout: 30_000, // node:test has none; waitFor gives up at 30 s
    hookTimeout: 30_000,
    restoreMocks: true, // as node:test's t.mock restores after each test
    projects: packages.map((root) => ({
      extends: true,
      test: {
        include: ["tests/**/*.test.ts"],
        name: root,
        provide: { packageRoot: root },
        root,
        setupFiles: [path.resolve(import.meta.dirname, "vitest.setup.ts")],
      },
    })),
  },
});
// vitest.setup.ts: each package's tests run in its own directory, as `node --test` did.
process.chdir(path.resolve(import.meta.dirname, inject("packageRoot")));
```

The `chdir` matters: tests in `packages/iii-effect` assert that stack traces lose `process.cwd()`, which is the package directory under `node --test`. Each package's `test` script becomes `vitest run --project <package>` or stays a `pnpm -r` run of `vitest run`; the root `test` becomes one `vitest run`.

### Time

| Run | Wall time |
| --- | --- |
| `node --test`, per package through `pnpm -r` | 32.2, 43.4, 29.4, 35.1 s |
| `vitest run`, all packages as projects in one process | 30.3, 32.1, 24.2, 34.6 s |

Run alternately; the two are the same within the noise. `workers/obsidian` sets the floor in both. CI time on GitHub's runners was not measured.

### Is it mechanical

After the four patterns below and the hand edits in the table, the whole suite, `pnpm -r typecheck` and `oxlint` on the tests pass.

| Pattern | Sites | By |
| --- | --- | --- |
| `from "node:test"` to `from "vitest"` (`test`, `afterEach`, `type TestContext`) | 201 files | script |
| `await test(` to `test(`: Vitest's `test` returns nothing, and type-aware lint refuses the `await` (`await-thenable`, `no-confusing-void-expression`) | 1,627 | script |
| `t.after(` to `t.onTestFinished(` | 53 | script |
| `"test": "node --test \"tests/*.test.ts\""` to `"test": "vitest run"` | 42 | script |
| `import assert from "node:assert/strict"` and every `assert.*` | 200 files | unchanged |
| A context parameter named `test`, not `t` (`workers/media`, `workers/reader` harnesses) | 2 | person |
| `t.mock.method(console, "error", f)` to `vi.spyOn(console, "error").mockImplementation(f)`; `.mock.calls[0]?.arguments[0]` to `.mock.calls[0]?.[0]` | 3 | person |
| `context.diagnostic(...)` to `await context.annotate(...)` | 3 | person |
| A structural type `{ after: ... }` for the context (`workers/events`) | 1 | person |
| A stack-frame regex expecting `(tests/wire.test.ts:L:C)`; under Vitest the frame has no parentheses | 1 | person |
| Helpers that wrapped `await test(...)` are now `async` with no `await` (`require-await`), or keep an unused `t` | 4 | person |
| `prefer-await-to-callbacks` newly reported in `packages/iii-effect/tests/contract.test.ts` | 2 | person |
| The Effect suite's shim, onto `@effect/vitest`; drop `test:effect-suite` | 1 | person |
| A 5-second test (`workers/gateway` front door) over Vitest's default timeout | config | `testTimeout` |

Nothing changes in `src/`. Tests that spawn `node` on `.ts` files (`packages/iii-effect/tests/main.test.ts`, `workers/agent-guard`, `workers/obsidian`) still run those files on Node's type stripping.

## (b) iii and Vitest

**iii has no Vitest worker and no Vitest integration.** What exists is Vitest as a development tool inside iii's own repositories:

- **The registry.** A search for `vitest` on [the registry](https://iii.dev/registry/search?q=vitest) returns no Vitest worker (it matches `document`, `voice`, `web`, `vscode`, `system`, `configuration` and the `registry-cli` executable on loose terms). Searches for `test`, `testing`, `test runner`, `unit test` and `jest` return no test runner either. The closest workers are [`harness-e2e`](https://iii.dev/registry/workers/harness-e2e), a Rust binary that measures an agent harness against E2E scenarios (`e2e::dashboard::*`), and [`eval`](https://github.com/iii-hq/workers/tree/main/eval), which analyses agent sessions. Neither runs unit tests.
- **The docs.** None of the 69 pages in https://iii.dev/docs/llms.txt (0.27.x) mentions Vitest or a test harness for workers.
- **The SDK.** [`iii-sdk`](https://github.com/iii-hq/iii/tree/main/sdk/packages/node/iii) 0.27.1 tests itself with Vitest 4.1 (`vitest run`, `@vitest/coverage-v8`), against a real engine at `III_URL` and a fake WebSocket engine (`tests/observe-fake-engine.ts`). The npm package ships its `vitest.config.ts` but no test helpers: its exports are `.`, `stream`, `state`, `helpers`, `runtime`, `errors`, `internal`, `engine`, `protocol`. [`@iii-dev/helpers`](https://www.npmjs.com/package/@iii-dev/helpers) 0.27.1 exports `http`, `queue`, `stream`, `observability` and `worker-connection-manager`: no test helpers.
- **The stock workers** ([iii-hq/workers](https://github.com/iii-hq/workers) at `c5c9e5b`). Six TypeScript workers run Vitest 3 on their own fakes: `claude-code`, `pi`, `cursor`, `opencode`, `vscode` and `control-plane`; `claude-code/tests/_helpers/fake-iii.ts` is an in-memory `IIIClient` with `state::*` on a `Map`, recorded calls and observers. About forty worker UIs (`<worker>/ui`, `packages/native-ui*`) run Vitest 4.1 from the workspace catalog. None of these fakes is published.
- **GitHub.** A code search across the `iii-hq` organisation for `vitest` finds only these configs and lockfiles.

So `testLayer` should ignore it: there is nothing to sit on or beside. `testLayer` already does what those private fakes do, through the same contracts the worker serves, with wide events and an `intercept` hook. If iii publishes a fake engine or a test package later, a `testLayer` backed by it would check our assumptions about the engine; [upstream.md](upstream.md) is where to record the ask. Moving to Vitest puts this repository on the same runner as iii's TypeScript code, which makes such a package easier to adopt if it comes.

## (c) The VoidZero stack

**Vite+** is one CLI, `vp`, over Vite, Vitest, Oxlint, Oxfmt, Rolldown, tsdown and Vite Task. [Vite+ 1.0](https://voidzero.dev/posts/announcing-vite-plus-1-0) was released on 28 September 2026, "stable, MIT licensed" and free; 1.9.0 is from 3 December. Remote caching is planned and not offered; no price is published. The [guide](https://viteplus.dev/guide) and the 1.9.0 package say what each command runs:

| Command | Runs | Status | Here now |
| --- | --- | --- | --- |
| `vp test` | Vitest 5.1.2, config in a `test` block of `vite.config.ts`, APIs from `vite-plus/test` ([guide](https://viteplus.dev/guide/test)) | stable | `node --test`; Vitest 5.1.2 after the migration |
| `vp lint`, `vp fmt` | Oxlint 1.96.0, Oxfmt 0.81.0 | Oxfmt is beta | Oxlint 1.96, Oxfmt 0.80 through `ultracite` 8.3.2 |
| `vp check` | Oxfmt, Oxlint, and type checks through `tsrs` (7.1.0-rc.3), a Rust port of the TypeScript 7 checker by the Oxc project (Apache-2.0), when `typeAware` and `typeCheck` are on ([guide](https://viteplus.dev/guide/check)) | `tsrs` is a release candidate | `pnpm typecheck`: `tsc` 7.0.2 on every project as the gate, with `@effect/tsgo`'s Effect-patched `tsrs` 7.1.0-rc.2 beside it; and `oxlint-tsgolint` |
| `vp pack` | tsdown 0.23 on Rolldown; executables through tsdown's experimental `exe`, Node 25.7 or later ([guide](https://viteplus.dev/guide/pack)) | tsdown is pre-1.0 | esbuild 0.27, one `build()` call in `scripts/pack-worker.ts` |
| `vp build` | Vite 8.4 (Rolldown 1.4) for apps | in 1.0 | nothing: workers have no web app; views are single HTML files |
| `vp run` | Vite Task: workspace tasks with caching | in 1.0 | `pnpm -r` scripts, no cache |
| `vp env` | manages the Node version and the package manager | in 1.0 | `packageManager: pnpm@12.26.0`, `engines.node >=24.11` |

Weighed one part at a time:

- **`vp test`.** The same Vitest the migration brings, with the config in `vite.config.ts` and imports from `vite-plus/test` instead of `vitest`. Adopting Vite+ first would make every test import a Vite+ import; adopting Vitest first keeps that a one-line change later.
- **`vp lint` and `vp fmt`.** The same Oxlint and Oxfmt versions as here. `ultracite` is the standards layer here and its presets are imported into `oxlint.config.ts` and `oxfmt.config.ts`; moving them into `vite.config.ts` gains nothing and couples lint rules to the Vite+ release train.
- **`vp check`.** Its type check is `tsrs`. `@effect/tsgo` runs an Effect-patched `tsrs` on its own (`effect-tsgo tsrs --noEmit`), giving the type errors and Effect's own diagnostics in one pass; on this tree it agreed with `tsc` 7.0.2 with no differences, at about a third of the CPU. That is the checker worth taking, and it needs no Vite+. Oxlint 1.92 and later can also use `tsrs-lint` in place of `oxlint-tsgolint` for type-aware rules (not tried here).
- **`vp pack`, Rolldown and tsdown against esbuild.** `pack-worker` bundles each worker into one ESM file for `node24` with esbuild; packing all 35 workers takes 25.7 seconds, most of it process start-up and tarballs. Rolldown 1.4 is past 1.0; tsdown 0.23 is not, nor is esbuild (0.27 here, 0.28.2 latest). A swap would rewrite about 15 lines and test every bundle again, for no measured gain. Rolldown's plugin model would matter only if a bundle needed transforms esbuild lacks; none does.
- **`vp run`.** Caching would skip unchanged packages' tests in CI. With the whole suite near 30 seconds, the gain is small, and caching tests that call a fake engine needs care with inputs.
- **`vp env`.** Overlaps with pnpm's `packageManager` and Node's `engines`, which already pin both.

Risks: Vite+ is past 1.0 but its pack is not and its type checker is a release candidate; it is one more layer between the repository and tools it already pins directly; config moves into `vite.config.ts` blocks that only `vp` reads; and it adds no capability the parts here lack. The licence is no risk: Vite+, Vitest, Rolldown, tsdown, Oxlint and Oxfmt are MIT.

## The migration pull request

One mechanical change. A pull request open beside it that adds tests conflicts with it in those tests.

1. **A script, `scripts/to-vitest.ts`,** written like `scripts/rename-plain.ts`: safe to run again, with `--check` that lists what is left and exits 1. It does the four scripted patterns above and nothing else.
2. **Dependencies.** Add `vitest` 5.1.2 and `@effect/vitest` 4.2.1 as exact root `devDependencies`; `pnpm install`.
3. **Config.** Add `vitest.config.ts` and `vitest.setup.ts` at the root (above). Change the root `test` script to `vitest run && node --test "scripts/*.test.ts"`, or move `scripts/` in as one more project.
4. **Run the script, then the hand edits** in the table above (about fifteen sites, each named). Replace the Effect suite's shim with `@effect/vitest`; drop `test:effect-suite`, since the include now covers it.
5. **Guard.** Add `node scripts/to-vitest.ts --check` to CI, so a pull request that still imports `node:test` fails with the command that fixes it.
6. **Docs.** `AGENTS.md` (how tests are written), `packages/iii-effect/README.md` (testing on `testLayer` under `it.effect`), `docs/iii-way.md` (the conventions row on tests), and `workers/greeter/tests` so `pnpm new-worker` scaffolds Vitest.

Checked before merging: the script's `--check` is clean; `pnpm check`, `pnpm check:public`, `pnpm check:worker`, `pnpm typecheck`, `pnpm exec tsc --noEmit -p tsconfig.json` pass; Vitest reports at least the test count `node --test` reported on the base commit, plus the Effect suite's 49 cases; and `pnpm pack-worker` still builds every worker.

Open pull requests that land afterwards rebase and run `node scripts/to-vitest.ts`, as with `rename-plain`. The pull request touches only `tests/`, `package.json` files, the lockfile and the root config, so a service pull request conflicts only in its own `package.json` test script and the lockfile, both regenerated by the script and `pnpm install`.

Estimated size: about 246 files and about 2,000 lines changed each way, nearly all one-line substitutions; 645 lockfile lines; two new config files. Converting test bodies to `it.effect` is not part of it.

### What would change this

- `@effect/vitest` dropping support for Vitest, or Effect's own tests leaving Vitest: the main gain would go.
- iii publishing a fake engine or test package: `testLayer` should then be checked against it, and possibly built on it.
- tsdown reaching 1.0: then `vp pack` is worth a second look, and Vite+ as a whole with it. `tsrs` is already worth taking on its own, through `@effect/tsgo`.
- The suite growing past a few minutes: `vp run` caching or Vitest's `--changed` and `--since-last-run` would start to pay.
- A need Node's runner meets and Vitest does not, such as running tests on Node's own type stripping to catch syntax it rejects. `tsc` with `erasableSyntaxOnly` catches that today, and workers run on Node in `pnpm call` and in their bundles.
