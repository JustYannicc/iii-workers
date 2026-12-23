// Where a suite's sign-in opens (here.ts): in iii's browser where connect says it can, else in a tab
// of the person's own. What the row draws of it is page-dom's one-flow.test.ts and private-tab.test.ts.
import assert from "node:assert/strict";

import { test } from "vitest";

import { sample } from "../ui/fixtures/sample.ts";
import { afterClick, goesHere, inBrowserOf, opensTab } from "../ui/src/here.ts";
import type { Readiness } from "../ui/src/here.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { SuiteRow } from "../ui/src/suites.ts";

const suite = (id: string): SuiteRow => {
  const found = suitesOf(sample.services, sample.accounts, sample.clients).find(
    (each) => each.id === id
  );
  assert.ok(found, `the sample has ${id}`);
  return found;
};

/** A suite with nobody connected yet. */
const fresh = (id: string): SuiteRow => ({ ...suite(id), accounts: [] });

const READY: Readiness = new Map([["todoist", { ready: true }]]);
const NOT_READY: Readiness = new Map([["todoist", { ready: false }]]);

test("a sign-in goes to iii's browser only where connect says it can, in a private tab too", () => {
  const row = fresh("todoist");
  for (const way of ["here", "private"] as const) {
    assert.equal(goesHere(READY, row, row.connect, way), true);
    for (const readiness of [NOT_READY, new Map()]) {
      assert.equal(goesHere(readiness, row, row.connect, way), false);
    }
  }
});

test("signing an account in again goes there too; a key's row never does", () => {
  const google = suite("google");
  const [account] = google.accounts;
  assert.ok(account?.again);
  const ready: Readiness = new Map([["google", { ready: true }]]);
  assert.equal(opensTab(ready, google, account.again), false);
  assert.equal(goesHere(ready, google, account.again, "private"), true);
  const notes = suite("notes");
  assert.equal(notes.takes, "key");
  assert.equal(
    goesHere(
      new Map([["notes", { ready: true }]]),
      notes,
      notes.connect,
      "here"
    ),
    false
  );
});

test("every click asks for iii's browser but a new tab's; only a sign-in there opens no tab", () => {
  assert.deepEqual(inBrowserOf("here"), { private: false });
  assert.deepEqual(inBrowserOf("private"), { private: true });
  assert.equal(inBrowserOf("tab"), undefined);
  const row = fresh("todoist");
  assert.equal(opensTab(READY, row, row.connect), false);
  assert.equal(opensTab(READY, row, row.connect, "private"), false);
  assert.equal(opensTab(READY, row, row.connect, "tab"), true);
  assert.equal(
    opensTab(new Map(), row, row.connect),
    true,
    "before connect answered"
  );
});

test("the page remembers each suite's last click only while it went there", () => {
  const row = fresh("todoist");
  const once = afterClick({}, row, row.connect);
  assert.deepEqual(once, { todoist: row.connect });
  assert.deepEqual(afterClick(once, row, undefined), {});
});
