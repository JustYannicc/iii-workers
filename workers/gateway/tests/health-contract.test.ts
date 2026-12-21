import assert from "node:assert/strict";

import { status as shared } from "health-contract/status";
import { test } from "vitest";
import { status } from "watch/contracts";
import { StatusView } from "watch/report";

import { teamHealth } from "../src/team/panels-contract.ts";

test("Watch and the Gateway Health panel use the very same view", () => {
  assert.equal(status, shared);
  assert.equal(status.output, StatusView);
  assert.equal(teamHealth.output, StatusView);
});
