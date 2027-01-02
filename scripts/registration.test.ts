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

const expectedFor = async (name: string) =>
  await expectedRegistrations(name, path.resolve("workers", name));

test("three stable samples without a changes poll or reset cannot pass", async () => {
  const name = "sample-service";
  const expected = await expectedFor(name);
  const poll = "sample-service::on-item-changed::poll";
  for (const absent of [poll, `${poll}::reset`]) {
    const check = registrationCheck(name, expected);
    const listing = {
      functions: expected
        .filter((id) => id !== absent)
        .map((id) => ({ function_id: id, worker_name: name })),
    };
    check(listing);
    check(listing);
    assert.deepEqual(check(listing), { missing: [absent], ready: false });
  }
});

test("only the primary event of a shared poll has poll functions", async () => {
  const ids = await expectedFor("youtube");
  assert.ok(ids.includes("youtube::on-upload::poll"));
  assert.ok(!ids.includes("youtube::on-live::poll"));
});

test("generated sweeps and model settings are required, conditional maintenance is not", async () => {
  const gmail = await expectedFor("gmail");
  const greeter = await expectedFor("greeter");
  const messages = await expectedFor("messages");
  const ledger = await expectedFor("ledger");
  assert.ok(gmail.includes("gmail::workflow::sweep"));
  assert.ok(greeter.includes("greeter::settings-models"));
  assert.ok(messages.includes("messages::attachments::sweep"));
  assert.ok(!ledger.includes("ledger::maintain"));
});

test("Watch registers settings and sampling only when monitoring is configured", async () => {
  const dir = path.resolve("workers/watch");
  const basic = await expectedRegistrations("watch", dir, {});
  const monitoring = await expectedRegistrations("watch", dir, {
    POOL_WATCH_CONFIG_FILE: "monitor.json",
  });
  assert.ok(basic.includes("watch::connections"));
  assert.ok(basic.includes("watch::runway"));
  for (const hook of [
    "watch::on-config-change",
    "watch::settings-content",
    "watch::settings-status",
    "watch::sample",
  ]) {
    assert.ok(!basic.includes(hook), hook);
    assert.ok(monitoring.includes(hook), hook);
  }
});

test("Gateway registers the console port's checks only when started for a console", async () => {
  const dir = path.resolve("workers/gateway");
  const ordinary = await expectedRegistrations("gateway", dir, {});
  const managed = await expectedRegistrations("gateway", dir, {
    GATEWAY_MANAGED_CONSOLE: "1",
  });
  const checks = [
    "gateway::console::admit",
    "gateway::console::observe",
    "gateway::console::register",
  ];
  assert.deepEqual(
    managed.filter((id) => !ordinary.includes(id)),
    checks
  );
});

test("Connect takes a choice of the tools only where agents may sign in", async () => {
  const dir = path.resolve("workers/connect");
  const ordinary = await expectedRegistrations("connect", dir, {});
  const agents = await expectedRegistrations("connect", dir, {
    CONNECT_AGENT_SIGN_IN: "1",
  });
  assert.deepEqual(agents.filter((id) => !ordinary.includes(id)).toSorted(), [
    "connect::accounts::agents-way",
    "connect::accounts::agents-way-seen",
  ]);
});
