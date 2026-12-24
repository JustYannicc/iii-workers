// What an app is said to be, from an engine's lists.
import assert from "node:assert/strict";

import { test } from "vitest";

import { describe, summarise } from "../src/describe.ts";
import { indexOf, printOf } from "../src/lookup.ts";
import { summaryOf } from "../src/shapes.ts";
import { NOW, snapshot } from "./snapshot.ts";

const index = indexOf(snapshot);
const known = (app: string) => {
  const described = describe(index, app);
  assert.ok(described, `${app} is an app`);
  return described;
};

test("every worker is an app but connections that offer nothing, and iii's own are marked", () => {
  assert.deepEqual(
    summarise(index).map(({ app, kind, part_of_iii }) => [
      app,
      kind,
      part_of_iii,
    ]),
    [
      ["guestbook", "app", false],
      ["briefing", "automation", false],
      ["expenses", "app", false],
      ["door", "app", false],
      ["cron", "app", true],
      ["iii-telemetry", "app", true],
    ]
  );
});

test("an app's tools leave out events, plumbing and what only its page calls", () => {
  const { events, settings_id, tools } = known("guestbook");
  assert.deepEqual(
    tools.map(({ acts, only_reads, title }) => [title, only_reads, acts]),
    [
      ["Greet", true, undefined],
      ["Compose", false, "nobody_else"],
    ]
  );
  assert.equal(settings_id, "default-guestbook");
  // Two observers of one app are one reaction; a browser tab's is none.
  assert.deepEqual(events, [
    {
      description: "Called by guestbook each time it greets someone.",
      function_id: "guestbook::on-greeted",
      reacting: [{ app: "expenses", title: "Expenses" }],
      title: "Guestbook greeted",
    },
  ]);
});

test("what starts an app: another app's event, there or not", () => {
  assert.deepEqual(
    known("expenses").starts.events.map(({ from, installed, title }) => [
      title,
      from.title,
      installed,
    ]),
    [
      ["Guestbook greeted", "Guestbook", true],
      ["Forms sent", "Forms", false],
    ]
  );
});

test("a web address is what starts an app, not a tool, and the skill says what it does", () => {
  const door = known("door");
  assert.deepEqual(door.starts.web_addresses, [
    {
      function_id: "door::open",
      method: "POST",
      path: "/door/:who",
      what: "Answers the door (POST /door/:who).",
    },
  ]);
  assert.deepEqual(door.tools, []);
  assert.equal(door.description, "Use it to answer the door.");
});

test("a schedule runs on its job's own clock, and a flow's net is no schedule", () => {
  const { schedules } = known("briefing").starts;
  assert.deepEqual(schedules, [
    {
      function_id: "briefing::morning",
      // 06:30 in Chicago the next morning.
      next_at: Date.UTC(2026, 11, 25, 12, 30),
      what: "Starts the morning briefing.",
      when: "Every day at 06:30 (Chicago time)",
    },
  ]);
});

test("the cron worker's list adds a saved schedule's name, zone and pause", () => {
  const saved = {
    enabled: true,
    expression: "0 0 9 * * MON-FRI",
    name: "Morning hello",
    next_at: NOW + 5000,
    origin: "saved",
    target: { function_id: "guestbook::greet" },
    timezone: "Europe/Lisbon",
  };
  const listed = indexOf({
    ...snapshot,
    schedules: [saved, { ...saved, enabled: false }, { target: null }],
  });
  const starts = describe(listed, "guestbook")?.starts.schedules;
  assert.deepEqual(
    starts?.map(({ name, next_at, paused, when }) => [
      name,
      when,
      next_at,
      paused,
    ]),
    [
      [
        "Morning hello",
        "Monday to Friday at 09:00 (Lisbon time)",
        NOW + 5000,
        undefined,
      ],
      [
        "Morning hello",
        "Monday to Friday at 09:00 (Lisbon time)",
        undefined,
        true,
      ],
    ]
  );
});

test("an app outside the default namespace keeps its functions apart", () => {
  const index2 = indexOf({
    ...snapshot,
    functions: [
      ...snapshot.functions,
      {
        function_id: "guestbook::greet",
        namespace: "lab",
        worker_name: "guestbook",
      },
    ],
    workers: [...snapshot.workers, { name: "guestbook", namespace: "lab" }],
  });
  assert.equal(describe(index2, "lab/guestbook")?.tools.length, 1);
  assert.equal(describe(index2, "lab/guestbook")?.title, "Guestbook");
  assert.equal(describe(index2, "guestbook")?.tools.length, 2);
});

test("an app that is not on the engine is none", () => {
  assert.equal(describe(index, "forms"), undefined);
});

test("the list counts what an app's own view holds", () => {
  for (const summary of summarise(index)) {
    assert.deepEqual(summary, summaryOf(known(summary.app)));
  }
});

test("a schedule's next time, a tab and a command line are no change; a new function is", () => {
  const before = {
    ...snapshot,
    schedules: [{ next_at: NOW, target: { function_id: "guestbook::greet" } }],
  };
  const print = printOf(indexOf(before));
  const passing = {
    ...before,
    functions: [
      ...before.functions,
      { function_id: "iii::ade::other", worker_name: "browser:2" },
    ],
    schedules: before.schedules.map((each) => ({ ...each, next_at: NOW + 1 })),
    workers: [...before.workers, { name: "browser:2" }, { name: "iii-call-8" }],
  };
  assert.equal(printOf(indexOf(passing)), print);
  const grown = {
    ...before,
    functions: [
      ...before.functions,
      { function_id: "door::close", worker_name: "door" },
    ],
  };
  assert.notEqual(printOf(indexOf(grown)), print);
});
