import assert from "node:assert/strict";

import { test } from "vitest";

import { shipsTsrs, tsrsTarget } from "./tsrs.ts";
import {
  canaryProblem,
  diagnosticsOf,
  foldersOf,
  passed,
  projectFailures,
  runsTsc,
  WITH_TSC,
} from "./typecheck.ts";
import { projectsOf } from "./worker-shape.ts";

const ok = { exitCode: 0, output: "" };
const typeError =
  "src/a.ts(1,7): error TS2322: Type 'number' is not assignable to type 'string'.\n";
// Split, so the type check does not read the fixture as one of its own.
const effectCode = ["TS", "377001"].join("");
const floating = `src/a.ts(4,3): error ${effectCode}: This Effect value is neither yielded nor used in an assignment. effect(floatingEffect)\n`;

test("a package's projects come from its tsc typecheck script", () => {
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

test("a report splits into TypeScript's and Effect's diagnostics, with their further lines", () => {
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

const failed = { exitCode: 2, output: typeError };

test("a clean project has no failure, whichever checkers ran", () => {
  assert.deepEqual(projectFailures("p", { tsrs: ok }), []);
  assert.deepEqual(projectFailures("p", { tsc: ok, tsrs: ok }), []);
  assert.deepEqual(projectFailures("p", { tsc: ok }), []);
});

test("a TypeScript error fails under either checker alone, and is said once when both report it", () => {
  assert.match(
    projectFailures("p", { tsrs: failed }).join(","),
    /^p: tsrs fails\.\nsrc\/a\.ts/u
  );
  assert.match(
    projectFailures("p", { tsc: failed }).join(","),
    /^p: tsc fails\./u
  );
  const both = projectFailures("p", { tsc: failed, tsrs: failed });
  assert.equal(both.length, 1);
  assert.match(both[0] ?? "", /^p: tsc fails\./u);
});

test("Effect's errors and warnings fail on their own; suggestions do not", () => {
  const found = projectFailures("p", {
    tsrs: { exitCode: 2, output: floating },
  });
  assert.equal(found.length, 1);
  assert.match(found[0] ?? "", /Effect's diagnostics.*floatingEffect/su);
  const suggestion = floating.replace("error", "suggestion");
  assert.deepEqual(
    projectFailures("p", { tsrs: { exitCode: 0, output: suggestion } }),
    []
  );
});

test("a TypeScript diagnostic only one checker reports fails, with both reports, whichever it is", () => {
  const onlyTsrs = projectFailures("p", { tsc: ok, tsrs: failed });
  assert.equal(onlyTsrs.length, 1);
  assert.match(
    onlyTsrs[0] ?? "",
    /disagree.*--- tsc\n\(nothing\)\n--- tsrs\nsrc\/a\.ts/su
  );
  const onlyTsc = projectFailures("p", { tsc: failed, tsrs: ok });
  assert.equal(onlyTsc.length, 1);
  assert.match(
    onlyTsc[0] ?? "",
    /disagree.*--- tsc\nsrc\/a\.ts.*--- tsrs\n\(nothing\)/su
  );
  // The same error reported at another place is a disagreement too.
  const elsewhere = { exitCode: 2, output: typeError.replace("1,7", "2,7") };
  assert.match(
    projectFailures("p", { tsc: failed, tsrs: elsewhere }).join(","),
    /disagree/u
  );
  // Beside a floating Effect, both are said.
  const both = projectFailures("p", {
    tsc: ok,
    tsrs: { exitCode: 2, output: `${typeError}${floating}` },
  });
  assert.equal(both.length, 2);
  assert.match(both[1] ?? "", /floatingEffect/u);
});

test("a checker that fails without a diagnostic fails the project", () => {
  const crashed = { exitCode: 1, output: "panic" };
  assert.match(
    projectFailures("p", { tsrs: crashed }).join(","),
    /tsrs exited 1 without a diagnostic.*panic/su
  );
  assert.match(
    projectFailures("p", { tsc: crashed, tsrs: ok }).join(","),
    /tsc exited 1 without a diagnostic/u
  );
});

test("a checker that stops after some diagnostics is not taken for a whole report", () => {
  const panicked = {
    exitCode: 101,
    output: `${typeError}thread 'main' panicked\n`,
  };
  const found = projectFailures("p", { tsrs: panicked });
  assert.equal(found.length, 2);
  assert.match(
    found[1] ?? "",
    /tsrs exited 101 so it may not have reported everything.*panicked/su
  );
});

test("tsc failing with nothing but Effect's codes still fails", () => {
  const odd = { exitCode: 2, output: floating };
  assert.match(
    projectFailures("p", { tsc: odd, tsrs: ok }).join(","),
    /tsc exited 2 without a diagnostic/u
  );
});

test("a flag is not taken for a folder to check", () => {
  assert.deepEqual(foldersOf(["workers/greeter/", WITH_TSC]), [
    "workers/greeter",
  ]);
});

test("tsc runs on CI, when asked for, and where there is no tsrs", () => {
  assert.equal(runsTsc({ args: [], env: {}, tsrs: true }), false);
  assert.equal(runsTsc({ args: ["--all"], env: {}, tsrs: true }), false);
  assert.equal(runsTsc({ args: [WITH_TSC], env: {}, tsrs: true }), true);
  assert.equal(runsTsc({ args: [], env: { CI: "true" }, tsrs: true }), true);
  assert.equal(runsTsc({ args: [], env: {}, tsrs: false }), true);
});

test("a clean run names the checkers that ran, and says when tsc is left to CI", () => {
  assert.match(passed({ tsc: true, tsrs: true }), /^tsc passes, tsrs agrees/u);
  assert.match(passed({ tsc: false, tsrs: true }), /CI runs tsc beside it$/u);
  assert.equal(passed({ tsc: true, tsrs: false }), "tsc passes");
});

test("tsrs runs where @effect/tsgo ships it; musl and 32-bit ARM are skipped", () => {
  assert.equal(shipsTsrs(tsrsTarget("linux", "x64", "2.36")), true);
  assert.equal(shipsTsrs(tsrsTarget("darwin", "arm64", undefined)), true);
  assert.equal(shipsTsrs(tsrsTarget("win32", "x64", undefined)), true);
  assert.equal(tsrsTarget("linux", "x64", undefined), "linux-x64-musl");
  assert.equal(shipsTsrs(tsrsTarget("linux", "x64", undefined)), false);
  assert.equal(shipsTsrs(tsrsTarget("linux", "arm", "2.36")), false);
  assert.equal(shipsTsrs(tsrsTarget("freebsd", "x64", undefined)), false);
});

test("the canary fails the check when its floating Effect goes unreported", () => {
  assert.deepEqual(canaryProblem("c", { exitCode: 2, output: floating }), []);
  assert.match(
    canaryProblem("c", { exitCode: 0, output: "" })[0] ?? "",
    /did not report the canary's floating Effect/u
  );
});
