// The changes that run without asking, since they can be taken back: what goes to Todoist, what
// comes back, and what each refuses because it belongs to a function that asks. A refusal names
// that function and nothing is changed. No engine, no gate, no Todoist.
import assert from "node:assert/strict";

import { refusedWith, wentTo } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  archiveProject,
  archiveSection,
  AsksFirst,
  createSection,
  unarchiveProject,
  unarchiveSection,
  updateLabel,
  updateProject,
  updateSection,
} from "../src/contracts.ts";
import {
  gate,
  LABEL,
  LABEL_KEPT,
  ok,
  PROJECT,
  PROJECT_KEPT,
  SECTION,
  SECTION_KEPT,
  standIn,
  TASK,
  TEAM_PROJECT,
  OWN_PROJECT,
} from "./fixtures.ts";
import type { Json } from "./fixtures.ts";

type Run = Effect.Effect<unknown, { readonly _tag: string }, IIIWorker>;

const REFUSED: Answer = {
  body: { error: "words of the service" },
  status: 403,
};
const list = (...results: readonly Json[]) => ({ next_cursor: null, results });
const reads = ({ method }: Sent) => method === "GET";

const account = "work";
const project = { account, id: PROJECT.id };
const section = { account, id: SECTION.id };
const label = { account, id: LABEL.id };

const AT_PROJECT = "/api/v1/projects/6XGgm6PHrGgMpCFX";
const AT_SECTION = "/api/v1/sections/6fFPHV272WWh3gpW";
const AT_LABEL = "/api/v1/labels/2147509004";
const TASKS = "GET /api/v1/tasks?limit=200&project_id=6XGgm6PHrGgMpCFX";

/** Todoist with one thing at each path; no task is open. */
const has = ({ path }: Sent): Json => {
  if (path.startsWith("/api/v1/projects/")) {
    return PROJECT;
  }
  if (path.startsWith("/api/v1/sections/")) {
    return SECTION;
  }
  return path.startsWith("/api/v1/labels/") ? LABEL : list();
};

/** One change, every request it makes, what the change itself carries, and what comes back. */
const simple: readonly (readonly [
  effect: Run,
  sent: readonly string[],
  body: Json | undefined,
  answered: Json,
  kept: Json,
])[] = [
  [
    call(updateProject, {
      ...project,
      description: "",
      is_favorite: true,
      name: "Launch 2",
    }),
    [`GET ${AT_PROJECT}`, `POST ${AT_PROJECT}`],
    { description: "", is_favorite: true, name: "Launch 2" },
    PROJECT,
    {
      ...PROJECT_KEPT,
      before: {
        description: "Tasks for the launch plan",
        is_favorite: false,
        name: "Launch",
      },
    },
  ],
  [
    call(updateProject, { ...project, color: "teal", view_style: "board" }),
    [`GET ${AT_PROJECT}`, `POST ${AT_PROJECT}`],
    { color: "teal", view_style: "board" },
    PROJECT,
    { ...PROJECT_KEPT, before: { color: "charcoal", view_style: "list" } },
  ],
  [
    call(createSection, { account, name: "Groceries", project_id: PROJECT.id }),
    ["POST /api/v1/sections"],
    { name: "Groceries", project_id: PROJECT.id },
    SECTION,
    SECTION_KEPT,
  ],
  [
    call(updateSection, { ...section, name: "Food" }),
    [`GET ${AT_SECTION}`, `POST ${AT_SECTION}`],
    { name: "Food" },
    SECTION,
    { ...SECTION_KEPT, before: { name: "Groceries" } },
  ],
  [
    call(updateSection, { ...section, description: "" }),
    [`GET ${AT_SECTION}`, `POST ${AT_SECTION}`],
    { description: null },
    { ...SECTION, description: null },
    {
      ...SECTION_KEPT,
      before: { description: "Tasks for the launch plan" },
      description: null,
    },
  ],
  [
    call(archiveSection, section),
    [`GET ${AT_SECTION}`, TASKS, `POST ${AT_SECTION}/archive`],
    undefined,
    SECTION,
    SECTION_KEPT,
  ],
  [
    call(unarchiveSection, section),
    [`POST ${AT_SECTION}/unarchive`],
    undefined,
    SECTION,
    SECTION_KEPT,
  ],
  [
    call(updateLabel, { ...label, name: "Urgent" }),
    [`GET ${AT_LABEL}`, `POST ${AT_LABEL}`],
    { name: "Urgent" },
    LABEL,
    { ...LABEL_KEPT, before: { name: "Priority" } },
  ],
  [
    call(updateLabel, { ...label, color: "red", is_favorite: true }),
    [`GET ${AT_LABEL}`, `POST ${AT_LABEL}`],
    { color: "red", is_favorite: true },
    LABEL,
    { ...LABEL_KEPT, before: { color: "berry_red", is_favorite: false } },
  ],
];

