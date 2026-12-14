// A contract that narrows the key guard is allowed only where the list says so, with why.
import assert from "node:assert/strict";

import { test } from "vitest";

import { keyGuardProblems, malformedModes } from "./key-guard-modes.ts";

const source = (guard: string, id = '"engine::observers::get"') => ({
  path: "src/recorder.ts",
  text: `const get = defineFunction({ description: "d", id: ${id}, input: I, output: O, keyGuard: "${guard}" });`,
});

const listed = (mode: string, id = "engine::observers::get") => ({
  file: "src/recorder.ts",
  id,
  mode,
  why: "the engine builds it",
  worker: "events",
});

test("a narrowed contract the list does not name fails, naming the fix", () => {
  const [problem] = keyGuardProblems("events", [source("read")], []);
  assert.match(
    problem ?? "",
    /keyGuard: "read" on engine::observers::get is not listed/u
  );
});

test("a listed one passes; one listed for another mode or worker does not", () => {
  assert.deepEqual(
    keyGuardProblems("events", [source("read")], [listed("read")]),
    []
  );
  assert.equal(
    keyGuardProblems("events", [source("caller")], [listed("read")]).length,
    2
  );
  assert.equal(
    keyGuardProblems("photos", [source("read")], [listed("read")]).length,
    1
  );
});

test("an id that is not a string is matched as written", () => {
  assert.deepEqual(
    keyGuardProblems(
      "events",
      [source("caller", "id")],
      [listed("caller", "id")]
    ),
    []
  );
});

test("an entry whose contract no longer narrows fails, and so does one without a reason", () => {
  const [stale] = keyGuardProblems("events", [], [listed("read")]);
  assert.match(stale ?? "", /no longer says/u);
  assert.equal(malformedModes([{ ...listed("read"), why: "" }]).length, 1);
  assert.equal(malformedModes([listed("read")]).length, 0);
});
