import assert from "node:assert/strict";

import { test } from "vitest";

import { table } from "./readme.ts";

test("a recorded real-use proof is not labelled as registry publication", () => {
  const rendered = table(
    [
      {
        about: "Reads issues.",
        link: "workers/gitlab",
        name: "gitlab",
        proofRecorded: true,
        tags: [],
        uses: [],
      },
    ],
    true
  );

  assert.equal(
    rendered,
    "| Worker | What it does | Proof recorded |\n| --- | --- | --- |\n| [gitlab](workers/gitlab) | Reads issues. | yes |"
  );
});
