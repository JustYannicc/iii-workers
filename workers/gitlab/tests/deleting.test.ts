// A project marked for deletion and brought back: on which GitLab, what stops it, and what is said.
import assert from "node:assert/strict";

import { refusedWith, wentTo } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Predicate } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  deleteProject,
  describeDeleteProject,
  describeRestoreProject,
  NotWhatWasApproved,
  restoreProject,
} from "../src/contracts.ts";
import { lineOf } from "./change.ts";
import { fromSession, gate, gitlab, ok, project, SESSION } from "./fixtures.ts";

const ADDRESS = "team/engine";
const MARKED = `${ADDRESS}-deletion_scheduled-42`;
const marked = {
  ...project,
  marked_for_deletion_on: "2026-12-26",
  name: "engine-deletion_scheduled-42",
  path_with_namespace: MARKED,
};
const FAILED: Answer = { body: {}, status: 500 };

interface World {
  /** What GitLab says to the delete. */
  readonly deleting?: Answer;
  /** The project before, by whatever address it is asked for. */
  readonly before?: Answer;
  /** The project once the delete was sent. */
  readonly later?: Answer;
  readonly version?: Answer;
}
const says = (version: string) => ok({ version });
/** GitLab as its source has it: a delete is accepted without a word on the project. */
const world = ({
  before = ok(project),
  deleting = { body: { message: "202 Accepted" }, status: 202 },
  later = ok(marked),
  version = says("19.8.0-pre"),
}: World) => {
  let isSent = false;
  return ({ method, path }: Sent): Answer => {
    if (path === "/api/v4/metadata") {
      return version;
    }
    if (method === "DELETE") {
      isSent = true;
      return deleting;
    }
    return isSent ? later : before;
  };
};
const input = { name_now: "engine", project: ADDRESS };
const remove = async (has: World = {}) => {
  gate.clear();
  gate.allow(deleteProject, input, SESSION);
  const { run, sent } = gitlab(world(has));
  const result = await run(call(deleteProject, input, fromSession));
  return { result, sent };
};
const onlyReads = (sent: readonly Sent[]) =>
  sent.every(({ method }) => method === "GET");

test("a project is marked by its number, and its new address handed back", async () => {
  const { result, sent } = await remove();
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    address_now: MARKED,
    marked: true,
    marked_on: "2026-12-26",
  });
  assert.deepEqual(sent.map(wentTo), [
    "GET /api/v4/metadata",
    "GET /api/v4/projects/team%2Fengine",
    "DELETE /api/v4/projects/42",
    "GET /api/v4/projects/42",
  ]);
  // Nothing that would delete it at once.
  const deleted = sent.find(({ method }) => method === "DELETE");
  assert.equal(deleted?.body, undefined);
  assert.deepEqual(deleted?.query ?? {}, {});
  assert.equal(new Set(sent.map(({ account }) => account)).size, 1);
});

for (const version of ["18.3.0-ee", "18.11.2", "19.0.0", "20.3.1-ee"]) {
  test(`GitLab ${version} keeps a deleted project for days`, async () => {
    const { result } = await remove({ version: says(version) });
    assert.ok(result._tag === "Success", JSON.stringify(result));
  });
}
const NOT_KEPT: readonly (readonly [string, Answer])[] = [
  ["18.2", says("18.2.8-ee")],
  ["18.0", says("18.0.6-ee")],
  ["17.11", says("17.11.0-ee")],
  ["9.5", says("9.5.10")],
  ["without a number", says("nightly")],
  ["that has no such page", { body: {}, status: 404 }],
  ["that withholds its version", { body: {}, status: 403 }],
  ["that leaves its version out", ok({})],
];
for (const [what, version] of NOT_KEPT) {
  test(`nothing is deleted on a GitLab ${what}`, async () => {
    const { result, sent } = await remove({ version });
    assert.ok(result._tag === "Failure");
    assert.ok(Predicate.isTagged(result.failure, "NotOffered"));
    assert.ok(onlyReads(sent));
  });
}

for (const [what, other] of [
  ["another name", { ...project, name: "Payments" }],
  ["moved away", { ...project, path_with_namespace: "team/motor" }],
] as const) {
  test(`a project with ${what} by now is not deleted`, async () => {
    const { result, sent } = await remove({ before: ok(other) });
    assert.ok(result._tag === "Failure");
    assert.ok(result.failure instanceof NotWhatWasApproved);
    assert.equal(result.failure.what, "project");
    assert.ok(onlyReads(sent));
  });
}

test("a project marked already is left as it is", async () => {
  const { result, sent } = await remove({
    before: ok({ ...project, marked_for_deletion_on: "2026-12-20" }),
  });
  assert.ok(result._tag === "Failure");
  assert.equal(refusedWith(result.failure)?.status, 409);
  assert.match(JSON.stringify(result.failure), /already, since 2026-12-20/u);
  assert.ok(onlyReads(sent));
});

