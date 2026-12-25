// What a merge request's checks say, as its view answers it and as a merge holds it to what the person
// read: only a pipeline of the head there is now counts.
import assert from "node:assert/strict";

import { given } from "connect/service";
import type { Answer, Sent } from "connect/testing";
import { wentTo } from "connect/testing";
import type { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { mergeMrAny, NotWhatWasApproved, viewMr } from "../src/contracts.ts";
import {
  fromSession,
  gate,
  gitlab,
  headOf,
  mergeRequest,
  ok,
  pipeline,
  project,
  SESSION,
} from "./fixtures.ts";

const { head_pipeline: none, ...without } = mergeRequest;
const HEAD = headOf(1);
const RESULT = headOf(3);
const P = "/api/v4/projects/team%2Fengine";
const STATUSES = `${P}/repository/commits/${HEAD}/statuses`;
type Fields = Readonly<Record<string, Schema.Json>>;
const ran = (status: string, more: Fields = {}) => ({
  ...pipeline,
  sha: HEAD,
  status,
  ...more,
});
const status = (name: string, more: Fields = {}) => ({
  allow_failure: false,
  id: 1,
  name,
  pipeline_id: pipeline.id,
  status: "failed",
  ...more,
});
type Answers = Readonly<Record<string, Answer>>;
const world =
  (
    head_pipeline: Schema.Json | undefined,
    answers: Answers = {},
    more: Fields = {}
  ) =>
  ({ method, path }: Sent): Answer => {
    if (path.endsWith("/approvals")) {
      return ok({ approved_by: [] });
    }
    if (path === `${P}/pipelines`) {
      return answers[path] ?? ok([]);
    }
    if (path === P) {
      return answers[P] ?? ok(project);
    }
    return (
      answers[path] ??
      (path.includes("/commits/") && method === "GET"
        ? { body: {}, status: 404 }
        : ok({
            ...without,
            ...given({ head_pipeline }),
            force_remove_source_branch: false,
            sha: HEAD,
            ...more,
          }))
    );
  };
const viewed = async (
  head_pipeline: Schema.Json | undefined,
  answers?: Answers,
  more?: Fields
) => {
  const worker = gitlab(world(head_pipeline, answers, more));
  const result = await worker.run(
    call(viewMr, { iid: 12, project: "team/engine" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return { checks: result.success.checks, sent: worker.sent.map(wentTo) };
};

test.each([
  ["success", "passed"],
  ["created", "running"],
  ["waiting_for_resource", "running"],
  ["preparing", "running"],
  ["pending", "running"],
  ["running", "running"],
  ["scheduled", "running"],
  ["canceled", "unclear"],
  ["skipped", "unclear"],
  ["manual", "unclear"],
  ["from_the_future", "unclear"],
])("a pipeline that is %s says %s", async (is, says) => {
  const { checks, sent } = await viewed(ran(is));
  assert.equal(checks, says);
  assert.equal(sent.length, 4);
});

const ofResult = (ref: string) =>
  ran("success", { ref: `refs/merge-requests/12/${ref}`, sha: RESULT });
const madeFrom = (...parent_ids: readonly string[]) => ({
  [`${P}/repository/commits/${RESULT}`]: ok({ id: RESULT, parent_ids }),
});
test.each<[string, Schema.Json | undefined, Answers, string]>([
  ["none", none, {}, "none"],
  ["one GitLab withholds", undefined, {}, "unclear"],
  [
    "one of an earlier push",
    ran("success", { ref: "fix/thing", sha: headOf(2) }),
    {},
    "none",
  ],
  [
    "one of the merged result, made from the head",
    ofResult("merge"),
    madeFrom(headOf(9), HEAD),
    "passed",
  ],
  [
    "one of a merge train, made from the head",
    ofResult("train"),
    madeFrom(headOf(9), HEAD),
    "passed",
  ],
  [
    "one of the merged result, made from an earlier push",
    ofResult("merge"),
    madeFrom(headOf(9)),
    "unclear",
  ],
  [
    "one of a merged result GitLab does not show",
    ofResult("merge"),
    {},
    "unclear",
  ],
])(
  "of pipelines, %s: only the head's says something",
  async (_what, pipelineThere, answers, says) => {
    const { checks } = await viewed(pipelineThere, answers);
    assert.equal(checks, says);
  }
);

test.each<[string, Answer | undefined, string]>([
  ["one that failed", ok([status("test")]), "1 failed"],
  [
    "two, one of another service",
    ok([
      status("test"),
      status("sonar"),
      status("lint", { allow_failure: true }),
      status("build", { status: "success" }),
    ]),
    "2 failed",
  ],
  [
    "only one that may",
    ok([status("lint", { allow_failure: true })]),
    "failed",
  ],
  ["none", ok([]), "failed"],
  [
    "one of another pipeline",
    ok([status("test"), status("test", { pipeline_id: 7 })]),
    "failed",
  ],
  [
    "one of no pipeline, as before GitLab 17.9",
    ok([{ allow_failure: false, id: 1, name: "test", status: "failed" }]),
    "failed",
  ],
  ["no answer", undefined, "failed"],
])(
  "a failed pipeline says how many failed: %s",
  async (_what, answer, says) => {
    const { checks, sent } = await viewed(
      ran("failed"),
      answer === undefined ? {} : { [STATUSES]: answer }
    );
    assert.equal(checks, says);
    assert.equal(
      sent.filter((path) => path.includes(`/commits/${HEAD}/statuses`)).length,
      1
    );
  }
);

const READ = {
  iid: 12,
  into: "main",
  project: "team/engine",
  remove_source_branch: true,
  sha: HEAD,
  title_now: mergeRequest.title,
};
test.each([
  ["none", ran("running"), false],
  ["none", null, true],
  ["none", ran("success"), true],
  ["running", ran("success"), true],
  ["running", ran("failed"), false],
  ["2 failed", ran("failed"), true],
  ["3 failed", ran("failed"), false],
  ["2 failed", ran("running"), false],
  ["2 failed", ran("success"), true],
  ["passed", ran("success"), true],
  ["passed", ran("running"), false],
  ["passed", null, false],
  ["unclear", ran("canceled"), true],
  ["unclear", ran("failed"), false],
] as const)(
  "a merge approved with checks %s, case %#, is held to them, but for ones that passed since",
  async (checks, now, goes) => {
    const input = { ...READ, checks };
    gate.allow(mergeMrAny, input, SESSION);
    const worker = gitlab(
      world(now, { [STATUSES]: ok([status("test"), status("lint")]) })
    );
    const result = await worker.run(call(mergeMrAny, input, fromSession));
    assert.equal(result._tag, goes ? "Success" : "Failure");
    assert.equal(
      worker.sent.filter(({ method }) => method !== "GET").length,
      goes ? 1 : 0
    );
    if (result._tag === "Failure") {
      assert.ok(result.failure instanceof NotWhatWasApproved);
      assert.equal(result.failure.reason, "other_checks");
    }
  }
);

test.each(["ok", "0 failed", "2 checks failed", "Passed", ""])(
  "checks is one of the words the view answers, never %o",
  async (checks) => {
    const worker = gitlab(world(null));
    const input = { ...READ, checks };
    gate.decide("person_allows", SESSION, mergeMrAny.id, input);
    const result = await worker.run(call(mergeMrAny, input, fromSession));
    assert.equal(result._tag, "Failure");
    assert.equal(worker.sent.length, 0);
  }
);

/** The project with these, or without what is undefined here. */
const projectWith = (
  fields: Readonly<Record<string, Schema.Json | undefined>>
) => ok(given({ ...project, ...fields }));
test.each([
  [
    "a merge commit",
    { automatic_rebase_enabled: true, merge_method: "merge" },
    false,
  ],
  [
    "fast-forward",
    { automatic_rebase_enabled: true, merge_method: "ff" },
    true,
  ],
  [
    "semi-linear",
    { automatic_rebase_enabled: true, merge_method: "rebase_merge" },
    true,
  ],
  ["fast-forward, never rebased", { merge_method: "ff" }, false],
  [
    "fast-forward, as before GitLab 19.4 says",
    { automatic_rebase_enabled: undefined, merge_method: "ff" },
    true,
  ],
  [
    "what GitLab does not say",
    { automatic_rebase_enabled: undefined, merge_method: undefined },
    true,
  ],
])(
  "a project that merges by %s: the view says whether it may rebase, and a merge has to",
  async (_, fields, may) => {
    const answers = { [P]: projectWith(fields) };
    const view = await gitlab(world(null, answers)).run(
      call(viewMr, { iid: 12, project: "team/engine" })
    );
    assert.ok(view._tag === "Success");
    assert.equal(view.success.may_rebase, may);
    const goes = async (may_rebase: boolean) => {
      const input = { ...READ, checks: "none", may_rebase };
      gate.allow(mergeMrAny, input, SESSION);
      const worker = gitlab(world(null, answers));
      const result = await worker.run(call(mergeMrAny, input, fromSession));
      if (result._tag === "Failure") {
        assert.ok(result.failure instanceof NotWhatWasApproved);
        assert.equal(result.failure.reason, "may_rebase");
        assert.ok(worker.sent.every(({ method }) => method === "GET"));
      }
      return result._tag === "Success";
    };
    assert.equal(await goes(may), true);
    assert.equal(await goes(!may), false);
  }
);

const LISTED = `${P}/pipelines`;
test("after a push the head's own pipeline counts, though the merge request still names another or none", async () => {
  const old = ran("success", { ref: "fix/thing", sha: headOf(2) });
  const { checks, sent } = await viewed(old, {
    [LISTED]: ok([ran("running", { ref: "fix/thing" })]),
  });
  assert.equal(checks, "running");
  assert.ok(sent.includes(`GET ${LISTED}?per_page=100&sha=${HEAD}`));
});

const OTHERS = ran("success", { ref: "other" });
const OF_ANOTHER = ran("success", { ref: "refs/merge-requests/120/head" });
const ITS = ran("failed", { ref: "refs/merge-requests/12/head" });
const FORK = { source_project_id: 9 };
test.each<[string, Answer, Fields, string]>([
  ["none", ok([]), {}, "none"],
  [
    "one of its branch",
    ok([ran("success", { ref: "fix/thing" })]),
    {},
    "passed",
  ],
  ["one of its own after another's", ok([OTHERS, ITS]), {}, "failed"],
  [
    "one of its own that failed, and a newer one of its branch that passed",
    ok([ran("success", { ref: "fix/thing" }), ITS]),
    {},
    "failed",
  ],
  ["only one of another branch", ok([OTHERS]), {}, "unclear"],
  ["only one of another merge request", ok([OF_ANOTHER]), {}, "unclear"],
  ["what GitLab withholds", { body: {}, status: 403 }, {}, "unclear"],
  ["none, from a fork", ok([]), FORK, "unclear"],
  [
    "one of a branch here of the same name, from a fork",
    ok([ran("success", { ref: "fix/thing" })]),
    FORK,
    "unclear",
  ],
  ["one of its own, from a fork", ok([OF_ANOTHER, ITS]), FORK, "failed"],
])("the head's pipelines are %s", async (_, listed, more, says) => {
  const { checks } = await viewed(null, { [LISTED]: listed }, more);
  assert.equal(checks, says);
});

test("a project that can't be read leaves out whether it may rebase, and the view stays", async () => {
  const worker = gitlab(world(null, { [P]: { body: {}, status: 403 } }));
  const view = await worker.run(
    call(viewMr, { iid: 12, project: "team/engine" })
  );
  assert.ok(view._tag === "Success");
  assert.equal(Object.hasOwn(view.success, "may_rebase"), false);
});

const environment = (name: string, tier: string) => ({ id: 1, name, tier });
const UP = ok([
  environment("review/a", "development"),
  environment("staging", "staging"),
  environment("eu", "production"),
  environment("review/b", "development"),
  environment("a-lab", "other"),
]);
const NAMES = ["eu", "staging", "review/*", "a-lab"];
const ENVIRONMENTS = `${P}/environments`;
const OFF = projectWith({ builds_access_level: "disabled" });
type Starts = Pick<typeof mergeMrAny.input.Type, "ci_off" | "deploys_to">;

test.each<[string, Answers, Starts]>([
  [
    "some are up, production first",
    { [ENVIRONMENTS]: UP },
    { deploys_to: NAMES },
  ],
  ["none is up", { [ENVIRONMENTS]: ok([]) }, { deploys_to: [] }],
  ["GitLab withholds them", { [ENVIRONMENTS]: { body: {}, status: 403 } }, {}],
  ["CI/CD is off", { [ENVIRONMENTS]: UP, [P]: OFF }, { ci_off: true }],
])(
  "where %s, the view says what a merge starts, and the merge has to",
  async (_, answers, starts) => {
    const view = await gitlab(world(null, answers)).run(
      call(viewMr, { iid: 12, project: "team/engine" })
    );
    assert.ok(view._tag === "Success");
    const { ci_off, deploys_to } = view.success;
    assert.deepEqual(given({ ci_off, deploys_to }), starts);
    const goes = async (said: Starts) => {
      const input = { ...READ, checks: "none", ...said };
      gate.allow(mergeMrAny, input, SESSION);
      const worker = gitlab(world(null, answers));
      const result = await worker.run(call(mergeMrAny, input, fromSession));
      if (result._tag === "Failure") {
        assert.ok(result.failure instanceof NotWhatWasApproved);
        assert.equal(result.failure.reason, "other_deploys");
        assert.ok(worker.sent.every(({ method }) => method === "GET"));
      }
      return result._tag === "Success";
    };
    assert.equal(await goes(starts), true);
    const others: readonly Starts[] = [
      {},
      { ci_off: true },
      { deploys_to: [] },
      { deploys_to: NAMES },
      { deploys_to: NAMES.toReversed() },
      { deploys_to: ["a-lab", ...NAMES] },
      { deploys_to: ["eu"] },
    ];
    const went = await Promise.all(others.map(goes));
    assert.deepEqual(
      went,
      others.map((other) => JSON.stringify(other) === JSON.stringify(starts))
    );
  }
);
