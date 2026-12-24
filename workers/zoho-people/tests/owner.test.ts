// Whose a time log is, read before one is changed: another person's, and one whose owner Zoho does
// not say, send no change.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { Effect } from "effect";
import { call, serve } from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";

import {
  NotTheirTime,
  ServiceRefused,
  deleteTimeLogs,
  pauseTimer,
  resumeTimer,
  updateTimeLog,
  updateTimeLogFor,
} from "../src/contracts.ts";
import { DETAILS, standIn, timeLogDetails, zoho } from "./stand-in.ts";

const MINE = "900000000000000007";
const THEIRS = "900000000000000009";
const DONE = zoho({
  response: { result: [{ timeLogId: MINE }], status: 0 },
});

/** Every function that changes a time log as the person's own, on one id. */
const changesTo = (id: string) => [
  Effect.asVoid(call(pauseTimer, { time_log_id: id })),
  Effect.asVoid(call(resumeTimer, { time_log_id: id })),
  Effect.asVoid(call(updateTimeLog, { hours: 2, id })),
  Effect.asVoid(call(deleteTimeLogs, { ids: [id] })),
];

const details = (answer: (sent: Sent) => Answer) =>
  standIn((sent) => (sent.path === DETAILS ? answer(sent) : DONE));

const allRefused = async (
  { run, sent }: ReturnType<typeof standIn>,
  why: NotTheirTime["why"]
) => {
  const results = await Promise.all(
    changesTo(THEIRS).map(async (each) => await run(each))
  );
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotTheirTime
    );
    assert.equal(result.failure.why, why);
    assert.equal(result.failure.time_log_id, THEIRS);
  }
  assert.deepEqual(
    sent.map((each) => `${each.method} ${each.path}`),
    results.map(() => `GET ${DETAILS}`)
  );
};

test("a colleague's time log is not paused, resumed, changed or deleted, and the failure does not name them", async () => {
  const zohoPeople = details((sent) =>
    timeLogDetails(sent, "grace@example.com")
  );
  await allRefused(zohoPeople, "somebody_else");
  const refused = await zohoPeople.run(
    call(pauseTimer, { time_log_id: THEIRS })
  );
  assert.ok(refused._tag === "Failure");
  assert.doesNotMatch(JSON.stringify(refused.failure), /grace/u);
});

test("a time log whose owner Zoho does not say is left alone", async () => {
  await allRefused(
    details((sent) => timeLogDetails(sent, undefined)),
    "owner_not_said"
  );
  await allRefused(
    details(() => zoho({ response: { result: [], status: 0 } })),
    "owner_not_said"
  );
  await allRefused(
    details(() => zoho({ response: { message: "Nothing", status: 0 } })),
    "owner_not_said"
  );
  // An answer about another time log says nothing about this one.
  await allRefused(
    details((sent) =>
      timeLogDetails(sent, "ada@example.com", { timelogId: MINE })
    ),
    "owner_not_said"
  );
});

test("a refusal of the look at the time log stops the change", async () => {
  const { run, sent } = details(() =>
    zoho({
      response: {
        errors: [{ code: 9000, message: "Permission denied" }],
        status: 1,
      },
    })
  );
  const results = await Promise.all(
    changesTo(THEIRS).map(async (each) => await run(each))
  );
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof ServiceRefused
    );
    assert.equal(result.failure.code, "9000");
  }
  assert.ok(sent.every((each) => each.path === DETAILS));
});

test("only a time log a timer made is paused or resumed", async () => {
  const { run, sent } = details((request) =>
    timeLogDetails(request, "ada@example.com", { timerLog: false, type: "1" })
  );
  const results = [
    await run(call(pauseTimer, { time_log_id: MINE })),
    await run(call(resumeTimer, { time_log_id: MINE })),
  ];
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotTheirTime
    );
    assert.equal(result.failure.why, "not_a_timer");
  }
  assert.ok(sent.every((each) => each.path === DETAILS));
});

test("the person's own time log is changed", async () => {
  const { run, sent } = details((request) =>
    timeLogDetails(request, "ada@example.com")
  );
  const result = await run(call(updateTimeLog, { hours: 2, id: MINE }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent.at(-1)?.query, {
    dateFormat: "yyyy-MM-dd",
    hours: "2",
    timeLogId: MINE,
    user: "ada@example.com",
  });
});

test("one colleague's time log among the person's own deletes none", async () => {
  const { run, sent } = details((request) =>
    timeLogDetails(
      request,
      request.query?.timelogId === THEIRS
        ? "grace@example.com"
        : "ada@example.com"
    )
  );
  const result = await run(call(deleteTimeLogs, { ids: [MINE, THEIRS] }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotTheirTime
  );
  assert.ok(sent.every((each) => each.path === DETAILS));
});

test("an approved change to one employee's time does not reach another's", async () => {
  const gate = new GateStandIn();
  const { run, sent } = standIn(
    (request) =>
      request.path === DETAILS
        ? timeLogDetails(request, "linus@example.com")
        : DONE,
    { caller: "harness", others: serve(gate.consume) }
  );
  const change = { employee: "grace@example.com", hours: 2, id: THEIRS };
  gate.allow(updateTimeLogFor, change, "s_1");
  const result = await run(
    call(updateTimeLogFor, change, { metadata: { __harness_session: "s_1" } })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotTheirTime
  );
  assert.ok(sent.every((each) => each.path === DETAILS));
});
