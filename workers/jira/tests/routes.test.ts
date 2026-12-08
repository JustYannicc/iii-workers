// What Atlassian's OAuth API does not offer: each function fails with NotOffered, naming why and
// the planned route, sends nothing to Jira, and puts the capability on its wide event.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call, waitFor } from "iii-effect";

import {
  downloadAttachment,
  exportIssues,
  getReport,
  listNotifications,
  listRules,
  NotOffered,
  redactIssue,
  runRule,
  setBoardColumns,
  setLanguage,
  setRuleEnabled,
  subscribeFilter,
} from "../src/contracts.ts";
import { worker } from "./worker.ts";

// Each case: the function's id, a call of it, and what its route names.
const cases = [
  [
    downloadAttachment.id,
    Effect.asVoid(call(downloadAttachment, { id: "10" })),
    /pull request 20/u,
  ],
  [
    exportIssues.id,
    Effect.asVoid(call(exportIssues, { format: "csv", jql: "project = PROJ" })),
    /browser worker/u,
  ],
  [
    redactIssue.id,
    Effect.asVoid(
      call(redactIssue, {
        field: "description",
        key: "PROJ-1",
        passage: "hunter2",
      })
    ),
    /API token/u,
  ],
  [
    getReport.id,
    Effect.asVoid(call(getReport, { board: 1, report: "velocity" })),
    /browser worker/u,
  ],
  [
    setBoardColumns.id,
    Effect.asVoid(
      call(setBoardColumns, {
        board: 1,
        columns: [{ name: "Doing", statuses: ["In Progress"] }],
      })
    ),
    /browser worker/u,
  ],
  [
    subscribeFilter.id,
    Effect.asVoid(
      call(subscribeFilter, {
        filter: "10000",
        schedule: "every Monday at 08:00",
      })
    ),
    /browser worker/u,
  ],
  [
    listNotifications.id,
    Effect.asVoid(call(listNotifications, {})),
    /browser worker/u,
  ],
  [
    setLanguage.id,
    Effect.asVoid(call(setLanguage, { locale: "de_DE" })),
    /API token/u,
  ],
  [listRules.id, Effect.asVoid(call(listRules, {})), /Automation REST API/u],
  [
    runRule.id,
    Effect.asVoid(call(runRule, { issues: ["PROJ-1"], rule: "r-1" })),
    /Automation REST API/u,
  ],
  [
    setRuleEnabled.id,
    Effect.asVoid(call(setRuleEnabled, { enabled: false, rule: "r-1" })),
    /Automation REST API/u,
  ],
] as const;

for (const [id, calling, route] of cases) {
  // oxlint-disable-next-line no-await-in-loop -- one test per function, each named for it
  await test(`${id} fails with NotOffered naming its route`, async () => {
    const { events, run, sent } = worker();
    const result = await run(calling);
    assert.equal(result._tag, "Failure");
    const failure = result._tag === "Failure" ? result.failure : undefined;
    assert.ok(failure instanceof NotOffered, String(failure));
    assert.match(failure.route, route);
    assert.notEqual(failure.reason, "");
    assert.deepEqual(sent, []);
    await Effect.runPromise(
      waitFor(
        "the refusal's wide event",
        () => events.some((event) => event.action === id),
        { seen: () => events.map((event) => event.action) }
      )
    );
    const event = events.find((each) => each.action === id);
    assert.equal(event?.not_offered, failure.capability);
  });
}

await test("a route's reads are readOnly and its writes are not", () => {
  for (const read of [
    downloadAttachment,
    exportIssues,
    getReport,
    listNotifications,
    listRules,
  ]) {
    assert.equal(read.readOnly, true, read.id);
  }
  for (const write of [
    redactIssue,
    setBoardColumns,
    subscribeFilter,
    setLanguage,
    runRule,
    setRuleEnabled,
  ]) {
    assert.equal(write.readOnly, undefined, write.id);
  }
});
