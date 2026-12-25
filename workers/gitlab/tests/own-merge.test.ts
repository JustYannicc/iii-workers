// What a merge needs to run without asking, each condition alone: the commit that was read, a branch
// that stays, nobody else's issue or merge request, nobody named, and no pipeline that could start.
import assert from "node:assert/strict";

import { given } from "connect/service";
import type { Answer } from "connect/testing";
import { call } from "iii-effect";
import { describe, test } from "vitest";

import * as contracts from "../src/contracts.ts";
import {
  fromSession,
  gate,
  gitlab,
  headOf,
  issue,
  ok,
  pipeline,
  SESSION,
  user,
} from "./fixtures.ts";
import {
  HEAD,
  NAMED,
  P,
  answering,
  asksInstead,
  at,
  endless,
  files,
  mergeMr,
  mine,
  refusal,
  runs,
  says,
  somebody,
  there,
  topOf,
} from "./own-world.ts";
import type { Answers, Fields, Partly } from "./own-world.ts";

const MR = `${P}/merge_requests/12`;
const TARGET = topOf("refs/heads/main");
const INPUT = {
  ...at,
  checks: "none",
  deploys_to: [],
  iid: 12,
  into: "main",
  remove_source_branch: false,
  sha: HEAD,
  title_now: there.title,
};
const withMr = (fields: Partly): Answers => ({
  [MR]: says({ ...there, ...fields }),
});
const withProject = (fields: Partly): Answers => ({
  [NAMED]: says({ ...mine, ...fields }),
});

const among = (list: string, item: Answer): [string, Answers] => [
  `something else among its ${list}`,
  { [`${P}/${list}`]: item },
];

test("a merge sends the commit that was read, and that the branch stays", async () => {
  const worker = gitlab(answering({}, { ...there, state: "merged" }));
  const result = await worker.run(call(contracts.mergeMr, INPUT));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.merged, true);
  assert.deepEqual(
    worker.sent.flatMap(({ body, method }) => (method === "PUT" ? [body] : [])),
    [{ sha: HEAD, should_remove_source_branch: false }]
  );
  assert.equal(worker.sent.length, 28);
});

test.each([null, undefined])(
  "a merge tells GitLab to keep the branch where nobody chose: %s",
  async (force_remove_source_branch) => {
    const world = answering(withMr({ force_remove_source_branch }), {
      ...there,
      state: "merged",
    });
    const worker = gitlab(world);
    const result = await worker.run(call(contracts.mergeMr, INPUT));
    assert.equal(result._tag, "Success", JSON.stringify(result));
    assert.deepEqual(worker.sent.at(-1)?.body, {
      sha: HEAD,
      should_remove_source_branch: false,
    });
  }
);

