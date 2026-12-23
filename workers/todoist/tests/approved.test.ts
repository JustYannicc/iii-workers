// The changes that ask the person first: nothing is sent without the person's approval of exactly that call,
// nothing is changed when the id names something else than they read, and what goes to Todoist
// once both hold. No engine, no gate, no Todoist.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  archiveWholeProject,
  assignTask,
  deleteComment,
  deleteProject,
  deleteTask,
  describeArchiveWholeProject,
  describeAssignTask,
  describeDeleteComment,
  describeDeleteProject,
  getComment,
  NotWhatWasApproved,
  updateLabel,
  updateProject,
  updateSection,
} from "../src/contracts.ts";
import { changes } from "./changes.ts";
import {
  COMMENT,
  fromSession,
  gate,
  LABEL,
  NOTHING,
  ok,
  PROJECT,
  SECTION,
  SESSION,
  standIn,
  TASK,
} from "./fixtures.ts";

const project = { account: "work", id: PROJECT.id, name_now: PROJECT.name };

for (const one of changes) {
  test(`${one.id} sends nothing the person said no to`, async () => {
    assert.deepEqual(await one.denied(), { failure: "not_allowed", sent: [] });
  });

  test(`${one.id} changes nothing when the id names something else than the person read`, async () => {
    const { failure, sent } = await one.elsewhere();
    assert.equal(failure, "NotWhatWasApproved");
    assert.deepEqual(
      sent.map(({ method }) => method),
      ["GET"]
    );
  });

  test(`${one.id} runs once when the person approved it, and keeps the contract's fields`, async () => {
    const { answer, failure, sent } = await one.approved();
    assert.deepEqual(answer, one.expected.answer);
    assert.equal(failure, "allow_used");
    assert.deepEqual(sent.at(-1)?.body, one.expected.body);
    assert.ok(sent.every(({ account }) => account === "work"));
  });

  test(`${one.id} hands Todoist's refusal on without its words`, async () => {
    assert.deepEqual(await one.refused(), { code: "other", status: 403 });
  });

  test(`${one.id} tells the person approving it what it does`, async () => {
    assert.equal(await one.line(), one.expected.line);
  });
}

/** The project, with one below it on the second page of the projects in use. */
const withOneBelow = ({ method, path, query }: Sent): Answer => {
  if (method !== "GET") {
    return NOTHING;
  }
  if (path === "/api/v1/projects") {
    return query?.cursor === undefined
      ? ok({ next_cursor: "p.2", results: [PROJECT] })
      : ok({
          next_cursor: null,
          results: [
            { ...PROJECT, id: "sub1", name: "Posters", parent_id: PROJECT.id },
          ],
        });
  }
  return ok(
    path.endsWith("/archived") ? { next_cursor: null, results: [] } : PROJECT
  );
};

test("a project goes only with the sub-projects the person read about", async () => {
  gate.clear();
  const unsaid = { ...project, sub_projects: [] };
  gate.allow(deleteProject, unsaid, SESSION);
  gate.allow(archiveWholeProject, unsaid, SESSION);
  const { run, sent } = standIn(withOneBelow);
  const deleted = await run(call(deleteProject, unsaid, fromSession));
  const archived = await run(call(archiveWholeProject, unsaid, fromSession));
  for (const result of [deleted, archived]) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
    );
    assert.equal(result.failure.reason, "sub_projects_differ");
  }
  assert.ok(sent.every(({ method }) => method === "GET"));

  const said = { ...project, sub_projects: ["Posters"] };
  gate.allow(archiveWholeProject, said, SESSION);
  const worker = standIn((request) =>
    request.method === "GET" ? withOneBelow(request) : ok(PROJECT)
  );
  const gone = await worker.run(call(archiveWholeProject, said, fromSession));
  assert.ok(gone._tag === "Success", JSON.stringify(gone));
});

test("an account without the right to delete projects is sent to sign in, and Todoist is not asked", async () => {
  gate.clear();
  const input = { ...project, sub_projects: [] };
  gate.allow(deleteProject, input, SESSION);
  const { run, sent } = standIn(ok(PROJECT), [
    "data:read_write",
    "data:delete",
  ]);
  const result = await run(call(deleteProject, input, fromSession));
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure._tag === "SignInRequired");
  assert.match(result.failure.reason, /project:delete/u);
  assert.notEqual(result.failure.sign_in_url, "");
  assert.deepEqual(sent, []);
});

