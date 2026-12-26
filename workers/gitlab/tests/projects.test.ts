// Projects made, put away, brought back and renamed: where each goes, what stops it, and what is said.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Predicate, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  createInGroup,
  createProject,
  describeArchiveProjectAny,
  describeCreateInGroup,
  describeEditProjectAny,
  editProject as editProjectOwn,
  editProjectAny,
  NotWhatWasApproved,
} from "../src/contracts.ts";
import { lineOf } from "./change.ts";
import {
  fromSession,
  gate,
  gitlab,
  ok,
  project,
  SESSION,
  user,
} from "./fixtures.ts";
import {
  answering,
  archiveProject,
  asksInstead,
  editProject,
  endless,
  isLook,
  mine,
  NAMED,
  open,
  P,
  refusal,
  runs,
  says,
} from "./own-world.ts";
import type { Answers } from "./own-world.ts";

const NEW = { name: "New engine", path: "new-engine" };
const made = {
  ...project,
  name: "New engine",
  namespace: { id: 70, kind: "user" },
  path_with_namespace: "ada/new-engine",
};
interface Namespace {
  readonly full_path: string;
  readonly id: number;
  readonly kind: string;
}
const NOTHING: Answer = {
  body: { message: "404 Project Not Found" },
  status: 404,
};
/**
 * GitLab with a namespace at every path, answering `answer` to a new project, and `there` at the address it
 * is to get.
 */
const makes =
  (answer: typeof made, namespace: Namespace, there: Answer = NOTHING) =>
  ({ method, path }: Sent): Answer => {
    if (method !== "GET") {
      return ok(answer);
    }
    if (path.startsWith("/api/v4/projects/")) {
      return there;
    }
    return ok(path === "/api/v4/user" ? user : namespace);
  };
const OWN = { full_path: "ada", id: 70, kind: "user" };
const TEAM = { full_path: "team/platform", id: 9, kind: "group" };

test("a project of the person's own is private and empty, and nobody is asked", async () => {
  const { run, sent } = gitlab(makes(made, OWN));
  const result = await run(call(createProject, NEW));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.path_with_namespace, "ada/new-engine");
  assert.deepEqual(sent.map(wentTo), [
    "GET /api/v4/user",
    "GET /api/v4/namespaces/ada",
    "GET /api/v4/projects/ada%2Fnew-engine",
    "POST /api/v4/projects",
  ]);
  // By its name each time, though the call left it out.
  assert.deepEqual(new Set(sent.map(({ account }) => account)).size, 1);
  assert.notEqual(sent[0]?.account, undefined);
  assert.deepEqual(sent.at(-1)?.body, {
    ...NEW,
    initialize_with_readme: false,
    namespace_id: 70,
    visibility: "private",
  });
});

test("nothing is made where GitLab names a group under the person's username", async () => {
  const { run, sent } = gitlab(makes(made, { ...OWN, kind: "group" }));
  const result = await run(call(createProject, NEW));
  assert.ok(result._tag === "Failure");
  assert.ok(sent.every(({ method }) => method === "GET"));
});

for (const [what, answer] of [
  ["not private", { ...made, visibility: "public" }],
  ["somewhere else", { ...made, namespace: { id: 71, kind: "user" } }],
  [
    "in a group of that number",
    { ...made, namespace: { id: 70, kind: "group" } },
  ],
] as const) {
  test(`a project made ${what} is not said to be as asked`, async () => {
    const { run } = gitlab(makes(answer, OWN));
    const result = await run(call(createProject, NEW));
    assert.ok(result._tag === "Failure");
    assert.ok(Predicate.isTagged(result.failure, "UnexpectedAnswer"));
    assert.match(JSON.stringify(result.failure), /look at it before/u);
  });
}

const AT: readonly (readonly [string, Answer, RegExp])[] = [
  [
    "was moved away",
    ok({ path_with_namespace: "team/engine" }),
    /old address of team\/engine.*for good/u,
  ],
  [
    "is there",
    ok({ path_with_namespace: "Ada/New-Engine" }),
    /is a project already/u,
  ],
  ["GitLab withholds", { body: {}, status: 403 }, /./u],
  ["GitLab cannot say", { body: {}, status: 500 }, /./u],
];
for (const [what, there, why] of AT) {
  test(`nothing is made at the address of a project that ${what}`, async () => {
    const { run, sent } = gitlab(makes(made, OWN, there));
    const result = await run(call(createProject, NEW));
    assert.ok(result._tag === "Failure");
    assert.ok(sent.every(({ method }) => method === "GET"));
    assert.match(JSON.stringify(result.failure), why);
  });
}

