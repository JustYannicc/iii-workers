// The changes that run without asking, since they can be taken back: what goes to Todoist, what
// comes back, and what each refuses because it belongs to a function that asks. A refusal names
// that function and nothing is changed. No engine, no gate, no Todoist.
import assert from "node:assert/strict";

import { refusedWith, wentTo } from "connect/testing";
import type { Answer } from "connect/testing";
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
} from "./fixtures.ts";
import type { Json } from "./fixtures.ts";

type Run = Effect.Effect<unknown, { readonly _tag: string }, IIIWorker>;

const REFUSED: Answer = {
  body: { error: "words of the service" },
  status: 403,
};
const page = (...results: readonly Json[]) =>
  ok({ next_cursor: null, results });

const account = "work";
const project = { account, id: PROJECT.id };
const section = { account, id: SECTION.id };
const label = { account, id: LABEL.id };

/** One change, what the change itself carries, and what it hands back. */
const simple: readonly (readonly [
  effect: Run,
  sent: string,
  body: Json | undefined,
  answered: Json,
  kept: Json,
])[] = [
  [
    call(updateProject, { ...project, is_favorite: true, name: "Launch 2" }),
    "POST /api/v1/projects/6XGgm6PHrGgMpCFX",
    { is_favorite: true, name: "Launch 2" },
    PROJECT,
    PROJECT_KEPT,
  ],
  [
    call(unarchiveProject, project),
    "POST /api/v1/projects/6XGgm6PHrGgMpCFX/unarchive",
    undefined,
    PROJECT,
    PROJECT_KEPT,
  ],
  [
    call(createSection, { account, name: "Groceries", project_id: PROJECT.id }),
    "POST /api/v1/sections",
    { name: "Groceries", project_id: PROJECT.id },
    SECTION,
    SECTION_KEPT,
  ],
  [
    call(updateSection, { ...section, name: "Food" }),
    "POST /api/v1/sections/6fFPHV272WWh3gpW",
    { name: "Food" },
    SECTION,
    SECTION_KEPT,
  ],
  [
    call(archiveSection, section),
    "POST /api/v1/sections/6fFPHV272WWh3gpW/archive",
    undefined,
    SECTION,
    SECTION_KEPT,
  ],
  [
    call(unarchiveSection, section),
    "POST /api/v1/sections/6fFPHV272WWh3gpW/unarchive",
    undefined,
    SECTION,
    SECTION_KEPT,
  ],
  [
    call(updateLabel, { ...label, name: "Urgent" }),
    "POST /api/v1/labels/2147509004",
    { name: "Urgent" },
    LABEL,
    LABEL_KEPT,
  ],
];

for (const [effect, path, body, answered, kept] of simple) {
  test(`${path} goes out alone, without asking, and keeps the contract's fields`, async () => {
    gate.clear();
    const { run, sent } = standIn(ok(answered));
    const result = await run(effect);
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success, kept);
    assert.deepEqual(sent.map(wentTo), [path]);
    assert.deepEqual(sent[0]?.body, body);
    assert.equal(sent[0]?.account, "work");
  });

  test(`${path} hands Todoist's refusal on without its words`, async () => {
    const { run } = standIn(REFUSED);
    const result = await run(effect);
    assert.ok(result._tag === "Failure");
    assert.deepEqual(refusedWith(result.failure), {
      code: "other",
      status: 403,
    });
    assert.ok(!JSON.stringify(result.failure).includes("words of the service"));
  });
}

test("a project of the person's own with none below it is archived without asking", async () => {
  const { run, sent } = standIn(({ method }) =>
    method === "POST" ? ok({ ...PROJECT, is_archived: true }) : page(PROJECT)
  );
  const result = await run(call(archiveProject, project));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { ...PROJECT_KEPT, is_archived: true });
  assert.deepEqual(sent.map(wentTo), [
    "GET /api/v1/projects?limit=200",
    "POST /api/v1/projects/6XGgm6PHrGgMpCFX/archive",
  ]);
});

test("archiving a project with one below it is left to the function that asks", async () => {
  const { run, sent } = standIn(
    page(PROJECT, { ...PROJECT, id: "p2", parent_id: PROJECT.id })
  );
  const result = await run(call(archiveProject, project));
  assert.ok(result._tag === "Failure" && result.failure instanceof AsksFirst);
  const { function_id, message } = result.failure;
  assert.equal(function_id, "todoist::projects::archive-whole");
  assert.ok(message.includes(function_id) && !message.includes("Launch"));
  assert.ok(sent.every(({ method }) => method === "GET"));
});