test("a task is deleted only with as many below it as the person read about", async () => {
  gate.clear();
  const input = { id: TASK.id, sub_tasks: 0, task_now: TASK.content };
  gate.allow(deleteTask, input, SESSION);
  const { run, sent } = standIn(({ path }) =>
    path === "/api/v1/tasks"
      ? ok({
          next_cursor: null,
          results: [TASK, { ...TASK, id: "t2", parent_id: TASK.id }],
        })
      : ok(TASK)
  );
  const result = await run(call(deleteTask, input, fromSession));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
  );
  assert.equal(result.failure.reason, "sub_tasks_differ");
  assert.ok(sent.every(({ method }) => method === "GET"));
});

for (const [name, person] of [
  ["someone the project is not shared with", { id: "99", name: "Jane Doe" }],
  ["another's id", { id: "1234567", name: "Jane Doe" }],
] as const) {
  test(`a task is not assigned to ${name}`, async () => {
    gate.clear();
    const input = { assignee: person, id: TASK.id, task_now: TASK.content };
    gate.allow(assignTask, input, SESSION);
    const { run, sent } = standIn(({ path }) =>
      path.endsWith("/collaborators")
        ? ok({
            next_cursor: null,
            results: [
              { email: "jane@example.com", id: "7654321", name: "Jane Doe" },
              { email: "someone@example.com", id: "1234567", name: "Someone" },
            ],
          })
        : ok(TASK)
    );
    const result = await run(call(assignTask, input, fromSession));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
    );
    assert.equal(result.failure.reason, "not_among_collaborators");
    assert.ok(sent.every(({ method }) => method === "GET"));
  });
}

test("a task is taken from whoever has it without looking for anyone", async () => {
  gate.clear();
  const input = { assignee: null, id: TASK.id, task_now: TASK.content };
  gate.allow(assignTask, input, SESSION);
  const { run, sent } = standIn(ok(TASK));
  const result = await run(call(assignTask, input, fromSession));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    sent.map(({ body, method }) => [method, body]),
    [
      ["GET", undefined],
      ["POST", { assignee_id: null }],
    ]
  );
  const line = await run(call(describeAssignTask, { arguments: input }));
  assert.ok(line._tag === "Success");
  assert.equal(
    line.success.summary,
    'Take the Todoist task "Buy Milk" (6XGgmFVcrG5RRjVr) of the default account from whoever it is assigned to'
  );
});

const LONG = `${"🙂".repeat(199)}abc`;
const FILE = {
  file_name: "File1.txt",
  file_size: 1234,
  file_type: "text/plain",
  file_url: "https://example.com/File1.txt",
  upload_state: "completed",
};

test("a comment is named by its first 200 characters, whole, and by its file", async () => {
  const { run } = standIn(
    ok({ ...COMMENT, content: LONG, file_attachment: FILE })
  );
  const read = await run(call(getComment, { id: COMMENT.id }));
  assert.ok(read._tag === "Success");
  assert.equal(read.success.starts_with, `${"🙂".repeat(199)}a`);
  assert.equal(read.success.more_characters, 2);
  assert.equal(read.success.file_name, "File1.txt");
  assert.equal(read.success.content, LONG);
});

for (const [name, given, found] of [
  ["one letter of it", { starts_with: "L" }, COMMENT],
  ["words edited since", { starts_with: "Looks good" }, COMMENT],
  [
    "its words but not its file",
    { starts_with: "Looks good to me." },
    { ...COMMENT, file_attachment: FILE },
  ],
  [
    "a file it does not have",
    { file_name: "File1.txt", starts_with: "Looks good to me." },
    COMMENT,
  ],
  [
    "a beginning as if it were all of it",
    { starts_with: `${"🙂".repeat(199)}a` },
    { ...COMMENT, content: LONG },
  ],
  [
    "a length it no longer has",
    { more_characters: 1, starts_with: `${"🙂".repeat(199)}a` },
    { ...COMMENT, content: LONG },
  ],
  [
    "another file",
    { file_name: "File2.txt", starts_with: "" },
    { ...COMMENT, content: "", file_attachment: FILE },
  ],
] as const) {
  test(`a comment named by ${name} is not deleted`, async () => {
    gate.clear();
    const input = { id: COMMENT.id, ...given };
    gate.allow(deleteComment, input, SESSION);
    const { run, sent } = standIn(ok(found));
    const result = await run(call(deleteComment, input, fromSession));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
    );
    assert.equal(result.failure.reason, "reads_otherwise");
    assert.deepEqual(
      sent.map(({ method }) => method),
      ["GET"]
    );
  });
}