for (const field of ["group", "readme", "visibility", "namespace_id"]) {
  test(`a project of the person's own takes no ${field}, and says so`, async () => {
    const takes = open(createProject, NEW, "POST /api/v4/projects", {});
    assert.deepEqual(await takes.wrong({ [field]: "team" }), {
      failed: true,
      sent: 0,
    });
  });
}

const inGroup = { ...NEW, group: "team/platform", readme: true };
const makeInGroup = async (
  namespace: Namespace,
  there?: Answer,
  more: Partial<typeof createInGroup.input.Type> = {}
) => {
  const input = { ...inGroup, ...more };
  gate.clear();
  gate.allow(createInGroup, input, SESSION);
  const { run, sent } = gitlab(
    makes({ ...made, namespace: { id: 9, kind: "group" } }, namespace, there)
  );
  const result = await run(call(createInGroup, input, fromSession));
  return { result, sent };
};
test("in a group the old address of a moved project is taken only when the person read it", async () => {
  const moved = ok({ path_with_namespace: "team/moved" });
  const unread = await makeInGroup(TEAM, moved);
  assert.ok(unread.result._tag === "Failure");
  assert.ok(unread.result.failure instanceof NotWhatWasApproved);
  assert.ok(unread.sent.every(({ method }) => method === "GET"));
  const read = await makeInGroup(TEAM, moved, { leads_to_now: "team/moved" });
  assert.ok(read.result._tag === "Success", JSON.stringify(read.result));
  const gone = await makeInGroup(TEAM, undefined, {
    leads_to_now: "team/moved",
  });
  assert.ok(gone.result._tag === "Failure");
  const line = await lineOf(describeCreateInGroup, {
    ...inGroup,
    leads_to_now: "team/moved",
  });
  assert.match(
    line,
    /(?:old address of|old links to) team\/moved.*for good.*cloud logins/iu
  );
});
test("a project in a group goes where the group is, private", async () => {
  const { result, sent } = await makeInGroup(TEAM);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(sent.map(wentTo), [
    "GET /api/v4/namespaces/team%2Fplatform",
    "GET /api/v4/projects/team%2Fplatform%2Fnew-engine",
    "POST /api/v4/projects",
  ]);
  assert.deepEqual(sent.at(-1)?.body, {
    ...NEW,
    initialize_with_readme: true,
    namespace_id: 9,
    visibility: "private",
  });
});
for (const [what, namespace] of [
  ["a person's namespace", { ...TEAM, kind: "user" }],
  ["another group", { ...TEAM, full_path: "team/other" }],
] as const) {
  test(`nothing is made in ${what}`, async () => {
    const { result, sent } = await makeInGroup(namespace);
    assert.ok(result._tag === "Failure");
    assert.ok(result.failure instanceof NotWhatWasApproved);
    assert.equal(result.failure.what, "group");
    assert.equal(sent.length, 1);
  });
}
test("a group's project says who can open it, and what a README may start", async () => {
  const withOne = await lineOf(describeCreateInGroup, inGroup);
  assert.match(withOne, /private/u);
  assert.match(withOne, /with access to the group can open it/u);
  assert.match(withOne, /May deploy, use paid CI/u);
  const without = await lineOf(describeCreateInGroup, {
    ...inGroup,
    readme: false,
  });
  assert.match(without, /, empty\./u);
  assert.doesNotMatch(without, /deploy/u);
});
for (const [field, value] of [
  ["group", "7"],
  ["group", "team//x"],
  ["path", "a/b"],
  ["path", "x.git"],
  ["path", "-x"],
] as const) {
  test(`${field} takes no ${value}`, () => {
    assert.ok(!Schema.is(createInGroup.input)({ ...inGroup, [field]: value }));
  });
}

