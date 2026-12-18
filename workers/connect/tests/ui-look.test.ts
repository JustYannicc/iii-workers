// How the Connections page draws a row, from what suitesOf hands it: a suite's status by what it
// waits for first, the tabs it is under, and a worker named by its service.
import assert from "node:assert/strict";

import { test } from "vitest";

import { sample } from "../ui/fixtures/sample.ts";
import {
  accountLook,
  needsAttention,
  suiteLook,
  suitesUnder,
  workerName,
} from "../ui/src/look.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { SuiteRow } from "../ui/src/suites.ts";

const suites = suitesOf(sample.services, sample.accounts, sample.clients);
const suite = (id: string): SuiteRow => {
  const found = suites.find((each) => each.id === id);
  assert.ok(found, `the sample has ${id}`);
  return found;
};

const googleAccount = (name: string) => {
  const found = suite("google").accounts.find((row) => row.account === name);
  assert.ok(found, `google has ${name}`);
  return found;
};

test("a suite shows what it waits for before how its accounts are", () => {
  assert.deepEqual(suiteLook(suite("zendesk")), {
    label: "Needs an app",
    status: "error",
  });
  assert.deepEqual(suiteLook(suite("google")), {
    label: "Needs sign-in",
    status: "error",
  });
  assert.deepEqual(suiteLook(suite("todoist")), { status: "connected" });
  assert.deepEqual(suiteLook(suite("notes")), { status: "disconnected" });
  assert.deepEqual(
    suiteLook({ ...suite("zendesk"), notYet: "It waits for its API." }),
    { label: "Not connectable yet", status: "disconnected" }
  );
});

test("an account needing the person says so; one that works is connected", () => {
  assert.deepEqual(accountLook(googleAccount("main")), { status: "connected" });
  assert.deepEqual(accountLook(googleAccount("work")), {
    label: "Needs sign-in",
    status: "error",
  });
});

test("tabs hold the connected suites and the ones that can be connected now", () => {
  const ids = (tab: Parameters<typeof suitesUnder>[1]) =>
    suitesUnder(suites, tab).map((each) => each.id);
  assert.deepEqual(ids("connected"), ["google", "todoist"]);
  assert.deepEqual(ids("available"), ["notes", "zendesk"]);
  assert.equal(ids("all").length, suites.length);
  const waiting = { ...suite("notes"), notYet: "Not yet." };
  assert.deepEqual(suitesUnder([waiting], "available"), []);
  assert.equal(needsAttention(waiting), false);
  assert.equal(needsAttention(suite("zendesk")), true);
});

test("a worker is named by its service, else by its own name", () => {
  assert.equal(workerName("google-drive"), "Google Drive");
  assert.equal(workerName("web-sessions"), "web-sessions");
});