test("a comment that is only a file is deleted by the file's name", async () => {
  gate.clear();
  const input = { file_name: "File1.txt", id: COMMENT.id, starts_with: "" };
  gate.allow(deleteComment, input, SESSION);
  const { run, sent } = standIn(({ method }) =>
    method === "GET"
      ? ok({ ...COMMENT, content: "", file_attachment: FILE })
      : NOTHING
  );
  const result = await run(call(deleteComment, input, fromSession));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["GET", "DELETE"]
  );
  const said = await run(call(describeDeleteComment, { arguments: input }));
  assert.ok(said._tag === "Success");
  assert.equal(
    said.success.summary,
    'Delete the Todoist comment that is only the file "File1.txt" (6XGgmFQrx44wfGHr) of the default account for good, for everyone who sees it'
  );
});

for (const [name, attachment, file_name] of [
  ["only a title", { title: "Launch plan" }, "Launch plan"],
  ["an empty name and a title", { file_name: "", title: "Plan" }, "Plan"],
  ["an empty name", { file_name: "" }, "a file without a name"],
  ["no name at all", {}, "a file without a name"],
] as const) {
  test(`a comment that is only an attachment with ${name} can be deleted`, async () => {
    gate.clear();
    const { run, sent } = standIn(({ method }) =>
      method === "GET"
        ? ok({ ...COMMENT, content: "", file_attachment: attachment })
        : NOTHING
    );
    const read = await run(call(getComment, { id: COMMENT.id }));
    assert.ok(read._tag === "Success");
    assert.equal(read.success.file_name, file_name);
    const input = { file_name, id: COMMENT.id, starts_with: "" };
    gate.allow(deleteComment, input, SESSION);
    const result = await run(call(deleteComment, input, fromSession));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(sent.at(-1)?.method, "DELETE");
  });
}

test("a comment longer than what is shown says how much follows, and is deleted by that", async () => {
  gate.clear();
  const starts_with = `${"🙂".repeat(199)}a`;
  const input = { id: COMMENT.id, more_characters: 2, starts_with };
  gate.allow(deleteComment, input, SESSION);
  const { run } = standIn(({ method }) =>
    method === "GET" ? ok({ ...COMMENT, content: LONG }) : NOTHING
  );
  const line = await run(call(describeDeleteComment, { arguments: input }));
  assert.ok(line._tag === "Success");
  assert.equal(
    line.success.summary,
    `Delete the Todoist comment that begins "${starts_with}" (2 more characters) (6XGgmFQrx44wfGHr) of the default account for good, for everyone who sees it`
  );
  const result = await run(call(deleteComment, input, fromSession));
  assert.ok(result._tag === "Success", JSON.stringify(result));
});

test("a project with none below it says so in a sentence", async () => {
  const { run } = standIn(NOTHING);
  const input = { arguments: { ...project, sub_projects: [] } };
  const archived = await run(call(describeArchiveWholeProject, input));
  const deleted = await run(call(describeDeleteProject, input));
  assert.ok(archived._tag === "Success" && deleted._tag === "Success");
  assert.equal(
    archived.success.summary,
    `Archive the Todoist project "Launch" (6XGgm6PHrGgMpCFX) of account work. No project is below it. A workspace's project is archived for everyone in it.`
  );
  assert.equal(
    deleted.success.summary,
    'Delete the Todoist project "Launch" (6XGgm6PHrGgMpCFX) of account work for good. No project is below it. Every section and task goes too, for everyone who shares them.'
  );
});

test("a change that names nothing to change is refused before anyone is asked", async () => {
  const { run, sent } = standIn(ok(PROJECT));
  const results = [
    await run(call(updateProject, { id: PROJECT.id })),
    await run(call(updateSection, { id: SECTION.id })),
    await run(call(updateLabel, { id: LABEL.id })),
    await run(call(deleteComment, { id: COMMENT.id, starts_with: "" })),
  ];
  for (const result of results) {
    assert.ok(result._tag === "Failure");
  }
  assert.deepEqual(sent, []);
});
