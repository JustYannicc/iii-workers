// Work logged with a plain-text comment, and mentions written in Jira's own markup.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { addWorklog, createComment, listWorklogs } from "../src/contracts.ts";
import { textToAdf } from "../src/rich-text.ts";
import { ok, worker } from "./worker.ts";

test("time is logged with its comment as text and listed back", async () => {
  const { approved, jira, run, sent } = worker();
  const added = ok(
    await approved(addWorklog, {
      names: { issue: "Fix the roof" },
      comment: "Fixed the gutter.",
      key: "PROJ-1",
      started: "2026-12-08T09:00:00+01:00",
      time_spent: "1h 30m",
    })
  );
  assert.deepEqual(added, {
    author: { account_id: "u-1", name: "Ada Example" },
    comment: "Fixed the gutter.",
    id: added.id,
    started: "2026-12-08T08:00:00.000+0000",
    time_spent: "1h 30m",
    time_spent_seconds: 5400,
  });
  // Jira takes the start with milliseconds and an offset without a colon.
  assert.deepEqual(jira.more.started, ["2026-12-08T08:00:00.000+0000"]);
  assert.deepEqual(sent.at(-1)?.query, { adjustEstimate: "auto" });
  const listed = ok(await run(call(listWorklogs, { key: "PROJ-1" })));
  assert.deepEqual(listed, { next_start_at: null, worklogs: [added] });
});

test("a worklog without a start starts now, and leave keeps the estimate", async () => {
  const { approved, jira, sent } = worker();
  ok(
    await approved(addWorklog, {
      names: { issue: "Fix the roof" },
      adjust_estimate: "leave",
      key: "PROJ-1",
      time_spent: "2d",
    })
  );
  assert.deepEqual(sent.at(-1)?.query, { adjustEstimate: "leave" });
  const [started] = jira.more.started;
  assert.ok(started !== undefined);
  assert.ok(
    Math.abs(Date.parse(started.replace("+0000", "Z")) - Date.now()) < 60_000
  );
});

test("a start or a time spent that is not one is refused before sending", async () => {
  const { run, sent } = worker();
  const results = await Promise.all(
    [
      { key: "PROJ-1", started: "2026-13-45T09:00:00Z", time_spent: "1h" },
      { key: "PROJ-1", time_spent: "an hour" },
    ].map(async (input) => await run(call(addWorklog, input)))
  );
  assert.deepEqual(
    results.map((result) => result._tag),
    ["Failure", "Failure"]
  );
  assert.deepEqual(
    sent.filter((each) => each.path.endsWith("/worklog")),
    []
  );
});

test("[~accountid:…] in text becomes a mention, read back as Jira shows it", async () => {
  assert.deepEqual(textToAdf("Thanks [~accountid:u-2], see\n\nnext").content, [
    {
      content: [
        { text: "Thanks ", type: "text" },
        { attrs: { id: "u-2" }, type: "mention" },
        { text: ", see", type: "text" },
      ],
      type: "paragraph",
    },
    { content: [{ text: "next", type: "text" }], type: "paragraph" },
  ]);
  const { approved, jira } = worker();
  ok(
    await approved(createComment, {
      names: {
        issue: "Fix the roof",
        people: ["Bentley Cook"],
        seenBy: "everyone who sees the issue",
      },
      key: "PROJ-1",
      text: "[~accountid:u-2] look",
    })
  );
  const stored = jira.issues.get("PROJ-1")?.comments.at(-1)?.body;
  assert.match(
    JSON.stringify(stored),
    /"type":"mention","attrs":\{"id":"u-2"\}|"attrs":\{"id":"u-2"\},"type":"mention"/u
  );
});
