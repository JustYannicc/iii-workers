// What Jira only begins: it answers 303 and works on in a task. The function answers that it was
// started, with the task where that can be told, never that it is done.
import assert from "node:assert/strict";

import { TaskFailed } from "atlassian";
import { ServiceRefused } from "connect/service-contract";
import type { Answer } from "connect/testing";
import { Schema } from "effect";
import { test } from "vitest";

import * as jira from "../src/contracts.ts";
import { examples } from "./examples.ts";
import { make, THERE } from "./jira-answers.ts";
import { taking } from "./taking.ts";

const DELETES = taking(jira.apiDeleteProjectAsynchronously);
const { call: input } = examples["api::delete-project-asynchronously"];
const ATLASSIAN =
  "https://api.atlassian.com/ex/jira/c0ffee00-0000-4000-8000-000000000001";
const TASK = "/rest/api/3/task/10641";
const BEGUN = "POST /rest/api/3/project/WEB/delete";
const NOT_AGAIN = "It can take minutes. Do not send it again meanwhile.";
const LOOK = `jira::api::get-task with the taskId 10641 says how it ends. ${NOT_AGAIN}`;

const leadingTo = (location: string): Answer => ({
  body: null,
  headers: { location },
  status: 303,
});
const AT_ATLASSIAN = leadingTo(`${ATLASSIAN}${TASK}`);
const task = (status: string): Schema.Json => ({ id: "10641", status });

interface Case {
  readonly answers: Answer;
  readonly contract?: typeof DELETES;
  readonly tasks?: Readonly<Record<string, Schema.Json>>;
}
const Answered = Schema.Struct({
  finished: Schema.Boolean,
  look: Schema.String,
  started: Schema.Json,
  task_id: Schema.NullOr(Schema.String),
});
const readAnswer = Schema.decodeUnknownSync(Answered);
const having = (...[answer]: Parameters<typeof readAnswer>) => {
  const { finished, look } = readAnswer(answer);
  return [finished, look];
};
const startedOf = (...[answer]: Parameters<typeof readAnswer>) => {
  const { started, task_id } = readAnswer(answer);
  return [started, task_id];
};
const come = async (cases: readonly Case[]) =>
  await make(
    cases.map(({ answers, contract = DELETES, tasks = {} }) => ({
      allowed: true,
      answers,
      contract,
      input,
      there: { ...THERE, ...tasks },
    }))
  );
const answered = async (cases: readonly Case[]) => {
  const all = await come(cases);
  return all.map(({ result, sent }) => {
    assert.ok(result._tag === "Success", JSON.stringify(result));
    return { answer: result.success, sent };
  });
};
const failed = async (cases: readonly Case[]) => {
  const all = await come(cases);
  return all.map(({ result, sent }) => {
    assert.ok(result._tag === "Failure", JSON.stringify(result));
    return { failure: result.failure, sent };
  });
};

test("a task that runs is started and not finished, and is looked at once", async () => {
  const stands = ["ENQUEUED", "RUNNING", "CANCEL_REQUESTED", "COMPLETE"];
  const all = await answered(
    stands.map((status) => ({
      answers: AT_ATLASSIAN,
      tasks: { [TASK]: task(status) },
    }))
  );
  assert.deepEqual(
    all.map(({ answer }) => answer),
    stands.map((status) => ({
      finished: status === "COMPLETE",
      look: status === "COMPLETE" ? "It is complete." : LOOK,
      started: true,
      task: task(status),
      task_id: "10641",
    }))
  );
  for (const { sent } of all) {
    assert.deepEqual(sent.slice(-2), [BEGUN, `GET ${TASK}`]);
  }
});

test("a task that is complete with errors says so", async () => {
  // As in Atlassian's example, and one whose lists of errors are empty.
  const results = [
    {
      errors: {
        errorMessages: ["Option 2 cannot be set on issue MKY-5"],
        errors: {},
        httpStatusCode: { empty: false, present: true },
      },
      modifiedIssues: [10_001],
      unmodifiedIssues: [10_005],
    },
    { errors: { errorMessages: [], errors: {} }, modifiedIssues: [10_001] },
  ];
  // The first has an empty list too, beside one that is not.
  const all = await answered(
    results.map((result) => ({
      answers: AT_ATLASSIAN,
      tasks: { [TASK]: { id: "10641", result, status: "COMPLETE" } },
    }))
  );
  assert.deepEqual(
    all.map(({ answer }) => having(answer)),
    [
      [
        true,
        "It is complete, with errors: task.result lists them, and what was not changed.",
      ],
      [true, "It is complete."],
    ]
  );
});