const WITH_SITE: readonly (readonly [string, Answers])[] = [
  ["a website", { [`${P}/pages`]: ok({ deployments: [{ path_prefix: "" }] }) }],
  [
    "a domain for one",
    {
      [`${P}/pages`]: ok({ deployments: [] }),
      [`${P}/pages/domains`]: ok([{ domain: "ada.example" }]),
    },
  ],
  ["its website withheld", { [`${P}/pages`]: refusal(403) }],
  [
    "its websites switched off, which may keep one",
    { [P]: says({ ...mine, pages_access_level: "disabled" }) },
  ],
  ["its domains withheld", { [`${P}/pages/domains`]: refusal(403) }],
  ["a website GitLab says otherwise", { [`${P}/pages`]: ok({}) }],
  ["a fork", { [NAMED]: says({ ...mine, forks_count: 1 }) }],
  [
    "its forks left out",
    { [NAMED]: says({ ...mine, forks_count: undefined }) },
  ],
];
const MRS = `${P}/merge_requests`;
const MINE = "/api/v4/merge_requests";
const between = (source_project_id: number | null, target_project_id: number) =>
  ok([{ source_project_id, target_project_id }]);
const WITH_MRS: readonly (readonly [string, Answers])[] = [
  ["a merge request from another project", { [MRS]: between(77, 42) }],
  ["one from a project that is gone", { [MRS]: between(null, 42) }],
  ["one to another project", { [MINE]: between(42, 77) }],
  ["merge requests withheld", { [MRS]: refusal(403) }],
  ["the person's own withheld", { [MINE]: refusal(500) }],
  ["merge requests GitLab says otherwise", { [MRS]: ok([{ iid: 1 }]) }],
  [
    "more of them than GitLab lists",
    { [MINE]: endless({ source_project_id: 5, target_project_id: 5 }) },
  ],
];
for (const [what, answers] of [...WITH_SITE, ...WITH_MRS]) {
  test(`a project with ${what} is not put away without asking`, async () => {
    await asksInstead(archiveProject, answers);
  });
}
test("a project with neither a website nor a domain is put away", async () => {
  await runs(archiveProject, {
    [`${P}/pages`]: ok({ deployments: [] }),
    [`${P}/pages/domains`]: ok([]),
  });
});
test("merge requests within it, and between others, do not keep it from being put away", async () => {
  await runs(archiveProject, {
    [MRS]: between(42, 42),
    [MINE]: ok([
      { source_project_id: 42, target_project_id: 42 },
      { source_project_id: 5, target_project_id: 6 },
      { source_project_id: null, target_project_id: 6 },
    ]),
  });
});
test("putting away says what does not come back", async () => {
  const line = await lineOf(describeArchiveProjectAny, {
    project: "team/engine",
  });
  assert.match(line, /website/u);
  assert.match(line, /fork links for good/u);
  assert.match(line, /schedules/u);
});

