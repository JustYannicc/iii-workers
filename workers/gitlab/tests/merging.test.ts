// How a project merges, changed: what is held to, what is sent, and what is said.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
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
const AWAY: Answer = { body: {}, status: 503 };
type Input = Omit<typeof changeMerging.input.Type, "project">;
const change = async (
  asked: Input,
  has: Readonly<Record<string, boolean | string | null | undefined>> = HAS,
  answer?: Answer,
  later = AWAY
) => {
  const input = { ...asked, project: "team/engine" };
  gate.clear();
  gate.allow(changeMerging, input, SESSION);
  let isSent = false;
  const { run, sent } = gitlab(({ method }) => {
    if (method !== "GET") {
      isSent = true;
      return answer ?? ok({ ...HAS, ...asked });
    }
    return isSent ? later : says({ ...project, ...has });
  });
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
    "one of two is that already",
    {
      only_allow_merge_if_pipeline_succeeds: false,
      remove_source_branch_after_merge: false,
    },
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
  describeChangeMerging.line({
    account: "work",
    ...asked,
    project: "team/engine",
  });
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
    /fast-forward instead of merge commit\. .*needs a rebase first, by hand or by GitLab/u,
  ],
  [
    { merge_commit_template: "Closes #4 @ada", merge_commit_template_now: "" },
    /say "Closes #4 @ada" instead of .*GitLab's own words\. Each merge may close #4\. Each merge names @ada/u,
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

test("asked for once more, what it has already is not sent again", async () => {
  const { result, writes } = await change(
    { only_allow_merge_if_pipeline_succeeds: false },
    { ...HAS, only_allow_merge_if_pipeline_succeeds: false }
  );
  assert.ok(result._tag === "Failure");
  assert.equal(refusedWith(result.failure)?.status, 409);
  assert.match(JSON.stringify(result.failure), /has all of that already/u);
  assert.deepEqual(writes, []);
});
test.each([302, 500, 503])(
  "when GitLab answers the change with %i, the project is looked at",
  async (status) => {
    const asked = { merge_method: "ff", merge_method_now: "merge" } as const;
    const failed: Answer = { body: {}, status };
    const made = await change(
      asked,
      HAS,
      failed,
      ok({ ...HAS, merge_method: "ff" })
    );
    assert.ok(made.result._tag === "Success", JSON.stringify(made.result));
    assert.equal(made.result.success.changed, true);
    assert.match(
      made.result.success.look_at ?? "",
      /did not say that it finished/u
    );
    const not = await change(asked, HAS, failed, ok(HAS));
    assert.ok(not.result._tag === "Success");
    assert.equal(not.result.success.changed, false);
    const unknown = await change(asked, HAS, failed);
    assert.ok(unknown.result._tag === "Failure");
    assert.match(
      JSON.stringify(unknown.result.failure),
      /may have been changed/u
    );
  }
);

/** Everything the four settings a merge depends on can be. */
const STATES = [false, true].flatMap((needsPipeline) =>
  [false, true].flatMap((countsSkipped) =>
    [false, true].flatMap((needsThreads) =>
      (["merge", "rebase_merge", "ff"] as const).map((method) => ({
        countsSkipped,
        method,
        needsPipeline,
        needsThreads,
      }))
    )
  )
);
type State = (typeof STATES)[number];
/** Every merge request there can be, by what those settings ask of it. */
const MERGE_REQUESTS = ["passed", "skipped", "failed", "none"].flatMap(
  (pipeline) =>
    [false, true].flatMap((isOpen) =>
      [false, true].map((isBehind) => ({ isBehind, isOpen, pipeline }))
    )
);
/** Whether GitLab merges one: check_ci_status_service.rb, check_rebase_status_service.rb and threads. */
const merges = (
  { countsSkipped, method, needsPipeline, needsThreads }: State,
  { isBehind, isOpen, pipeline }: (typeof MERGE_REQUESTS)[number]
) =>
  (!needsPipeline ||
    pipeline === "passed" ||
    (countsSkipped && pipeline === "skipped")) &&
  !(needsThreads && isOpen) &&
  !(method !== "merge" && isBehind);
/** The call that leads from one to the other, with only what changes. */
const between = (was: State, is: State): Input => ({
  ...(was.needsPipeline !== is.needsPipeline && {
    only_allow_merge_if_pipeline_succeeds: is.needsPipeline,
  }),
  ...(was.countsSkipped !== is.countsSkipped && {
    allow_merge_on_skipped_pipeline: is.countsSkipped,
  }),
  ...(was.needsThreads !== is.needsThreads && {
    only_allow_merge_if_all_discussions_are_resolved: is.needsThreads,
  }),
  ...(was.method !== is.method && {
    merge_method: is.method,
    merge_method_now: was.method,
  }),
});
test("every change that lets a merge through that did not go before says LOOSENS", () => {
  let count = 0;
  for (const was of STATES) {
    for (const is of STATES) {
      if (was !== is) {
        count += 1;
        const said = line(between(was, is));
        assert.doesNotMatch(said, /^This will be refused/u);
        const letsMore = MERGE_REQUESTS.some(
          (one) => merges(is, one) && !merges(was, one)
        );
        // A skipped one that counts, where no pipeline is needed: the call cannot know that.
        const mayLetMore =
          is.countsSkipped &&
          !was.countsSkipped &&
          !was.needsPipeline &&
          !is.needsPipeline;
        assert.equal(/LOOSENS/u.test(said), letsMore || mayLetMore, said);
        assert.equal(
          /set merge|set to merge/iu.test(said),
          /LOOSENS/u.test(said)
        );
      }
    }
  }
  assert.equal(count, 552);
});

test.each(["[skip ci]", "[ci skip]", "[Skip-CI]", "[CI_SKIP]"])(
  "%s far back in a template is said",
  (mark) => {
    const template = `%{title}\n\n%{description}\n\n${"x".repeat(300)} ${mark}`;
    assert.match(
      line({ merge_commit_template: template, merge_commit_template_now: "" }),
      /Merges may then start no pipeline|MERGES MAY START NO CI/u
    );
    assert.match(
      line({
        squash_commit_template: "",
        squash_commit_template_now: template,
      }),
      /start pipelines again\. May deploy/u
    );
  }
);
test("a template without it says nothing of pipelines", () => {
  assert.doesNotMatch(
    line({
      merge_commit_template: "skip ci",
      merge_commit_template_now: "[skip it]",
    }),
    /pipeline/u
  );
});

const NO_CI = /start no (?:pipeline|CI)/iu;
const CI_AGAIN = /start (?:pipelines|CI) again/iu;
const toSquash = {
  merge_commit_template: "a",
  merge_commit_template_now: "[skip ci]",
  squash_commit_template: "[skip ci]",
  squash_commit_template_now: "a",
};
const toMerge = {
  merge_commit_template: "[skip ci]",
  merge_commit_template_now: "a",
  squash_commit_template: "a",
  squash_commit_template_now: "[skip ci]",
};
const from = (merge_method_now: "ff" | "merge" | "rebase_merge") => ({
  merge_method_now,
});
/** What a call says of merges after it: that they start no pipeline, and that they start them again. */
const MOVED: readonly (readonly [string, Input, boolean, boolean])[] = [
  ["to the squash template", toSquash, true, true],
  ["to the merge template", toMerge, true, true],
  [
    "to the squash template, with merge commits from now on",
    { ...toSquash, ...from("merge"), merge_method: "rebase_merge" },
    false,
    true,
  ],
  [
    "to the squash template, with fast-forward from now on",
    { ...toSquash, ...from("merge"), merge_method: "ff" },
    true,
    false,
  ],
  [
    "to the merge template, with merge commits from now on",
    { ...toMerge, ...from("ff"), merge_method: "merge" },
    true,
    false,
  ],
  [
    "to the merge template, with fast-forward from now on",
    { ...toMerge, ...from("merge"), merge_method: "ff" },
    false,
    false,
  ],
];
test.each(MOVED)(
  "[skip ci] moved %s is said by the commit that counts",
  (_, asked, isNone, isAgain) => {
    const said = line(asked);
    assert.doesNotMatch(said, /^This will be refused/u);
    assert.equal(NO_CI.test(said), isNone, said);
    assert.equal(CI_AGAIN.test(said), isAgain, said);
    assert.equal(/MAY DEPLOY|May deploy/u.test(said), isAgain, said);
  }
);
test.each(["squash_commit_template", "merge_commit_template"] as const)(
  "%s alone counts only with the method that ends in its commit",
  (template) => {
    const isSquash = template === "squash_commit_template";
    for (const merge_method of ["ff", "merge"] as const) {
      const said = line({
        ...from("rebase_merge"),
        [`${template}_now`]: "",
        [template]: "[skip ci]",
        merge_method,
      });
      assert.equal(
        NO_CI.test(said),
        isSquash === (merge_method === "ff"),
        said
      );
    }
  }
);
test("a variable inside the brackets hides nothing, since it can be empty", () => {
  for (const mark of ["[skip%{issues} ci]", "[%{issues}ci_skip]"]) {
    assert.match(
      line({ merge_commit_template: mark, merge_commit_template_now: "" }),
      NO_CI
    );
  }
});
test("a template that keeps the mark starts nothing again", () => {
  const said = line({
    merge_commit_template: "b [skip ci]",
    merge_commit_template_now: "a [skip ci]",
  });
  assert.match(said, NO_CI);
  assert.doesNotMatch(said, CI_AGAIN);
});