test("an answer Atlassian does not document is a task only where it says how it stands", async () => {
  const bodies = [{ id: "10000", key: "WEB" }, null, task("RUNNING")];
  const all = await answered(
    bodies.map((body) => ({ answers: { body, status: 200 } }))
  );
  assert.deepEqual(
    all.map(({ answer }) => startedOf(answer)),
    [
      ["likely", null],
      ["likely", null],
      [true, "10641"],
    ]
  );
});

test("a task under no site's path is this call's too", async () => {
  const [begun] = await answered([
    {
      answers: leadingTo(`https://api.atlassian.com${TASK}`),
      tasks: { [TASK]: task("RUNNING") },
    },
  ]);
  assert.deepEqual(startedOf(begun?.answer), [true, "10641"]);
});

test("a task that failed is a failure, which says that part of it may be done", async () => {
  const stands = ["CANCELLED", "DEAD", "FAILED"];
  const all = await failed(
    stands.map((status) => ({
      answers: AT_ATLASSIAN,
      tasks: { [TASK]: task(status) },
    }))
  );
  for (const [at, { failure }] of all.entries()) {
    assert.ok(failure instanceof TaskFailed, String(failure));
    assert.equal(failure.status, stands[at]);
    assert.equal(failure.task_id, "10641");
    assert.match(
      failure.message,
      /Part of it may be done\. jira::api::get-task/u
    );
  }
});

test("a task nobody can read was begun all the same", async () => {
  const [begun] = await answered([
    { answers: leadingTo(`${ATLASSIAN}/rest/api/3/task/77`) },
  ]);
  assert.deepEqual(begun?.answer, {
    finished: false,
    look: `jira::api::get-task with the taskId 77 says how it ends. ${NOT_AGAIN}`,
    started: true,
    task: null,
    task_id: "77",
  });
});

test("where the task stands at the site's own address, that it began is only likely", async () => {
  const [begun] = await answered([
    {
      answers: leadingTo(`https://example.atlassian.net${TASK}`),
      tasks: { [TASK]: task("COMPLETE") },
    },
  ]);
  assert.deepEqual(begun?.answer, {
    finished: false,
    look: `Atlassian answered as it does when it begins such work, and does not say as which task: look whether what was to change has changed. ${NOT_AGAIN}`,
    started: "likely",
    task: null,
    task_id: null,
  });
  assert.equal(begun?.sent.at(-1), BEGUN);
});

test("a redirect that is no word of a task says nothing of a beginning", async () => {
  const all = await failed([
    { answers: leadingTo("https://id.atlassian.com/login") },
    { answers: leadingTo(`${ATLASSIAN}/rest/api/3/project/WEB`) },
    // Tasks of another site and of another product, with the number of one that is there.
    ...["jira/c0ffee00-0000-4000-8000-000000000002", "confluence/x"].map(
      (root) => ({
        answers: leadingTo(`https://api.atlassian.com/ex/${root}${TASK}`),
        tasks: { [TASK]: task("COMPLETE") },
      })
    ),
    // One that Atlassian does not document to begin a task.
    { answers: AT_ATLASSIAN, contract: taking(jira.apiDeleteProject) },
    // Only 303 is Atlassian's word for a beginning.
    { answers: { ...AT_ATLASSIAN, status: 302 } },
  ]);
  const refused = all.map(({ failure }) => {
    assert.ok(failure instanceof ServiceRefused, String(failure));
    return failure.status;
  });
  assert.deepEqual(refused, [303, 303, 303, 303, 303, 302]);
});

test("what Jira refuses stays a refusal", async () => {
  const [refused] = await failed([
    { answers: { body: { errorMessages: ["No"] }, status: 400 } },
  ]);
  assert.ok(refused?.failure instanceof ServiceRefused);
  assert.equal(refused.failure.status, 400);
  assert.equal(refused.sent.at(-1), BEGUN);
});
