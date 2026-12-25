import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Option } from "effect";
import { test } from "vitest";

import {
  formWeightProblems,
  modulesIn,
  NEW_PAGE,
  raisedWeights,
  readWeights,
  scriptsIn,
  WEIGHT_FILE,
  weightProblems,
} from "./ui-weight.ts";

const weights = Option.getOrThrow(
  readWeights(
    readFileSync(path.resolve(import.meta.dirname, "..", WEIGHT_FILE), "utf-8")
  )
);

test("a page at its limit passes, and one kB more does not", () => {
  assert.deepEqual(weightProblems("its page", 300, 300, true), []);
  const [problem, ...rest] = weightProblems("its page", 301, 300, true);
  assert.match(problem ?? "", /301 kB, over its limit of 300 kB/u);
  assert.deepEqual(rest, []);
});

test("a limit follows a page that got much lighter, and only if it is listed", () => {
  const [problem] = weightProblems("its page", 200, 300, true);
  assert.match(problem ?? "", /lower it to 220/u);
  assert.deepEqual(weightProblems("its page", 200, 300, false), []);
  assert.deepEqual(weightProblems("its page", 250, 300, true), []);
});

test("limits only go down, and a new page starts under the limit for one", () => {
  const before = { form: 26, pages: { inbox: 400 } };
  assert.deepEqual(
    raisedWeights({ form: 25, pages: { inbox: 390, notes: NEW_PAGE } }, before),
    []
  );
  const raised = raisedWeights(
    { form: 27, pages: { inbox: 401, notes: NEW_PAGE + 1 } },
    before
  );
  assert.equal(raised.length, 3);
  assert.match(raised.join("\n"), /inbox from 400 to 401/u);
  // Taking a page off the list is no way around it: the limit for a new page holds then.
  assert.deepEqual(raisedWeights({ form: 26, pages: {} }, before), []);
});

test("only files given to consolePage as modules are left out of a page's weight", () => {
  assert.deepEqual(
    [
      ...modulesIn(
        'const page = consolePage(new URL("../ui/dist/", import.meta.url), { modules: ["chart.js", "map.js"] });'
      ),
    ],
    ["chart.js", "map.js"]
  );
  assert.deepEqual(
    [
      ...modulesIn(
        'consolePage(new URL("../ui/dist/", import.meta.url)); const other = { modules: ["page.js"] };'
      ),
    ],
    []
  );
});

test("a script offered to another kind of console is weighed in place of page.js, not on top", () => {
  assert.deepEqual(scriptsIn("consolePage(dist)"), ["page.js"]);
  assert.deepEqual(
    scriptsIn(
      'consolePage(dist, restricted ? { namespace: CONSOLE, script: "pool.js" } : {});'
    ),
    ["page.js", "pool.js"]
  );
});

test("the shared settings form is within its limit", async () => {
  assert.deepEqual(await formWeightProblems(weights), []);
});