describe("a merge asks", () => {
  test.each<[string, Fields]>([
    ["later, by itself", { when_pipeline_succeeds: true }],
    ["that deletes its branch", { remove_source_branch: true }],
    ["whose checks failed", { checks: "2 failed" }],
    ["whose checks run", { checks: "running" }],
    ["whose checks are unclear", { checks: "unclear" }],
    ["whose message names somebody", { merge_commit_message: "cc @grace" }],
    [
      "whose message closes another issue",
      { merge_commit_message: "Closes #4" },
    ],
    [
      "whose message is longer than is searched",
      { merge_commit_message: "a word ".repeat(2000) },
    ],
  ])("%s", async (_, other) => {
    await asksInstead(mergeMr, {}, other);
  });

  test.each<[string, Partly]>([
    ["of another project's branch", { source_project_id: 9 }],
    ["of a branch GitLab does not name", { source_project_id: undefined }],
    ["somebody else opened", { author: somebody }],
    ["nobody is said to have opened", { author: null }],
    ["set to delete its branch", { force_remove_source_branch: true }],
    ["whose title names somebody", { title: "Fix, thanks @grace" }],
    ["whose description names somebody", { description: "cc @grace" }],
    ["set to merge by itself", { merge_when_pipeline_succeeds: true }],
  ])("%s", async (_, fields) => {
    const { [MR]: now = refusal(404) } = withMr(fields);
    await asksInstead(
      mergeMr,
      {
        [MR]: now,
        [`${P}/merge_requests`]: ok([says({ ...there, ...fields }).body]),
      },
      { title_now: fields.title ?? there.title }
    );
  });

  test.each<[string, Answers]>([
    among(
      "merge_requests/12/closes_issues",
      ok([{ ...issue, author: somebody }])
    ),
    among(
      "merge_requests/12/closes_issues",
      ok([{ ...issue, author: user, project_id: 9 }])
    ),
    among(
      "merge_requests/12/closes_issues",
      ok([{ id: "PLAT-4", title: "Elsewhere" }])
    ),
    among(
      "merge_requests/12/commits",
      ok([{ id: HEAD, message: "Thanks @grace" }])
    ),
    among("pipelines", ok([{ ...pipeline, sha: HEAD }])),
    among("deploy_tokens", ok([{ id: 7, name: "Server" }])),
    among("deploy_keys", ok([{ id: 5, title: "Server" }])),
    among("cluster_agents", ok([{ id: 6, name: "home" }])),
    among(
      "merge_requests",
      ok([there, { ...there, iid: 13, sha: HEAD, source_branch: "other" }])
    ),
    among(
      "merge_requests",
      ok([there, { ...there, iid: 13, sha: null, source_branch: "other" }])
    ),
    among("environments", ok([{ id: 4, name: "review/fix" }])),
    among(
      "merge_requests",
      ok([there, { ...there, iid: 13, merge_when_pipeline_succeeds: true }])
    ),
  ])("with %s", async (_, answers) => {
    await asksInstead(mergeMr, answers);
  });

  test.each([
    "merge_requests/12/closes_issues",
    "merge_requests/12/commits",
    "merge_requests/12/diffs",
    "pipelines",
    "deploy_tokens",
    "deploy_keys",
    "cluster_agents",
    "environments",
    "merge_requests",
  ])("where GitLab does not give all of its %s", async (list) => {
    await Promise.all(
      [refusal(403), endless({ ...there, message: "x", project_id: 42 })].map(
        async (answer) => {
          await asksInstead(mergeMr, { [`${P}/${list}`]: answer });
        }
      )
    );
  });

  test.each<[string, Answers]>([
    ["on the branch", { [topOf(HEAD)]: files("README.md", ".gitlab-ci.yml") }],
    ["on its target", { [TARGET]: files(".gitlab-ci.yml", "README.md") }],
    ["maybe on the branch", { [topOf(HEAD)]: files() }],
    ["maybe on its target", { [TARGET]: refusal(404) }],
    ["among too many files", { [TARGET]: endless({ name: "a" }) }],
    ["elsewhere", withProject({ ci_config_path: "ci/main.yml" })],
    ["where GitLab names none", withProject({ ci_config_path: undefined })],
    ["of Auto DevOps", withProject({ auto_devops_enabled: true })],
    ["maybe of Auto DevOps", withProject({ auto_devops_enabled: undefined })],
  ])("with a pipeline configuration %s", async (_, answers) => {
    await asksInstead(mergeMr, answers);
  });

  test.each(["ff", "rebase_merge", undefined])(
    "where GitLab may rebase it before, merging by %s",
    async (merge_method) => {
      await Promise.all(
        [true, undefined].map(async (automatic_rebase_enabled) => {
          await asksInstead(
            mergeMr,
            withProject({ automatic_rebase_enabled, merge_method })
          );
        })
      );
    }
  );
});

const file = (new_path: string, old_path = new_path) => ({
  new_path,
  old_path,
});
const changing = (
  changes_count: string | null,
  ...changed: readonly ReturnType<typeof file>[]
): Answers => ({
  ...withMr({ changes_count }),
  [`${MR}/diffs`]: ok(changed),
});
describe("what the merge request changes", () => {
  test.each<[string, Answers]>([
    ["a configuration", changing("1", file(".gitlab-ci.yml"))],
    ["one in a folder", changing("1", file("ci/.gitlab-ci.yml"))],
    ["one that is renamed", changing("1", file("a.yml", "x/.gitlab-ci.yml"))],
    [
      "a file moved to the top",
      changing("2", file("src/a.ts"), file("b", "x/b")),
    ],
    ["fewer files than there are", changing("2", file("src/a.ts"))],
    ["more files than GitLab lists", changing("1000+", file("src/a.ts"))],
    ["a number GitLab does not say", changing(null, file("src/a.ts"))],
  ])(
    "asks for %s, which may put a configuration on the target",
    async (_, answers) => {
      await asksInstead(mergeMr, answers);
    }
  );

  test("runs for a file renamed in place, moved down or changed, any other YAML too", async () => {
    await runs(
      mergeMr,
      changing(
        "4",
        file("b.md", "a.md"),
        file("docs/c.md", "c.md"),
        file("README.md"),
        file("docs/openapi.yml")
      )
    );
  });
});

