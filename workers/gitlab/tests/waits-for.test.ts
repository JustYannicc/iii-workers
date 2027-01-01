import assert from "node:assert/strict";

import { Schema } from "effect";
import { waitsFor } from "item-pages/format";
import { test } from "vitest";

import { MrNode, mrRow } from "../src/items/rows.ts";
import { mrNode, nodes, person } from "./items-world.ts";
import { cases } from "./waits-for.ts";

const who = { account: "work", host: "gitlab.com", me: "ada", source: "work" };
const status = {
  blocked: "NOT_APPROVED",
  conflict: "CONFLICT",
  ready: "MERGEABLE",
  unknown: "CHECKING",
  waiting: "EXTERNAL_STATUS_CHECKS",
};
const reviews = {
  approved: "APPROVED",
  changes_requested: "REQUESTED_CHANGES",
  none: "UNREVIEWED",
  waiting: "UNREVIEWED",
};

const rowOf = (example: (typeof cases)[number]) => {
  const { checks, merge, review, state } = example.item;
  const jobs = [
    ...Array.from({ length: checks.passed }, () => ({ status: "SUCCESS" })),
    ...Array.from({ length: checks.failed }, () => ({ status: "FAILED" })),
    ...Array.from({ length: checks.running }, () => ({ status: "RUNNING" })),
  ];
  const reviewer = {
    ...person("wants_me" in review ? who.me : "eve"),
    mergeRequestInteraction: { reviewState: reviews[review.state] },
  };
  const mr = mrNode(1, {
    detailedMergeStatus:
      "behind" in example ? "NEED_REBASE" : status[merge.state],
    draft: state.category === "draft",
    headPipeline: { jobs: { count: jobs.length, nodes: jobs } },
    reviewers: review.state === "none" ? nodes() : nodes(reviewer),
  });
  return mrRow(who, Schema.decodeUnknownSync(MrNode)(mr));
};

for (const example of cases) {
  test(example.name, () => {
    assert.equal(
      waitsFor(
        { ...example.item, kind: "pull_request" },
        "behind" in example && example.behind
      ),
      example.word
    );
    // GitLab's row does not read merge trains.
    if (!("queue" in example.item.merge)) {
      assert.equal(rowOf(example).waits_for, example.word);
    }
  });
}

test("only an open merge request can wait, even with a conflict", () => {
  const [{ item }] = cases;
  assert.equal(waitsFor({ ...item, kind: "issue" }), null);
  for (const category of ["closed", "merged"] as const) {
    assert.equal(
      waitsFor({ ...item, kind: "pull_request", state: { category } }),
      null
    );
  }
});

test("without a merge verdict it takes passed checks and an approval", () => {
  const { checks, review, state } = cases[12].item;
  const row = { kind: "pull_request", state } as const;
  assert.equal(waitsFor({ ...row, checks, review }), "ready");
  assert.equal(waitsFor({ ...row, checks }), null);
  assert.equal(waitsFor({ ...row, review }), null);
});
