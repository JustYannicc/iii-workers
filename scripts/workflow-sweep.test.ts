import assert from "node:assert/strict";

import { test } from "vitest";

import { sweepProblems, workflowSweeps } from "./workflow-sweep.ts";

test("a worker that uses iii-effect-workflow serves its sweep, and must deny it", () => {
  const sweeps = workflowSweeps("mail", [
    { text: 'import { workflows } from "iii-effect-workflow";' },
  ]);
  assert.deepEqual(sweeps, ["mail::workflow::sweep"]);
  assert.deepEqual(workflowSweeps("mail", [{ text: 'import "effect";' }]), []);
  assert.match(
    sweepProblems(sweeps, "rules: []\n")[0] ?? "",
    /does not deny mail::workflow::sweep/u
  );
  assert.deepEqual(
    sweepProblems(sweeps, 'rules:\n  - "!mail::workflow::sweep"\n'),
    []
  );
});
