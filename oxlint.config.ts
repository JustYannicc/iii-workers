import { defineConfig } from "oxlint";
import type { DummyRuleMap } from "oxlint";
import antiSlop from "ultracite/oxlint/anti-slop";
import core from "ultracite/oxlint/core";
import gdp from "ultracite/oxlint/gdp";
import react from "ultracite/oxlint/react";

import countsFile from "./lint-counts.json" with { type: "json" };

// The type-aware rules run on tsrs-lint (the `tsrs` package; oxlint finds it in node_modules/.bin),
// in its default mode, never its fast preset: under fast mode a TS2589 in one file can leave types
// in another as `any` (oxc-project/tsrs#1067), and a finite recursive type can be refused
// (oxc-project/tsrs#1035). Set here because every oxlint run loads this file and starts tsrs-lint
// with its environment: `pnpm check`, `pnpm lint:counts`, the edit hook and CI alike.
process.env.TSRS_FAST = "0";

// @interfere/landmines: rules against the shortcuts that make a check green without making it
// true (a mocked subject, a fixed sleep, a retried flake, a raised timeout). Every rule of its
// recommended set is an error; docs/iii-way.md has the table of the others and why each is on or
// off. `allow` counts what was there when it was adopted, exactly, so the list only shrinks.
// Registered here by name: ultracite 8.3.2's landmines preset loads entry points landmines 0.2
// dropped, so it cannot load 0.4 (fixed on ultracite's main, haydenbleasel/ultracite#895, in no
// release of 8.3). With a release that has it, `ultracite/oxlint/landmines` in `extends` carries
// the recommended set, and this list keeps only where we differ (`allow` counts, `tests/` folders
// instead of colocated tests, comments that say why).
const landmines = {
  // ── recommended: correctness ──
  "landmines/no-conditional-expect": "error",
  "landmines/no-project-max-workers": "error",
  "landmines/no-self-container-query": "error",
  "landmines/no-silent-catch": "error",
  "landmines/no-stale-render-assertion": "error",
  "landmines/strict-msw": "error",
  // ── recommended: suspicious ──
  "landmines/no-clipboard-read-text": "error",
  // The import runs after the test sets the environment it reads.
  "landmines/no-cold-import-in-test": [
    "error",
    {
      allow: {
        "workers/anki/tests/private.test.ts": 1,
        "workers/gitlab/tests/private.test.ts": 1,
        "workers/obsidian/tests/private.test.ts": 1,
      },
    },
  ],
  // The process is what these tests test (git, tar, a worker's exit code, its shutdown on
  // SIGTERM); a cold start fits under Vitest's 30 s ceiling.
  "landmines/no-cold-start-in-test": [
    "error",
    {
      allow: {
        "packages/iii-effect/tests/across-call-scope.test.ts": 2,
        "packages/iii-effect/tests/main.test.ts": 3,
        "scripts/check-public.test.ts": 6,
        "scripts/tarball.test.ts": 2,
        "workers/obsidian/tests/repository.test.ts": 18,
      },
    },
  ],
  "landmines/no-elapsed-time-bound": "error",
  // A window in which nothing may happen: there is no event to wait for, and a slow machine can
  // only make it pass.
  "landmines/no-fixed-sleep": [
    "error",
    {
      allow: {
        "packages/iii-effect-workflow/tests/faults.test.ts": 1,
      },
    },
  ],
  // Effect's own suite, ported as it is; a bound on a test that hangs without a backoff; and
  // Vitest's one ceiling for every test, 30 s, as waitFor gives up (node:test had none).
  "landmines/no-flake-masking": [
    "error",
    {
      allow: {
        "packages/iii-effect-workflow/tests/effect-suite/suite.test.ts": 3,
        "packages/iii-effect/tests/session-ends.test.ts": 1,
        "vitest.config.ts": 1,
      },
    },
  ],
  // The workflows under test read a switch the test flips.
  "landmines/no-imported-mutation": [
    "error",
    {
      allow: {
        "packages/iii-effect-workflow/tests/recovery.test.ts": 3,
        "workers/chat-history/tests/meaning.test.ts": 3,
        "workers/chat-history/tests/sources.test.ts": 5,
      },
    },
  ],
  "landmines/no-parameter-branch": "error",
  "landmines/no-shared-signal": "error",
  "landmines/no-styling-class-assertion": "error",
  "landmines/no-test-doubles": "error",
  "landmines/no-unsignaled-poll": "error",
  // ── beyond recommended: the ones that agree with a convention here ──
  "landmines/no-github-scripts": "error",
  "landmines/no-inline-hex-encoding": "error",
  "landmines/package-exports": "error",
} satisfies DummyRuleMap;

