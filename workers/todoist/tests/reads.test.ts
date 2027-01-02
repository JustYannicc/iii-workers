// Sections, labels and completed tasks on a test worker, with a stand-in for connect::request:
// what they ask connect for, and what they make of Todoist's answer. No engine and no Todoist.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { withConnect as connectStandIn } from "connect/testing";
import type { Answer } from "connect/testing";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import {
  listCompletedTasks,
  listLabels,
  listSections,
} from "../src/contracts.ts";
import { listLabelsLive, listSectionsLive } from "../src/projects.ts";
import { listCompletedTasksLive } from "../src/tasks.ts";

const withConnect = (answer: Answer) =>
  connectStandIn(
    serve(listSectionsLive, listLabelsLive, listCompletedTasksLive),
    answer
  );

const SECTION = {
  added_at: "2026-11-01T09:00:00Z",
  archived_at: null,
  description: null,
  id: "s1",
  is_archived: false,
  is_collapsed: false,
  is_deleted: false,
  name: "Ideas",
  order_key: null,
  project_id: "p1",
  section_order: 2,
  updated_at: null,
  user_id: "not part of the contract",
};

const LABEL = {
  color: "charcoal",
  id: "l1",
  is_favorite: true,
  name: "waiting",
  order_key: "a0",
};

const DONE = {
  added_at: "2026-12-01T10:00:00Z",
  checked: true,
  completed_at: "2026-12-03T17:12:00Z",
  completed_by_uid: "not part of the contract",
  content: "Send the invoice",
  description: "",
  due: null,
  id: "t9",
  labels: [],
  parent_id: null,
  priority: 2,
  project_id: "p1",
  section_id: "s1",
  updated_at: "2026-12-03T17:12:00Z",
};

test("listing sections of one project asks for that project and keeps the contract's fields", async () => {
  const { run, sent } = withConnect({
    body: { next_cursor: null, results: [SECTION] },
    status: 200,
  });
  const result = await run(
    call(listSections, { account: "work", project_id: "p1" })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/api/v1/sections",
      query: { project_id: "p1" },
      service: "todoist",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    next_cursor: null,
    sections: [
      {
        description: null,
        id: "s1",
        is_archived: false,
        is_collapsed: false,
        name: "Ideas",
        order_key: null,
        project_id: "p1",
        section_order: 2,
      },
    ],
  });
});

test("listing labels passes the cursor on and hands the next one back", async () => {
  const { run, sent } = withConnect({
    body: { next_cursor: "c3", results: [LABEL] },
    status: 200,
  });
  const result = await run(call(listLabels, { cursor: "c2", limit: 100 }));
  assert.deepEqual(sent, [
    {
      method: "GET",
      path: "/api/v1/labels",
      query: { cursor: "c2", limit: "100" },
      service: "todoist",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    labels: [
      { color: "charcoal", id: "l1", is_favorite: true, name: "waiting" },
    ],
    next_cursor: "c3",
  });
});

test("completed tasks are asked for by completion date, with the filter under Todoist's name", async () => {
  const { run, sent } = withConnect({
    body: { items: [DONE], next_cursor: "c2" },
    status: 200,
  });
  const result = await run(
    call(listCompletedTasks, {
      filter: "#Work",
      project_id: "p1",
      since: "2026-12-01T00:00:00Z",
      until: "2026-12-08T00:00:00Z",
    })
  );
  assert.deepEqual(sent, [
    {
      method: "GET",
      path: "/api/v1/tasks/completed/by_completion_date",
      query: {
        filter_query: "#Work",
        project_id: "p1",
        since: "2026-12-01T00:00:00Z",
        until: "2026-12-08T00:00:00Z",
      },
      service: "todoist",
    },
  ]);
  const { completed_by_uid: _dropped, ...task } = DONE;
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    next_cursor: "c2",
    tasks: [{ ...task, url: "https://app.todoist.com/app/task/t9" }],
  });
});

test("the last page of completed tasks, which leaves next_cursor out, ends with null", async () => {
  const { run } = withConnect({ body: {}, status: 200 });
  const result = await run(
    call(listCompletedTasks, {
      since: "2026-12-01T00:00:00Z",
      until: "2026-12-08T00:00:00Z",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { next_cursor: null, tasks: [] });
});

test("a bare day for since or until is refused before anything is sent", async () => {
  const { run, sent } = withConnect({ body: {}, status: 200 });
  const result = await run(
    call(listCompletedTasks, {
      since: "2026-12-01",
      until: "2026-12-08T00:00:00Z",
    })
  );
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

test("exactly the functions that change nothing are read-only, and only those are open to agents", async () => {
  const exported: readonly unknown[] = Object.values(
    await import("../src/contracts.ts")
  );
  const contracts = exported.filter(
    (value): value is { id: string; readOnly?: boolean } =>
      typeof value === "object" &&
      value !== null &&
      "id" in value &&
      typeof value.id === "string" &&
      value.id.startsWith("todoist::") &&
      // An event is called only by this worker; agents observe it, never call it.
      !("private" in value && value.private === true)
  );
  const writes = new Set([
    "todoist::on-account-removed",
    "todoist::comments::create",
    "todoist::comments::create-shared",
    "todoist::comments::delete",
    "todoist::comments::update",
    "todoist::filters::create",
    "todoist::filters::delete",
    "todoist::filters::update",
    "todoist::labels::create",
    "todoist::labels::delete",
    "todoist::labels::update",
    "todoist::projects::archive",
    "todoist::projects::archive-shared",
    "todoist::projects::archive-whole",
    "todoist::projects::create",
    "todoist::projects::delete",
    "todoist::projects::unarchive",
    "todoist::projects::unarchive-shared",
    "todoist::projects::update",
    "todoist::reminders::create",
    "todoist::reminders::delete",
    "todoist::reminders::update",
    "todoist::sections::archive",
    "todoist::sections::archive-whole",
    "todoist::sections::create",
    "todoist::sections::delete",
    "todoist::sections::unarchive",
    "todoist::sections::update",
    "todoist::tasks::unwatch",
    "todoist::tasks::watch",
    "todoist::tasks::watch-look",
    "todoist::tasks::assign",
    "todoist::tasks::close",
    "todoist::tasks::close-shared",
    "todoist::tasks::create",
    "todoist::tasks::delete",
    "todoist::tasks::move",
    "todoist::tasks::move-shared",
    "todoist::tasks::reopen",
    "todoist::tasks::reopen-shared",
    "todoist::tasks::update",
  ]);
  const permissions = await readFile(
    new URL("../iii-permissions.yaml", import.meta.url),
    "utf-8"
  );
  const open = permissions
    .split("\n")
    .flatMap(
      (line) => /^ {2}- (?<id>todoist::\S+)$/u.exec(line)?.groups?.id ?? []
    );
  const reads = contracts.filter((contract) => !writes.has(contract.id));
  assert.equal(contracts.length, 76);
  for (const contract of contracts) {
    assert.equal(
      contract.readOnly === true,
      !writes.has(contract.id),
      contract.id
    );
  }
  assert.deepEqual(
    open.toSorted(),
    reads.map((contract) => contract.id).toSorted()
  );
});
