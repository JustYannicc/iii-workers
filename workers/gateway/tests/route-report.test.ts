import assert from "node:assert/strict";

import type { RouteAway } from "iii-effect-adapters/pool-egress";
import { test } from "vitest";

import { routeReport } from "../src/team/route-report.ts";

const recorded = () => {
  const told: (RouteAway | "checking" | undefined)[] = [];
  const report = routeReport((what) => {
    told.push(what);
  });
  return { told, report };
};

test("what is away is passed on at once, and so is its return", () => {
  const { told, report } = recorded();
  report.checked("office_route");
  report.finished("starting");
  report.checked("address_check");
  report.checked(undefined);
  report.finished(undefined);
  assert.deepEqual(told, ["office_route", "address_check", undefined]);
});

test("a slow page counts as away only when the rest of the pool is in order", () => {
  const { told, report } = recorded();
  report.checked("slow");
  assert.deepEqual(told, []);
  report.finished(undefined);
  assert.deepEqual(told, ["address_check"]);
  report.checked("slow");
  report.finished("starting");
  assert.deepEqual(told, ["address_check", undefined]);
});