// Ultracite's optional presets, on (docs/iii-way.md has the table). anti-slop is bundled in
// ultracite; gdp's plugin comes with @gdp-ts/core. React applies to the pages under `ui/` and to
// iii-effect-ui's React side. Console pages are also linted by iii's own `lintWorkerUi` when they build.
const off = {
  // Layout is oxfmt's; its autofix would reflow nearly every file.
  "anti-slop/require-readable-spacing": "off",
  // Effect's missingReturnYieldStar wants `return yield* Effect.fail(…)` in a generator that
  // returns nothing else, which this rule reports. It takes no option for generators, and an
  // override can pick files only; tsconfig's noImplicitReturns covers a missed return instead.
  "typescript/consistent-return": "off",
} satisfies DummyRuleMap;

// The one named exception to two jsx-a11y rules, in the one file it covers: PageScroll, the column
// every page's content scrolls in, is a named region (a role jsx-a11y counts as non-interactive)
// with a tab stop and a focus handler, because a scrollable region must be reachable and operable
// by keyboard (WCAG 2.1.1, Keyboard). Counted: one finding of each rule, both in that file.
const scrollRegion = {
  files: ["packages/iii-effect-ui/src/page-scroll.tsx"],
  plugins: react.plugins,
  rules: {
    "jsx-a11y/no-noninteractive-element-interactions": "off",
    "jsx-a11y/no-noninteractive-tabindex": "off",
  },
} as const;

// Findings that were there when a rule was adopted, counted per file in lint-counts.json: the rule
// is off in those files only, and `scripts/lint-counts.ts` (part of `pnpm check`) fails when a
// count grows or shrinks, so the list only goes down. `LINT_COUNTED=1` turns them all on, for that
// script.
const counts: Readonly<Record<string, Readonly<Record<string, number>>>> =
  countsFile;
const counted = process.env.LINT_COUNTED === "1" ? {} : counts;
// An override that names a rule of a built-in or JS plugin has to declare that plugin too.
const pluginOf = (rule: string) => {
  if (/^(?:react|jsx-a11y)\//u.test(rule)) {
    return { plugins: react.plugins };
  }
  return {};
};
const countedOff = Object.entries(counted).flatMap(([rule, files]) =>
  Object.keys(files).length === 0
    ? []
    : [
        {
          files: Object.keys(files),
          ...pluginOf(rule),
          rules: { [rule]: "off" as const },
        },
      ]
);

export default defineConfig({
  env: core.env,
  extends: [core, gdp, antiSlop],
  // The examples, packages/ui-sdk-effect and console-blocks' regeneration install on their own
  // (pnpm-workspace.yaml leaves them out), so their types are not here to lint against; each lints
  // itself with its own config in CI.
  ignorePatterns: [
    ...core.ignorePatterns,
    "examples/**",
    "packages/ui-sdk-effect/**",
    "packages/console-blocks/regenerate/**",
    // Declarations tsc writes for console-blocks' generated files; a test keeps them current.
    "packages/console-blocks/types/**",
  ],
  jsPlugins: [
    { name: "landmines", specifier: "@interfere/landmines" },
    ...(antiSlop.jsPlugins ?? []),
    ...(gdp.jsPlugins ?? []),
  ],
  options: { typeAware: true },
  overrides: [
    ...(gdp.overrides ?? []),
    {
      files: [
        "**/ui/**/*.ts",
        "**/ui/**/*.tsx",
        "packages/iii-effect-ui/src/**/*.ts",
        "packages/iii-effect-ui/src/**/*.tsx",
      ],
      plugins: react.plugins,
      rules: react.rules,
    },
    scrollRegion,
    ...countedOff,
  ],
  rules: {
    // Effect's error classes come from factories (`Schema.TaggedError<E>()("E", …)`), which this rule takes for a throw.
    "unicorn/throw-new-error": "off",
    ...landmines,
    ...off,
  },
});
