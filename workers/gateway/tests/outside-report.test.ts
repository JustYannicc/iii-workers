import assert from "node:assert/strict";

import { test } from "vitest";

import { outsideReport } from "../src/team/outside-report.ts";
import type { OutsideWord } from "../src/team/writer-signals.ts";

const recorded = () => {
  const told: (OutsideWord | undefined)[] = [];
  const report = outsideReport((what) => {
    told.push(what);
  });
  return { told, report };
};

test("what is away is passed on at once, and so is its return", () => {
  const { told, report } = recorded();
  report.route("office_route");
  report.finished("starting");
  report.route("address_check");
  report.route("passed");
  report.vault(false);
  report.finished(undefined);
  assert.deepEqual(told, ["office_route", "address_check", undefined]);
});

test("a slow page counts as away only when the rest of the pool is in order", () => {
  const { told, report } = recorded();
  report.route("slow");
  assert.deepEqual(told, []);
  report.finished(undefined);
  assert.deepEqual(told, ["address_check"]);
  report.route("slow");
  report.finished("starting");
  assert.deepEqual(told, ["address_check", undefined]);
});

test("the store stays named until the vault's own check says otherwise", () => {
  const { told, report } = recorded();
  report.vault(true);
  // The next check, and requests beside it, find the route open first.
  report.route("passed");
  report.route("slow");
  report.vault(true);
  report.finished("starting");
  assert.deepEqual(told, ["secret_store", "secret_store"]);
  report.route("passed");
  report.vault(false);
  assert.deepEqual(told.slice(2), [undefined]);
});

test("a route that goes away while the store is away is named instead, and the store again after it", () => {
  const { told, report } = recorded();
  report.vault(true);
  report.route("checking");
  report.route("office_route");
  report.route("passed");
  report.vault(true);
  assert.deepEqual(told, [
    "secret_store",
    "checking",
    "office_route",
    undefined,
    "secret_store",
  ]);
});

test("a route that fails for a reason of the pool's own takes the store's name back", () => {
  const { told, report } = recorded();
  report.vault(true);
  report.route(undefined);
  report.finished("starting");
  assert.deepEqual(told, ["secret_store", undefined]);
});

test("trouble with the usage records stays named while the status says so", () => {
  const { told, report } = recorded();
  report.usage(undefined);
  report.vault(true);
  report.usage("usage_record");
  // A request that was already in finds the route away, or its page slow.
  report.route("office_route");
  report.finished("ledger_unavailable");
  report.route("slow");
  report.finished("ledger_unavailable");
  assert.deepEqual(told, [
    "secret_store",
    "usage_record",
    "office_route",
    "usage_record",
    "usage_record",
  ]);
  report.usage(undefined);
  report.usage(undefined);
  assert.deepEqual(told.slice(5), [undefined]);
  // Now the checks that come after the records have the word again.
  report.route("office_route");
  report.finished("starting");
  assert.deepEqual(told.slice(6), ["office_route"]);
});
