// The changes that ask the person first: nothing is sent without the person's approval of exactly that call,
// nothing is changed when the id names something else than they read, and what goes to Todoist
// once both hold. No engine, no gate, no Todoist.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  archiveSharedProject,
  archiveWholeProject,
  archiveWholeSection,
  AsksFirst,
  assignTask,
  deleteComment,
  deleteProject,
  deleteTask,
  describeArchiveWholeProject,
  describeArchiveWholeSection,
  describeAssignTask,
  describeDeleteComment,
  describeDeleteProject,
  describeDeleteTask,
  getComment,
  NotWhatWasApproved,
  unarchiveSharedProject,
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
  TEAM_PROJECT,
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

const { parent_id: _none, ...NOWHERE } = PROJECT;

test("a project is left alone when Todoist's lists leave open what goes along", async () => {
  gate.clear();
  const input = { ...project, sub_projects: [] };
  gate.allow(deleteProject, input, SESSION);
  gate.allow(archiveWholeProject, input, SESSION);
  const { run, sent } = standIn(({ path }) =>
    ok(
      path.endsWith(PROJECT.id)
        ? PROJECT
        : { next_cursor: null, results: [{ ...NOWHERE, id: "p2" }] }
    )
  );
  for (const result of [
    await run(call(deleteProject, input, fromSession)),
    await run(call(archiveWholeProject, input, fromSession)),
  ]) {
    assert.ok(result._tag === "Failure");
    assert.equal(refusedWith(result.failure)?.status, 409);
  }
  assert.ok(sent.every(({ method }) => method === "GET"));
});

test("a workspace's project has none below it, so none is looked for", async () => {
  gate.clear();
  const input = { ...project, sub_projects: [] };
  gate.allow(deleteProject, input, SESSION);
  const { run, sent } = standIn(({ method }) =>
    method === "GET" ? ok(TEAM_PROJECT) : NOTHING
  );
  const result = await run(call(deleteProject, input, fromSession));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["GET", "DELETE"]
  );
});

for (const [found, said] of [
  ["public", "team"],
  [undefined, "restricted"],
] as const) {
  for (const contract of [archiveSharedProject, unarchiveSharedProject]) {
    test(`${contract.id} changes nothing when ${found ?? "nobody knows who"} sees the project and the person read ${said}`, async () => {
      gate.clear();
      const input = { ...project, visibility_now: said };
      gate.allow(contract, input, SESSION);
      const { run, sent } = standIn(
        ok({
          ...TEAM_PROJECT,
          access: found === undefined ? null : { visibility: found },
        })
      );
      const result = await run(call(contract, input, fromSession));
      assert.ok(
        result._tag === "Failure" &&
          result.failure instanceof NotWhatWasApproved
      );
      assert.equal(result.failure.reason, "seen_by_others");
      assert.ok(sent.every(({ method }) => method === "GET"));
    });
  }
}

test("a personal project is not archived as one that goes away for everyone", async () => {
  gate.clear();
  const input = { ...project, visibility_now: "restricted" } as const;
  gate.allow(archiveSharedProject, input, SESSION);
  const { run, sent } = standIn(ok(PROJECT));
  const result = await run(call(archiveSharedProject, input, fromSession));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
  );
  assert.equal(result.failure.reason, "seen_by_others");
  assert.ok(sent.every(({ method }) => method === "GET"));
});

const { inbox_project: _personal, ...UNSAID } = PROJECT;
for (const [name, others, went] of [
  ["goes when none is below it", [], true],
  [
    "stays when one is below it",
    [{ ...PROJECT, id: "sub1", parent_id: PROJECT.id }],
    false,
  ],
] as const) {
  test(`a project Todoist does not say whose it is ${name}`, async () => {
    gate.clear();
    const input = { ...project, visibility_now: "restricted" } as const;
    gate.allow(archiveSharedProject, input, SESSION);
    const { run, sent } = standIn(({ path }) =>
      ok(
        path === "/api/v1/projects"
          ? { next_cursor: null, results: [UNSAID, ...others] }
          : UNSAID
      )
    );
    const result = await run(call(archiveSharedProject, input, fromSession));
    assert.equal(result._tag === "Success", went, JSON.stringify(result));
    if (result._tag === "Failure") {
      assert.match(result.failure.message, /archive those below it first/u);
    }
    assert.equal(
      sent.some(({ method }) => method === "POST"),
      went
    );
  });
}