const CLOSES = `Closes #${issue.iid}`;
const closing = (description: string, message = "Fix"): Answers => ({
  ...withMr({ description }),
  [`${MR}/closes_issues`]: ok([{ ...issue, author: user }]),
  [`${MR}/commits`]: ok([{ id: HEAD, message }]),
});
describe("the issues a merge closes", () => {
  test("may be theirs, when GitLab lists every one the words name", async () => {
    await runs(mergeMr, closing(CLOSES));
    await runs(mergeMr, closing("Fine.", CLOSES));
    await runs(mergeMr, {}, { merge_commit_message: CLOSES });
  });
  test.each<[string, Answers]>([
    ["the description, not yet listed", closing("Closes #41")],
    ["a commit, not yet listed", closing("Fine.", "Fixes #41")],
    [
      "the description, in another project",
      closing(`Closes team/other#${issue.iid}`),
    ],
    ["a text longer than is searched", closing("a word ".repeat(2000))],
  ])("ask when one is named by %s", async (_, answers) => {
    await asksInstead(mergeMr, answers);
  });
});

test.each(["merge_commit_template", "squash_commit_template"])(
  "a merge asks where the project has a %s, or GitLab does not say",
  async (template) => {
    await runs(mergeMr, withProject({ [template]: "" }));
    await asksInstead(mergeMr, withProject({ [template]: "%{title}" }));
    await asksInstead(mergeMr, withProject({ [template]: undefined }));
  }
);

test("another open merge request of other commits, or into another branch, is no reason to ask", async () => {
  await runs(mergeMr, {
    [`${P}/merge_requests`]: ok([
      there,
      { ...there, iid: 13, sha: headOf(4) },
      { ...there, iid: 14, target_branch: "next" },
    ]),
  });
});

test("the merge request is read last, straight before the merge", async () => {
  const worker = gitlab(answering({}, { ...there, state: "merged" }));
  await worker.run(call(contracts.mergeMr, INPUT));
  assert.deepEqual(
    worker.sent.slice(-2).map(({ method, path }) => `${method} ${path}`),
    [`GET ${MR}`, `PUT ${MR}/merge`]
  );
});

test("a target changed while the worker looks merges nothing", async () => {
  const world = answering({}, there);
  // Every look but the last, which is straight before the merge.
  const targets = ["production", "main", "main", "main", "main"];
  const worker = gitlab((sent) =>
    sent.path === MR
      ? says({ ...there, target_branch: targets.pop() ?? "production" })
      : world(sent)
  );
  const result = await worker.run(call(contracts.mergeMr, INPUT));
  assert.ok(
    result._tag === "Failure" &&
      result.failure instanceof contracts.NotWhatWasApproved
  );
  assert.equal(targets.length, 0);
  assert.ok(worker.sent.every(({ method }) => method === "GET"));
});

test("a merge runs where the project names GitLab's own configuration file, and there is none", async () => {
  await runs(mergeMr, withProject({ ci_config_path: ".gitlab-ci.yml" }));
  await runs(mergeMr, withProject({ ci_config_path: "" }));
  await runs(mergeMr, withProject({ merge_method: "ff" }));
});

test("where CI/CD is off nothing can start, whatever files there are", async () => {
  const { deploys_to: _, ...input } = INPUT;
  const worker = gitlab(
    answering(
      {
        ...withProject({
          auto_devops_enabled: true,
          builds_access_level: "disabled",
        }),
        [P]: says({ ...mine, builds_access_level: "disabled" }),
        [TARGET]: files(".gitlab-ci.yml"),
        [`${P}/environments`]: refusal(403),
      },
      { ...there, state: "merged" }
    )
  );
  const result = await worker.run(
    call(contracts.mergeMr, { ...input, ci_off: true })
  );
  assert.equal(result._tag, "Success", JSON.stringify(result));
});

const from = (fields: Partly, ...release: readonly string[]): Answers => ({
  [topOf("refs/heads/release")]: files("README.md", ...release),
  [`${P}/merge_requests`]: ok([
    there,
    given({
      ...there,
      iid: 13,
      sha: headOf(4),
      source_branch: "main",
      target_branch: "release",
      ...fields,
    }),
  ]),
});

describe("another open merge request that starts from the target", () => {
  test("asks when its own target has a configuration, since a push has GitLab look at it", async () => {
    await runs(mergeMr, from({}));
    await asksInstead(mergeMr, from({}, ".gitlab-ci.yml"));
  });
  test("asks when GitLab does not say which branches it is of", async () => {
    await asksInstead(
      mergeMr,
      from({ source_branch: undefined }, ".gitlab-ci.yml")
    );
    await asksInstead(mergeMr, from({ target_branch: null }));
  });
  test("is no reason to ask when it starts from another branch", async () => {
    await runs(mergeMr, from({ source_branch: "other" }, ".gitlab-ci.yml"));
  });
});

