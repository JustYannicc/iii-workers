import assert from "node:assert/strict";
import { test } from "node:test";

import { shipsTsrs, tsrsTarget } from "./tsrs.ts";
import { canaryProblem, diagnosticsOf, projectFindings } from "./typecheck.ts";
import { projectsOf } from "./worker-shape.ts";

const ok = { exitCode: 0, output: "" };
const typeError =
  "src/a.ts(1,7): error TS2322: Type 'number' is not assignable to type 'string'.\n";
// Split, so the type check does not read the fixture as one of its own.
const effectCode = ["TS", "377001"].join("");
const floating = `src/a.ts(4,3): error ${effectCode}: This Effect value is neither yielded nor used in an assignment. effect(floatingEffect)\n`;

await test("a package's projects come from its tsc typecheck script", () => {
  assert.deepEqual(projectsOf("tsc --noEmit -p tsconfig.json"), [
    "tsconfig.json",
  ]);
  assert.deepEqual(
    projectsOf(
      "tsc --noEmit -p tsconfig.json && tsc --noEmit -p ui/tsconfig.json"
    ),
    ["tsconfig.json", "ui/tsconfig.json"]
  );
  assert.equal(projectsOf("vitest run"), undefined);
  assert.equal(projectsOf(""), undefined);
});

await test("a report splits into TypeScript's and Effect's diagnostics, with their further lines", () => {
  const { effect, plain } = diagnosticsOf(
    `${typeError}  Type 'number' is not 'string'.\n${floating}error TS5083: Cannot read file 'x'.\n`
  );
  assert.deepEqual(
    [...plain.keys()],
    ["src/a.ts(1,7): error TS2322", "error TS5083"]
  );
  assert.equal(plain.get("src/a.ts(1,7): error TS2322")?.length, 2);
  assert.deepEqual([...effect.keys()], [`src/a.ts(4,3): error ${effectCode}`]);
});

const none = { failures: [], warnings: [] };

await test("a clean project on both checkers has no finding", () => {
  assert.deepEqual(projectFindings("p", ok, ok), none);
});

await test("tsc is the gate: what it reports fails, and the checkers agreeing does not excuse it", () => {
  const failed = { exitCode: 2, output: typeError };
  const { failures, warnings } = projectFindings("p", failed, failed);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? "", /^p: tsc fails\./u);
  assert.deepEqual(warnings, []);
});

await test("Effect's errors and warnings fail on their own; suggestions do not", () => {
  const { failures } = projectFindings("p", ok, {
    exitCode: 2,
    output: floating,
  });
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? "", /Effect's diagnostics.*floatingEffect/su);
  const suggestion = floating.replace("error", "suggestion");
  assert.deepEqual(
    projectFindings("p", ok, { exitCode: 0, output: suggestion }),
    none
  );
});

await test("a TypeScript diagnostic only one checker reports warns, with both outputs, and fails nothing", () => {
  const { failures, warnings } = projectFindings("p", ok, {
    exitCode: 2,
    output: typeError,
  });
  assert.deepEqual(failures, []);
  assert.equal(warnings.length, 1);
  assert.match(
    warnings[0] ?? "",
    /disagree.*warns.*--- tsc\n\(nothing\)\n--- tsrs\nsrc\/a\.ts/su
  );
  // Beside a floating Effect, the disagreement still only warns and the Effect still fails.
  const both = projectFindings("p", ok, {
    exitCode: 2,
    output: `${typeError}${floating}`,
  });
  assert.equal(both.failures.length, 1);
  assert.match(both.failures[0] ?? "", /floatingEffect/u);
  assert.equal(both.warnings.length, 1);
});

await test("tsrs failing without a diagnostic fails; tsrs skipped leaves tsc alone", () => {
  assert.match(
    projectFindings("p", ok, { exitCode: 1, output: "panic" }).failures[0] ??
      "",
    /tsrs exited 1 without a diagnostic/u
  );
  assert.deepEqual(projectFindings("p", ok, undefined), none);
});

await test("tsrs runs where @effect/tsgo ships it; musl and 32-bit ARM are skipped", () => {
  assert.equal(shipsTsrs(tsrsTarget("linux", "x64", "2.36")), true);
  assert.equal(shipsTsrs(tsrsTarget("darwin", "arm64", undefined)), true);
  assert.equal(shipsTsrs(tsrsTarget("win32", "x64", undefined)), true);
  assert.equal(tsrsTarget("linux", "x64", undefined), "linux-x64-musl");
  assert.equal(shipsTsrs(tsrsTarget("linux", "x64", undefined)), false);
  assert.equal(shipsTsrs(tsrsTarget("linux", "arm", "2.36")), false);
  assert.equal(shipsTsrs(tsrsTarget("freebsd", "x64", undefined)), false);
});

await test("the canary fails the check when its floating Effect goes unreported", () => {
  assert.deepEqual(canaryProblem("c", { exitCode: 2, output: floating }), []);
  assert.match(
    canaryProblem("c", { exitCode: 0, output: "" })[0] ?? "",
    /did not report the canary's floating Effect/u
  );
});