test("nobody is sent on to a function that would refuse: whose it is unsaid, and one below it", async () => {
  gate.clear();
  const input = { ...project, sub_projects: ["Posters"] };
  gate.allow(archiveWholeProject, input, SESSION);
  const below = { ...PROJECT, id: "sub1", parent_id: PROJECT.id };
  const { run, sent } = standIn(({ path }) =>
    ok(
      path === "/api/v1/projects"
        ? { next_cursor: null, results: [UNSAID, below] }
        : UNSAID
    )
  );
  const result = await run(call(archiveWholeProject, input, fromSession));
  assert.ok(result._tag === "Failure");
  assert.equal(refusedWith(result.failure)?.status, 409);
  assert.ok(sent.every(({ method }) => method === "GET"));
});

test("a project that is not archived is not brought back for others either", async () => {
  gate.clear();
  const input = { ...project, visibility_now: "team" } as const;
  gate.allow(unarchiveSharedProject, input, SESSION);
  const { run, sent } = standIn(ok(TEAM_PROJECT));
  const result = await run(call(unarchiveSharedProject, input, fromSession));
  assert.ok(result._tag === "Failure");
  assert.equal(refusedWith(result.failure)?.status, 409);
  assert.ok(sent.every(({ method }) => method === "GET"));
});

test("a workspace's project is not archived as one that goes away for the person alone", async () => {
  gate.clear();
  const input = { ...project, sub_projects: [] };
  gate.allow(archiveWholeProject, input, SESSION);
  const { run, sent } = standIn(ok(TEAM_PROJECT));
  const result = await run(call(archiveWholeProject, input, fromSession));
  assert.ok(result._tag === "Failure" && result.failure instanceof AsksFirst);
  assert.equal(result.failure.function_id, archiveSharedProject.id);
  assert.equal(result.failure.reason, "others_lose_it");
  assert.ok(sent.every(({ method }) => method === "GET"));
});

test("a section is archived only with as many open tasks as the person read about", async () => {
  gate.clear();
  const input = { id: SECTION.id, name_now: SECTION.name, open_tasks: 0 };
  gate.allow(archiveWholeSection, input, SESSION);
  const { run, sent } = standIn(({ path }) =>
    ok(
      path === "/api/v1/tasks"
        ? {
            next_cursor: null,
            results: [{ ...TASK, section_id: SECTION.id }],
          }
        : SECTION
    )
  );
  const result = await run(call(archiveWholeSection, input, fromSession));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
  );
  assert.equal(result.failure.reason, "open_tasks_differ");
  assert.ok(sent.every(({ method }) => method === "GET"));
});

test("an archived section names the tasks it completed, those below one in it too", async () => {
  gate.clear();
  const input = { id: SECTION.id, name_now: SECTION.name, open_tasks: 2 };
  gate.allow(archiveWholeSection, input, SESSION);
  const { run } = standIn(({ path }) =>
    ok(
      path === "/api/v1/tasks"
        ? {
            next_cursor: null,
            results: [
              { ...TASK, id: "t1", section_id: SECTION.id },
              { ...TASK, content: "Oat milk", id: "t2", parent_id: "t1" },
              { ...TASK, id: "t3", section_id: "another" },
            ],
          }
        : SECTION
    )
  );
  const result = await run(call(archiveWholeSection, input, fromSession));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.completed_tasks, [
    { content: "Buy Milk", id: "t1" },
    { content: "Oat milk", id: "t2" },
  ]);
});