test("a merge asks where the project has a fork, or GitLab does not say", async () => {
  await asksInstead(mergeMr, withProject({ forks_count: 1 }));
  await asksInstead(mergeMr, withProject({ forks_count: undefined }));
});

test("without the commit that was read a merge asks, and looks at nothing more", async () => {
  const { sha: _, ...input } = INPUT;
  const worker = gitlab(answering({}, there));
  const result = await worker.run(call(contracts.mergeMr, input));
  assert.ok(result._tag === "Failure");
  assert.match(
    String(result.failure),
    /without sha .*use gitlab::mr::merge-any/u
  );
  assert.ok(worker.sent.every(({ path }) => !path.startsWith(MR)));
});

test("another head than the one that was read is refused, and nobody is to be asked about it yet", async () => {
  const { refused, writes } = await mergeMr.run(withMr({ sha: headOf(2) }));
  assert.deepEqual(writes, []);
  assert.equal(refused?.status, 409);
  assert.match(refused.reason, /head is now 2{40}, not 1{40}.*Read what came/u);
  assert.doesNotMatch(refused.reason, /merge-any/u);
});

test("checks that say something else than the call merge nothing", async () => {
  const worker = gitlab(answering({}, there));
  const result = await worker.run(
    call(contracts.mergeMr, { ...INPUT, checks: "passed" })
  );
  assert.ok(
    result._tag === "Failure" &&
      result.failure instanceof contracts.NotWhatWasApproved
  );
  assert.equal(result.failure.reason, "other_checks");
  assert.ok(worker.sent.every(({ method }) => method === "GET"));
});

test.each([
  ["an edit waits for a merge", true],
  ["a merge waits for an edit", false],
] as const)("%s of the same merge request", async (_, isMergeFirst) => {
  const edit = {
    ...at,
    iid: 12,
    target_branch: "next",
    title_now: there.title,
  };
  const worker = gitlab(answering({}, { ...there, state: "merged" }));
  const calls = [
    async () => await worker.run(call(contracts.mergeMr, INPUT)),
    async () => await worker.run(call(contracts.editMr, edit)),
  ];
  const results = await Promise.all(
    (isMergeFirst ? calls : calls.toReversed()).map(async (one) => await one())
  );
  assert.deepEqual(
    results.map(({ _tag }) => _tag),
    ["Success", "Success"]
  );
  const writes = worker.sent.flatMap(({ method }, place) =>
    method === "PUT" ? [place] : []
  );
  assert.equal(writes.length, 2);
  // Each call looks at the project once, by its path: up to the first write only one of them did.
  const looks = worker.sent.slice(0, writes[0]).map(({ path }) => path);
  assert.equal(looks.filter((path) => path === NAMED).length, 1);
});

describe("two merges at once", () => {
  const OTHER = `${P}/merge_requests/13`;
  const sha = headOf(4);
  const other = { ...there, iid: 13, sha };
  const answers: Answers = {
    [NAMED]: ok({ ...mine, builds_access_level: "disabled" }),
    [P]: ok({ ...mine, builds_access_level: "disabled" }),
    [OTHER]: ok(other),
    // The one that asks names the project as the call does.
    [`${NAMED}/merge_requests/13`]: ok(other),
    [`${NAMED}/pipelines`]: ok([]),
    [`${OTHER}/closes_issues`]: ok([]),
    [`${OTHER}/commits`]: ok([{ id: sha, message: "Fix another" }]),
    [`${P}/merge_requests`]: ok([there, other]),
  };
  const { deploys_to: _, ...plain } = INPUT;
  const first = { ...plain, ci_off: true };
  const second = { ...first, iid: 13, sha };

  test.each(["merge", "merge-any"])(
    "one that asks nobody holds off a %s of another merge request",
    async (kind) => {
      gate.allow(contracts.mergeMrAny, second, SESSION);
      const worker = gitlab(answering(answers, { ...there, state: "merged" }));
      const results = await Promise.all([
        worker.run(call(contracts.mergeMr, first)),
        kind === "merge"
          ? worker.run(call(contracts.mergeMr, second))
          : worker.run(call(contracts.mergeMrAny, second, fromSession)),
      ]);
      assert.deepEqual(
        results.map(({ _tag }) => _tag),
        ["Success", "Success"]
      );
      const merged = worker.sent.findIndex(({ method }) => method === "PUT");
      const looked = worker.sent.findIndex(({ path }) =>
        path.includes("/merge_requests/13")
      );
      assert.ok(merged > 0 && looked > merged);
    }
  );
});