for (const [effect, paths, body, answered, kept] of simple) {
  const what = `${paths.at(-1)} with ${JSON.stringify(body)}`;
  test(`${what} runs without asking, and keeps the contract's fields`, async () => {
    gate.clear();
    const { run, sent } = standIn((one) =>
      ok(reads(one) ? has(one) : answered)
    );
    const result = await run(effect);
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success, kept);
    assert.deepEqual(sent.map(wentTo), paths);
    assert.deepEqual(sent.at(-1)?.body, body);
    assert.ok(sent.every((one) => one.account === "work"));
  });

  test(`${what} hands Todoist's refusal on without its words`, async () => {
    const { run } = standIn((one) => (reads(one) ? ok(has(one)) : REFUSED));
    const result = await run(effect);
    assert.ok(result._tag === "Failure");
    assert.deepEqual(refusedWith(result.failure), {
      code: "other",
      status: 403,
    });
    assert.ok(!JSON.stringify(result.failure).includes("words of the service"));
  });
}

const renamed: readonly (readonly [name: string, effect: Run])[] = [
  ["project", call(updateProject, { ...project, name: "Launch 2" })],
  ["section", call(updateSection, { ...section, name: "Food" })],
  ["label", call(updateLabel, { ...label, name: "Urgent" })],
];
for (const [name, effect] of renamed) {
  test(`a ${name} whose old words cannot be read is not changed`, async () => {
    const { run, sent } = standIn((one) =>
      reads(one) ? REFUSED : ok(has(one))
    );
    const result = await run(effect);
    assert.equal(result._tag, "Failure");
    assert.ok(sent.every(reads));
  });
}

test("notes a section never had come back empty, which a section takes", async () => {
  const { run } = standIn(ok({ ...SECTION, description: null }));
  const result = await run(
    call(updateSection, { ...section, description: "New" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, { description: "" });
});

/** The refusal of a function that runs, once it is one, with nothing changed. */
const askedFirst = async (effect: Run, answer: (sent: Sent) => Answer) => {
  const { run, sent } = standIn(answer);
  const result = await run(effect);
  assert.ok(result._tag === "Failure" && result.failure instanceof AsksFirst);
  const { function_id, message, reason } = result.failure;
  assert.ok(message.includes(function_id));
  assert.match(message, /in Todoist/u);
  assert.doesNotMatch(message, /Launch|Groceries|Buy Milk/u);
  assert.ok(sent.every(reads));
  return [function_id, reason];
};

for (const [name, one, others] of [
  ["a project of the person's own", OWN_PROJECT, []],
  ["a personal project others share, who keep it", PROJECT, []],
  ["one beside a workspace's", PROJECT, [{ ...TEAM_PROJECT, id: "p9" }]],
] as const) {
  test(`${name} is archived without asking when none is below it`, async () => {
    const { run, sent } = standIn((asked) =>
      ok(
        reads(asked) ? list(one, ...others) : { ...PROJECT, is_archived: true }
      )
    );
    const result = await run(call(archiveProject, project));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success, { ...PROJECT_KEPT, is_archived: true });
    assert.deepEqual(sent.map(wentTo), [
      "GET /api/v1/projects?limit=200",
      `POST ${AT_PROJECT}/archive`,
    ]);
  });
}

test("archiving a project with one below it is left to the function that asks", async () => {
  const below = { ...PROJECT, id: "p2", parent_id: PROJECT.id };
  assert.deepEqual(
    await askedFirst(call(archiveProject, project), () =>
      ok(list(PROJECT, below))
    ),
    ["todoist::projects::archive-whole", "projects_below"]
  );
});

test("archiving a sub-project, which would lose its place, is left to the function that asks", async () => {
  const above = { ...PROJECT, id: "p2" };
  assert.deepEqual(
    await askedFirst(call(archiveProject, project), () =>
      ok(list(above, { ...PROJECT, parent_id: "p2" }))
    ),
    ["todoist::projects::archive-whole", "below_another"]
  );
});

const { inbox_project: _personal, ...UNSAID } = PROJECT;
/** Projects that are not known to be the person's own. */
const NOT_PERSONAL = [
  ["a workspace's project", TEAM_PROJECT],
  [
    "a workspace's project only its people see",
    { ...TEAM_PROJECT, access: { visibility: "restricted" }, is_shared: false },
  ],
  ["one Todoist does not say whose it is", UNSAID],
  ["one that names a workspace too", { ...PROJECT, workspace_id: "123456" }],
] as const;
for (const [name, found] of NOT_PERSONAL) {
  test(`${name} is not archived without asking`, async () => {
    assert.deepEqual(
      await askedFirst(call(archiveProject, project), () => ok(list(found))),
      ["todoist::projects::archive-shared", "others_lose_it"]
    );
  });
}

test("a project Todoist does not say whose it is, with one below it, says what to archive first", async () => {
  const below = { ...PROJECT, id: "p2", parent_id: PROJECT.id };
  const { run, sent } = standIn(ok(list(UNSAID, below)));
  const result = await run(call(archiveProject, project));
  assert.ok(result._tag === "Failure");
  assert.equal(refusedWith(result.failure)?.status, 409);
  assert.match(result.failure.message, /archive those below it first/u);
  assert.ok(sent.every(reads));
});

test("a project is not archived when Todoist refuses its list", async () => {
  const { run, sent } = standIn((one) => (reads(one) ? REFUSED : ok(PROJECT)));
  const result = await run(call(archiveProject, project));
  assert.equal(result._tag, "Failure");
  assert.ok(sent.every(reads));
});

const { parent_id: _none, ...NOWHERE } = PROJECT;
for (const [name, projects] of [
  ["the project is not listed", [{ ...PROJECT, id: "p2" }]],
  ["nothing is listed", []],
  ["it does not say what the project is below", [NOWHERE]],
  [
    "it does not say what another is below",
    [PROJECT, { ...NOWHERE, id: "p2" }],
  ],
] as const) {
  test(`a project is not archived when Todoist's list leaves open what goes along: ${name}`, async () => {
    const { run, sent } = standIn(ok(list(...projects)));
    const result = await run(call(archiveProject, project));
    assert.ok(result._tag === "Failure");
    assert.equal(refusedWith(result.failure)?.status, 409);
    assert.ok(sent.every(reads));
  });
}

for (const [name, found] of NOT_PERSONAL) {
  test(`${name} is not brought back without asking`, async () => {
    assert.deepEqual(
      await askedFirst(call(unarchiveProject, project), () =>
        ok({ ...found, is_archived: true })
      ),
      ["todoist::projects::unarchive-shared", "others_see_it"]
    );
  });
}

test("an archived project of the person's own is brought back without asking", async () => {
  const { run, sent } = standIn((one) =>
    ok(reads(one) ? { ...PROJECT, is_archived: true } : PROJECT)
  );
  const result = await run(call(unarchiveProject, project));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, PROJECT_KEPT);
  assert.deepEqual(sent.map(wentTo), [
    `GET ${AT_PROJECT}`,
    `POST ${AT_PROJECT}/unarchive`,
  ]);
});