for (const [number, section, task] of [
  [0, "No open task is in it", "any completed tasks below it"],
  [
    1,
    "The open task in it is completed and stays so when it comes back; whoever made, assigned or has it may be told",
    "the open task and any completed ones below it",
  ],
] as const) {
  test(`${number} open tasks are said in a sentence`, async () => {
    const { run } = standIn(NOTHING);
    const archived = await run(
      call(describeArchiveWholeSection, {
        arguments: { id: "s1", name_now: "Food", open_tasks: number },
      })
    );
    const deleted = await run(
      call(describeDeleteTask, {
        arguments: { id: "t1", sub_tasks: number, task_now: "Buy Milk" },
      })
    );
    assert.ok(archived._tag === "Success" && deleted._tag === "Success");
    assert.equal(
      archived.success.summary,
      `Archive the Todoist section "Food" for everyone in the project. ${section}. As default account (s1)`
    );
    assert.equal(
      deleted.success.summary,
      `Delete the Todoist task "Buy Milk" for good, for everyone who shares it, with ${task}. As default account (t1)`
    );
  });
}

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
  [
    "someone the project is not shared with",
    { email: "jane@example.com", id: "99", name: "Jane Doe" },
  ],
  [
    "another's id",
    { email: "jane@example.com", id: "1234567", name: "Jane Doe" },
  ],
  [
    "someone of that name with another email",
    { email: "jane@example.org", id: "7654321", name: "Jane Doe" },
  ],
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
    'Take the Todoist task "Buy Milk" from whoever has it. Todoist may tell whoever has or made it. As default account (6XGgmFVcrG5RRjVr)'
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
    'Delete the Todoist comment that is only the file "File1.txt" for good, for everyone who sees it. As default account (6XGgmFQrx44wfGHr)'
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
    `Delete the Todoist comment "${"🙂".repeat(28)}…" (202 characters) for good, for everyone who sees it. As default account (6XGgmFQrx44wfGHr)`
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
    `Archive the Todoist project "Launch" for you alone. No project is below it. What comes back comes back alone, below no other. As account "work" (6XGgm6PHrGgMpCFX)`
  );
  assert.equal(
    deleted.success.summary,
    'Delete the Todoist project "Launch" for good, with every section and task, for everyone who shares it. No project is below it. As account "work" (6XGgm6PHrGgMpCFX)'
  );
});

test("a change that names nothing to change is refused, and nothing is sent", async () => {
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

const JANE = { id: "7654321", name: "Jane Doe" };
/** The line of a task given to somebody at that address. */
const givenTo = async (email: string, name = JANE.name) => {
  const result = await standIn(NOTHING).run(
    call(describeAssignTask, {
      arguments: {
        account: "work",
        assignee: { ...JANE, email, name },
        id: TASK.id,
        task_now: TASK.content,
      },
    })
  );
  assert.ok(result._tag === "Success");
  return result.success.summary;
};

test("whom a task is given to is said with what is odd about their address", async () => {
  assert.match(
    await givenTo("jane@ex\u0430mple.com"),
    / to "Jane Doe", "jane@ex\u0430mple\.com" \(CYRILLIC \u0430\)\. Todoist tells them/u
  );
  // A name may have any letters, and an address in full letters is no reason to refuse.
  assert.match(
    await givenTo("jane@ex\u00E4mple.com", "J\u00F6rg"),
    / to "J\u00F6rg", "jane@ex\u00E4mple\.com" \(with \u00E4\)\. /u
  );
  const isShownFor = async (host: string) =>
    await Promise.all(
      Array.from({ length: 120 }, async (_, length) => {
        const line = await givenTo(`${"a".repeat(length + 1)}@${host}`);
        assert.ok(line.length <= 256, line);
        return !line.includes("be refused");
      })
    );
  const known = await isShownFor("example.com");
  assert.ok(known.includes(true) && known.includes(false));
  assert.deepEqual(await isShownFor("ex\u00E4mple.com"), known);
  // With another alphabet the words take their room, and no line leaves them out.
  const cyrillic = await isShownFor("ex\u0430mple.com");
  assert.ok(cyrillic.filter(Boolean).length < known.filter(Boolean).length);
});

/** Functions that refuse a call for what its line would show, which their describe function takes. */
const HELD_TO_LINE = ["todoist::tasks::assign"];

test("a call is said to be refused whatever the person says exactly when its function refuses it", async () => {
  const held = changes.filter(({ id }) => HELD_TO_LINE.includes(id));
  assert.deepEqual(
    [...new Set(held.map(({ id }) => id))].toSorted(),
    HELD_TO_LINE.toSorted()
  );
  const problems = await Promise.all(
    held.map(async (one) => await one.toldOtherwise())
  );
  assert.deepEqual(problems.flat(), []);
  // Of any other nothing is said: the describe function reads only what the function takes.
  const others = changes.filter((one) => !held.includes(one));
  assert.deepEqual(
    await Promise.all(others.map(async (one) => await one.toldOtherwise())),
    others.map(({ id }) => [`${id}: no call was refused, so nothing was tried`])
  );
});