for (const [what, later, why] of [
  ["not marked", ok(project), /group above it/u],
  ["not at all", FAILED, /could not be asked/u],
  ["to nobody", { body: {}, status: 404 }, /could not be asked/u],
] as const) {
  test(`a project GitLab then shows ${what} is not said to be marked`, async () => {
    const { result } = await remove({ later });
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.marked, false);
    assert.equal(result.success.address_now, ADDRESS);
    assert.match(result.success.why_not ?? "", why);
  });
}

test("a delete GitLab turns down says what may be in the way", async () => {
  const { result } = await remove({
    deleting: { body: { message: "words of the service" }, status: 400 },
  });
  assert.ok(result._tag === "Failure");
  assert.equal(refusedWith(result.failure)?.status, 400);
  const said = JSON.stringify(result.failure);
  assert.match(said, /container images/u);
  assert.doesNotMatch(said, /words of the service/u);
});

type Shown = typeof project & {
  readonly marked_for_deletion_on?: string | null;
};
const restore = async (before: Shown, after: Shown, at = MARKED) => {
  const back = { project: at };
  gate.clear();
  gate.allow(restoreProject, back, SESSION);
  const { run, sent } = gitlab(({ method }) =>
    ok(method === "GET" ? before : after)
  );
  const result = await run(call(restoreProject, back, fromSession));
  return { result, sent };
};
test("a marked project is brought back by its number", async () => {
  const { result, sent } = await restore(marked, {
    ...project,
    marked_for_deletion_on: null,
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.path_with_namespace, ADDRESS);
  assert.deepEqual(sent.map(wentTo), [
    `GET /api/v4/projects/team%2Fengine-deletion_scheduled-42`,
    "POST /api/v4/projects/42/restore",
  ]);
});
test("a project that is not marked is not brought back", async () => {
  const { result, sent } = await restore(project, project, ADDRESS);
  assert.ok(result._tag === "Failure");
  assert.equal(refusedWith(result.failure)?.status, 409);
  assert.ok(onlyReads(sent));
});
test("the old address does not stand for the project that left it", async () => {
  const { result, sent } = await restore(marked, project, ADDRESS);
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof NotWhatWasApproved);
  assert.ok(onlyReads(sent));
});
test("a project GitLab still shows as marked is not said to be back", async () => {
  const { result } = await restore(marked, marked);
  assert.ok(result._tag === "Failure");
  assert.ok(Predicate.isTagged(result.failure, "UnexpectedAnswer"));
});

test("a deletion says what goes, when, and until when it can be undone", async () => {
  const line = await lineOf(describeDeleteProject, input);
  assert.match(line, /team\/engine \("engine"\)/u);
  assert.match(line, /30 on GitLab\.com|GitLab\.com: 30/u);
  assert.match(line, /gone for good/iu);
  assert.match(line, /owners can (?:bring it back|undo it)/u);
  assert.match(line, /(?:At once: |Now )read-only, no schedules.*new address/u);
});
test("bringing back says the address it gets", async () => {
  const lines = await Promise.all(
    ["deletion_scheduled-42", "deleted-42"].map(
      async (mark) =>
        await lineOf(describeRestoreProject, { project: `${ADDRESS}-${mark}` })
    )
  );
  for (const said of lines) {
    assert.match(said, /team\/engine again|Old address again/u);
  }
  // One whose name only sounds like it: GitLab puts a number there.
  const line = await lineOf(describeRestoreProject, {
    project: "team/engine-deleted-files",
  });
  assert.doesNotMatch(line, /address|again, or/iu);
});
/** A path as long as a group in a group makes it. */
const LONG = "company-platform/infrastructure/building-blocks/engine";
const LINES = [
  [describeDeleteProject, { name_now: "engine", project: LONG }, /images/iu],
  [
    describeRestoreProject,
    { project: `${LONG}-deletion_scheduled-81234567` },
    /owners.*maintainers/iu,
  ],
] as const;
test("both have room for a long path, and say whom or what they touch", () => {
  const [[takeAway, one, breaks], [bringBack, other, tells]] = LINES;
  for (const as of [{}, { account: "work" }, { account: "work-gitlab-main" }]) {
    const deleted = takeAway.line({ ...one, ...as });
    assert.doesNotMatch(deleted, /^This will be refused/u);
    assert.match(deleted, breaks);
    const back = bringBack.line({ ...other, ...as });
    assert.doesNotMatch(back, /^This will be refused/u);
    assert.match(back, tells);
  }
});
test("a path without room for the line is a person's to handle in GitLab", () => {
  const deep = `${LONG}/${"deeper/".repeat(6)}engine`;
  for (const line of [
    describeDeleteProject.line({ name_now: "engine", project: deep }),
    describeRestoreProject.line({
      project: `${deep}-deletion_scheduled-81234567`,
    }),
  ]) {
    assert.match(line, /^This will be refused: .*a person does it in GitLab/u);
  }
});