for (const [name, found] of [
  ["the person's own", PROJECT],
  ["a workspace's", TEAM_PROJECT],
] as const) {
  test(`a project that is not archived is not brought back, which would take it out of its place: ${name}`, async () => {
    const { run, sent } = standIn(ok(found));
    const result = await run(call(unarchiveProject, project));
    assert.ok(result._tag === "Failure");
    assert.equal(refusedWith(result.failure)?.status, 409);
    assert.ok(sent.every(reads));
  });
}

/** In the section, below a task in it, and beside it. */
const OPEN = [
  { ...TASK, id: "t1", section_id: SECTION.id },
  { ...TASK, content: "Oat milk", id: "t2", parent_id: "t1" },
  { ...TASK, id: "t3", section_id: "another" },
  { ...TASK, id: "t4" },
];
/** Archiving completes them, and they do not come back with the section. */
test("a section with open tasks is not archived without asking, whoever sees it", async () => {
  assert.deepEqual(
    await askedFirst(call(archiveSection, section), ({ path }) =>
      ok(path === "/api/v1/tasks" ? list(...OPEN) : SECTION)
    ),
    ["todoist::sections::archive-whole", "tasks_open"]
  );
});

test("a section is archived without asking when its project's open tasks are elsewhere", async () => {
  const { run } = standIn(({ path }) =>
    ok(path === "/api/v1/tasks" ? list(...OPEN.slice(2)) : SECTION)
  );
  const result = await run(call(archiveSection, section));
  assert.ok(result._tag === "Success", JSON.stringify(result));
});

test("a section is not archived when its open tasks cannot be read", async () => {
  const { run, sent } = standIn(({ path }) =>
    path === "/api/v1/tasks" ? REFUSED : ok(SECTION)
  );
  const result = await run(call(archiveSection, section));
  assert.equal(result._tag, "Failure");
  assert.ok(sent.every(reads));
});
