// How a project merges, changed: what is held to, what is sent, and what is said.
import assert from "node:assert/strict";

import type { Answer } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  changeMerging,
  describeChangeMerging,
  NotWhatWasApproved,
} from "../src/contracts.ts";
import { fromSession, gate, gitlab, ok, project, SESSION } from "./fixtures.ts";
import { says } from "./own-world.ts";

const HAS = {
  allow_merge_on_skipped_pipeline: null,
  merge_commit_template: null,
  merge_method: "merge",
  only_allow_merge_if_all_discussions_are_resolved: false,
  only_allow_merge_if_pipeline_succeeds: true,
  remove_source_branch_after_merge: true,
  squash_commit_template: "%{title}",
  squash_option: "default_off",
};
type Input = Omit<typeof changeMerging.input.Type, "project">;
const change = async (
  asked: Input,
  has: Readonly<Record<string, boolean | string | null | undefined>> = HAS,
  answer?: Answer
) => {
  const input = { ...asked, project: "team/engine" };
  gate.clear();
  gate.allow(changeMerging, input, SESSION);
  const { run, sent } = gitlab(({ method }) =>
    method === "GET"
      ? says({ ...project, ...has })
      : (answer ?? ok({ ...HAS, ...asked }))
  );
  const result = await run(call(changeMerging, input, fromSession));
  return { result, writes: sent.filter(({ method }) => method !== "GET") };
};

const CHANGES: readonly (readonly [string, Input, object])[] = [
  [
    "the method",
    { merge_method: "ff", merge_method_now: "merge" },
    { merge_method: "ff" },
  ],
  [
    "a need, which goes",
    { only_allow_merge_if_pipeline_succeeds: false },
    { only_allow_merge_if_pipeline_succeeds: false },
  ],
  [
    "what nobody set yet",
    { allow_merge_on_skipped_pipeline: true },
    { allow_merge_on_skipped_pipeline: true },
  ],
  [
    "a template where there is none",
    { merge_commit_template: "%{title}", merge_commit_template_now: "" },
    { merge_commit_template: "%{title}" },
  ],
  [
    "a template, taken away",
    { squash_commit_template: "", squash_commit_template_now: "%{title}" },
    { squash_commit_template: "" },
  ],
];
test.each(CHANGES)(
  "%s changes, and nothing beside it",
  async (_, asked, body) => {
    const { result, writes } = await change(asked);
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.changed, true);
    assert.equal(result.success.why_not, undefined);
    assert.deepEqual(result.success.before, HAS);
    assert.deepEqual(
      writes.map((one) => [one.path, one.body]),
      [["/api/v4/projects/42", body]]
    );
  }
);

const OTHERWISE: readonly (readonly [string, Input, object])[] = [
  [
    "the method is another",
    { merge_method: "ff", merge_method_now: "rebase_merge" },
    {},
  ],
  [
    "the need is gone already",
    { only_allow_merge_if_pipeline_succeeds: false },
    { only_allow_merge_if_pipeline_succeeds: false },
  ],
  [
    "another template is there",
    { merge_commit_template: "a", merge_commit_template_now: "" },
    { merge_commit_template: "b" },
  ],
  [
    "GitLab does not say",
    { remove_source_branch_after_merge: false },
    { remove_source_branch_after_merge: undefined },
  ],
  [
    "the project was moved",
    { remove_source_branch_after_merge: false },
    { path_with_namespace: "team/motor" },
  ],
];
test.each(OTHERWISE)("nothing changes when %s", async (_, asked, has) => {
  const { result, writes } = await change(asked, { ...HAS, ...has });
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof NotWhatWasApproved);
  assert.deepEqual(writes, []);
});

test("what GitLab leaves as it was is not said to be changed", async () => {
  const { result } = await change(
    {
      merge_method: "ff",
      merge_method_now: "merge",
      only_allow_merge_if_pipeline_succeeds: false,
    },
    HAS,
    ok({ ...HAS, merge_method: "ff" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.changed, false);
  assert.match(
    result.success.why_not ?? "",
    /has only_allow_merge_if_pipeline_succeeds otherwise/u
  );
});

const line = (asked: Input) =>
  describeChangeMerging.line({ ...asked, project: "team/engine" });
const SAID: readonly (readonly [Input, RegExp])[] = [
  [
    { only_allow_merge_if_pipeline_succeeds: false },
    /without a passed pipeline too\. This LOOSENS/u,
  ],
  [
    { allow_merge_on_skipped_pipeline: true },
    /counts as passed\. This LOOSENS/u,
  ],
  [
    { only_allow_merge_if_all_discussions_are_resolved: false },
    /open threads too\. This LOOSENS/u,
  ],
  [
    { only_allow_merge_if_pipeline_succeeds: true },
    /Where no pipeline runs, nothing can be merged/u,
  ],
  [
    { merge_method: "ff", merge_method_now: "merge" },
    /fast-forward instead of merge commit\. .*rebase/u,
  ],
  [
    { merge_commit_template: "Closes #4 @ada", merge_commit_template_now: "" },
    /say "Closes #4 @ada" instead of .*GitLab's own words\. Each merge may close #4\. Tells @ada/u,
  ],
];
test.each(SAID)("%j is said with what it brings", (asked, said) => {
  assert.match(line(asked), said);
});
test("what only asks for more is not said to loosen anything", () => {
  assert.doesNotMatch(
    line({
      allow_merge_on_skipped_pipeline: false,
      only_allow_merge_if_all_discussions_are_resolved: true,
    }),
    /LOOSENS/u
  );
});
const WRONG: readonly (readonly [Input, RegExp])[] = [
  [{}, /it changes nothing/u],
  [{ merge_method: "ff" }, /merge_method and merge_method_now go together/u],
  [{ squash_option_now: "never" }, /go together/u],
  [
    { merge_method: "ff", merge_method_now: "ff" },
    /merge_method is that already/u,
  ],
];
test.each(WRONG)("%j is refused with what is wrong", (asked, why) => {
  assert.match(line(asked), /^This will be refused: /u);
  assert.match(line(asked), why);
});