test("a project called something else by now is not renamed", async () => {
  const { run, sent } = gitlab(
    answering({ [P]: says({ ...mine, name: "Other" }) }, project)
  );
  const result = await run(
    call(editProjectOwn, {
      name: "Engine 2027",
      name_now: "engine",
      project: "ada/engine",
    })
  );
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof NotWhatWasApproved);
  assert.equal(result.failure.what, "project");
  assert.ok(sent.every(isLook));
});
/** Topics changed in the own project, where it has `has` and GitLab knows `known`. */
const TOPICS = "/api/v4/topics";
const topical = (
  topics: readonly string[],
  has: readonly string[],
  known: Answer,
  more: Partial<typeof editProjectOwn.input.Type> = {}
) => {
  const input = {
    name_now: "engine",
    project: "ada/engine",
    topics,
    topics_now: has,
    ...more,
  };
  const own = says({ ...mine, topics: [...has] });
  const { run, sent } = gitlab(
    answering({ [NAMED]: own, [P]: own, [TOPICS]: known }, project)
  );
  return { input, run, sent };
};
const KNOWN = ok([{ name: "Go" }, { name: "golang" }]);
test("topics this GitLab has, or the project has already, need no question", async () => {
  const { input, run, sent } = topical(["go", "Motors"], ["motors"], KNOWN);
  const result = await run(call(editProjectOwn, input));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(sent.at(-1)?.body, { topics: ["go", "Motors"] });
  const asked = sent.filter(({ path }) => path === TOPICS);
  assert.ok(asked.every(({ query }) => query?.search === "go"));
  assert.deepEqual(result.success.before.topics, ["motors"]);
});
const NEW_ONES: readonly (readonly [string, Answer])[] = [
  ["does not have", ok([{ name: "golang" }])],
  ["says nothing about", refusal(403)],
  ["says something else about", ok({})],
];
for (const [what, known] of NEW_ONES) {
  test(`a topic this GitLab ${what} is made only after a question that names it`, async () => {
    const { input, run, sent } = topical(["go"], [], known);
    const result = await run(call(editProjectOwn, input));
    assert.ok(result._tag === "Failure");
    assert.match(JSON.stringify(result.failure), /edit-any/u);
    assert.ok(sent.every(isLook));
  });
  for (const [new_topics, ran] of [
    [["go"], true],
    [[], false],
  ] as const) {
    test(`approved with ${JSON.stringify(new_topics)} as new, a topic this GitLab ${what} is ${ran ? "made" : "not made"}`, async () => {
      const { input, run, sent } = topical(["go"], [], known, { new_topics });
      gate.clear();
      gate.allow(editProjectAny, input, SESSION);
      const result = await run(call(editProjectAny, input, fromSession));
      assert.equal(result._tag === "Success", ran);
      assert.equal(sent.every(isLook), !ran);
    });
  }
}
test("topics GitLab leaves out are not none, and are not replaced", async () => {
  const { run, sent } = gitlab(
    answering({ [P]: says(mine), [TOPICS]: KNOWN }, project)
  );
  const result = await run(
    call(editProjectOwn, {
      name_now: "engine",
      project: "ada/engine",
      topics: ["go"],
      topics_now: [],
    })
  );
  assert.ok(result._tag === "Failure");
  assert.match(
    JSON.stringify(result.failure),
    /nobody can tell which would fall/u
  );
  assert.ok(sent.every(isLook));
});
test("a project is not given topics in place of others than were read", async () => {
  const { input, run, sent } = topical(["go"], ["motors", "secret"], KNOWN, {
    topics_now: ["motors"],
  });
  const result = await run(call(editProjectOwn, input));
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof NotWhatWasApproved);
  assert.equal(result.failure.what, "topic");
  assert.ok(sent.every(isLook));
});
test("a line names the topics that fall out, and those everybody will see", async () => {
  const line = await lineOf(describeEditProjectAny, {
    name_now: "engine",
    new_topics: ["takeover"],
    project: "team/engine",
    topics: ["Go", "takeover"],
    topics_now: ["go", "payments"],
  });
  assert.match(line, /topics now "Go", "takeover", without "payments"/u);
  assert.match(
    line,
    /Makes (?:the )?topic "takeover".*anybody can read, signed in or not, for good/u
  );
  assert.doesNotMatch(line, /without "go"/iu);
});
for (const [what, more] of [
  ["topics without those it has", { topics: ["go"] }],
  ["those it has without topics", { topics_now: ["go"] }],
  [
    "a new topic it is not given",
    { new_topics: ["x"], topics: ["go"], topics_now: [] },
  ],
  [
    "a new topic it has already",
    { new_topics: ["go"], topics: ["go"], topics_now: ["go"] },
  ],
] as const) {
  test(`a change with ${what} is refused`, async () => {
    assert.match(
      await lineOf(describeEditProjectAny, {
        name_now: "engine",
        project: "team/engine",
        ...more,
      }),
      /^This will be refused: (?:topics and topics_now|new_topics)/u
    );
  });
}
test("a change sends only what was given, and hands back what it was", async () => {
  const input = {
    description: "",
    name_now: "engine",
    project: "team/engine",
    topics: [],
    topics_now: ["go"],
  };
  gate.clear();
  gate.allow(editProjectAny, input, SESSION);
  const { run, sent } = gitlab(ok({ ...project, topics: ["go"] }));
  const result = await run(call(editProjectAny, input, fromSession));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(sent.at(-1)?.body, { description: "", topics: [] });
  assert.deepEqual(result.success.before, {
    description: null,
    name: "engine",
    topics: ["go"],
  });
  const line = await lineOf(describeEditProjectAny, input);
  assert.match(line, /no description, no topics, without "go"/u);
  assert.match(line, /address stays/u);
});
test("a change of nothing is refused", async () => {
  assert.match(
    await lineOf(describeEditProjectAny, {
      name_now: "engine",
      project: "team/engine",
    }),
    /^This will be refused: it changes nothing/u
  );
});
test("an own project is found by its path, and changed by its number", async () => {
  await runs(editProject, { [NAMED]: says({ ...mine, name: "engine" }) });
});
