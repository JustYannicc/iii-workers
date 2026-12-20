import assert from "node:assert/strict";
import path from "node:path";

import { test } from "vitest";

import {
  assertAvailable,
  expectedRegistrations,
  registrationCheck,
} from "./registration.ts";

const slot = "auth::get_token";
const own = { function_id: slot, worker_name: "connect" };
const complete = { functions: [own] };

test("Connect must register its stock slot and generated hooks", async () => {
  const ids = await expectedRegistrations(
    "connect",
    path.resolve("workers/connect")
  );
  for (const id of [
    slot,
    "connect::connections",
    "connect::ui-content",
    "connect::on-config-change",
  ]) {
    assert.ok(ids.includes(id), id);
  }
});

test("a previous copy cannot stand in for the bundle", () => {
  assert.throws(() => {
    assertAvailable("connect", { workers: [{ name: "connect" }] });
  }, /already connected/u);
  assertAvailable("connect", { workers: [{ name: "other" }] });
});

test("another worker's registrations and unowned ids never count", () => {
  const check = registrationCheck("connect", [slot]);
  const answer = {
    functions: [{ ...own, worker_name: "other" }, { function_id: slot }],
  };
  assert.deepEqual(check(answer), { missing: [slot], ready: false });
  assert.equal(
    registrationCheck("connect", [])({ functions: [] }).ready,
    false
  );
});

test("a failed read or a late function restarts the three stable samples", () => {
  const check = registrationCheck("connect", [slot]);
  assert.equal(check(complete).ready, false);
  assert.equal(check(complete).ready, false);
  assert.equal(check(null).ready, false);
  assert.equal(check(complete).ready, false);
  const late = { ...own, function_id: "connect::connections" };
  const both = { functions: [own, late] };
  assert.equal(check(both).ready, false);
  assert.equal(check({ functions: [late, own] }).ready, false);
  assert.equal(check(both).ready, true);
});
