// What can start a pipeline runs without asking only where none can start and nobody pulls from the
// project: every way GitLab has to say otherwise, or to say too little, asks.
import { given } from "connect/service";
import { describe, test } from "vitest";

import { ok } from "./fixtures.ts";
import {
  NAMED,
  P,
  asksInstead,
  commitFiles,
  createBranch,
  createMr,
  editMr,
  endless,
  files,
  mine,
  refusal,
  runs,
  says,
  there,
  topOf,
} from "./own-world.ts";
import type { Answers, Fields, Partly } from "./own-world.ts";

const FIX = "refs/heads/fix/thing";
const MAIN = "refs/heads/main";
const NEXT = "refs/heads/next";
const CONFIGURED = files("README.md", ".gitlab-ci.yml");
const project = (fields: Partly) => ({ [NAMED]: says({ ...mine, ...fields }) });

describe.each<{
  fields: Fields;
  one: typeof createMr;
  /** The refs a configuration counts on, and one where it does not. */
  refs: readonly string[];
  unasked: string;
  what: string;
}>([
  {
    fields: {},
    one: commitFiles,
    refs: [FIX],
    unasked: NEXT,
    what: "a commit",
  },
  {
    fields: { start_branch: "next" },
    one: commitFiles,
    refs: [NEXT],
    unasked: FIX,
    what: "a commit to a new branch",
  },
  // A tag or a commit too, as it is written.
  {
    fields: {},
    one: createBranch,
    refs: ["main"],
    unasked: FIX,
    what: "a branch",
  },
  {
    fields: {},
    one: createMr,
    refs: [FIX, MAIN],
    unasked: NEXT,
    what: "a merge request into the default branch",
  },
  {
    fields: { target_branch: "next" },
    one: createMr,
    refs: [FIX, NEXT],
    unasked: MAIN,
    what: "a merge request",
  },
  {
    fields: { title: "Fix it" },
    one: editMr,
    refs: [FIX, MAIN],
    unasked: NEXT,
    what: "a new title",
  },
  {
    fields: { state: "reopen" },
    one: editMr,
    refs: [FIX, MAIN],
    unasked: NEXT,
    what: "a reopened one",
  },
  {
    fields: { target_branch: "next" },
    one: editMr,
    refs: [FIX, NEXT],
    unasked: MAIN,
    what: "a new target",
  },
])("$what", ({ fields, one, refs, unasked }) => {
  const asks = async (answers: Answers) => {
    await asksInstead(one, answers, fields);
  };

  test("runs where nothing can start, and looks only where it takes effect", async () => {
    await runs(one, {}, fields);
    await runs(one, { [topOf(unasked)]: CONFIGURED }, fields);
  });

  test("asks with a configuration on any branch it concerns, or none told", async () => {
    await Promise.all(
      refs.flatMap((ref) =>
        [CONFIGURED, refusal(404), ok([]), endless({ name: "a" })].map(
          async (answer) => {
            await asks({ [topOf(ref)]: answer });
          }
        )
      )
    );
  });

  test.each<[string, Answers]>([
    ["names a configuration elsewhere", project({ ci_config_path: "ci/main" })],
    ["does not say which it names", project({ ci_config_path: undefined })],
    ["has Auto DevOps", project({ auto_devops_enabled: true })],
    ["may have Auto DevOps", project({ auto_devops_enabled: undefined })],
    ["had a pipeline before", { [`${P}/pipelines`]: ok([{ id: 900 }]) }],
    ["tells no pipelines", { [`${P}/pipelines`]: refusal(403) }],
    ["has a fork", project({ forks_count: 1 })],
    ["does not say whether it has a fork", project({ forks_count: undefined })],
    ["has a deploy key", { [`${P}/deploy_keys`]: ok([{ id: 1 }]) }],
    ["tells no deploy keys", { [`${P}/deploy_keys`]: refusal(403) }],
    ["has a deploy token", { [`${P}/deploy_tokens`]: ok([{ id: 1 }]) }],
    ["tells no deploy tokens", { [`${P}/deploy_tokens`]: refusal(403) }],
    ["has an agent", { [`${P}/cluster_agents`]: ok([{ id: 1 }]) }],
    ["tells no agents", { [`${P}/cluster_agents`]: refusal(404) }],
  ])("asks when the project %s", async (_, answers) => {
    await asks(answers);
  });

  test("runs with CI/CD off whatever is there, but not for who pulls", async () => {
    const off = {
      ...project({
        auto_devops_enabled: true,
        builds_access_level: "disabled",
        ci_config_path: "ci/main",
      }),
      [`${P}/pipelines`]: ok([{ id: 900 }]),
    };
    await runs(one, off, fields);
    await asks({
      ...off,
      ...project({ builds_access_level: "disabled", forks_count: 1 }),
    });
    await Promise.all(
      ["deploy_keys", "deploy_tokens", "cluster_agents"].map(async (list) => {
        await asks({ ...off, [`${P}/${list}`]: ok([{ id: 1 }]) });
      })
    );
  });
});

/** These merge requests open, into `next` unless said. */
const from = (...open: readonly Partly[]) => ({
  [`${P}/merge_requests`]: ok(
    open.map((more) => given({ ...there, target_branch: "next", ...more }))
  ),
});

describe.each<{ fields: Fields; one: typeof createMr; what: string }>([
  { fields: {}, one: commitFiles, what: "a commit" },
  {
    fields: { start_branch: "main" },
    one: commitFiles,
    what: "a commit to a new branch",
  },
  { fields: {}, one: createBranch, what: "a new branch" },
])("$what, with a merge request open from that branch", ({ fields, one }) => {
  const FROM = { source_branch: "fix/thing" };
  const configured = { [topOf(NEXT)]: CONFIGURED };

  test("runs while its target has no configuration", async () => {
    await runs(one, from(FROM, { ...FROM, target_branch: "main" }), fields);
  });

  test("asks when a target of any has one, or it does not say its branches", async () => {
    const lists = [
      from(FROM),
      from({ ...FROM, target_branch: "main" }, FROM),
      from({ source_branch: undefined }),
      from({ source_branch: null }),
    ];
    await Promise.all(
      lists.map(async (open) => {
        await asksInstead(one, { ...open, ...configured }, fields);
      })
    );
    await asksInstead(one, from({ ...FROM, target_branch: undefined }), fields);
  });

  test("runs when only one from another branch goes there, or CI/CD is off", async () => {
    await runs(
      one,
      { ...from({ source_branch: "other" }), ...configured },
      fields
    );
    const off = project({ builds_access_level: "disabled" });
    await runs(one, { ...from(FROM), ...configured, ...off }, fields);
  });
});

test("an edit that can start no pipeline does not ask for that", async () => {
  await runs(editMr, {
    ...project({ auto_devops_enabled: true }),
    [`${P}/deploy_keys`]: ok([{ id: 1 }]),
  });
});

describe.each<[string, Fields]>([
  ["title", { title: "Fix it" }],
  ["target", { target_branch: "next" }],
  ["state", { state: "reopen" }],
])("another %s of a merge request", (_, fields) => {
  test("asks when it comes from a fork, or does not say, with CI/CD off too", async () => {
    await Promise.all(
      [43, null, undefined].map(async (source_project_id) => {
        const its = {
          [`${P}/merge_requests/12`]: says({ ...there, source_project_id }),
        };
        await asksInstead(editMr, its, fields);
        const off = project({ builds_access_level: "disabled" });
        await asksInstead(editMr, { ...its, ...off }, fields);
        await runs(editMr, its);
      })
    );
  });
});
