import assert from "node:assert/strict";

import { test } from "vitest";

import {
  configurationGet,
  configurationSet,
  guardHold,
  guardRelease,
  mcpConfigValidate,
  mcpLoginSignOut,
  mcpLoginStart,
  mcpServersApprove,
} from "../src/callees.ts";
import { registry } from "../src/mcp-server-records.ts";
import {
  accept,
  add,
  list,
  remove,
  server,
  serverWorld,
} from "./mcp-server-world.ts";

test.each([
  [mcpConfigValidate.id, "cant_check"],
  [guardHold.id, "guard_missing"],
  [configurationGet.id, "not_added"],
  [configurationSet.id, "not_added"],
  [mcpServersApprove.id, "not_added"],
  [mcpLoginStart.id, "not_added"],
])("failure at %s leaves neither an entry nor a hold", async (step, reason) => {
  const { client, suggest, run, refused } = serverWorld("on");
  client.state = "needs_login";
  client.fail.add(step);
  const id = await suggest();
  assert.equal(await refused(accept(id)), reason);
  assert.equal(client.held.size, 0);
  assert.equal(client.servers.size, 0);
  assert.deepEqual(client.settings.mcpServers, {});
  const { names } = await run(registry);
  assert.equal(names[server]?.active, undefined);
  const current = await run(list);
  assert.deepEqual(current.manual, []);
  // A proposal ends when its address reaches the settings, even if undone.
  assert.equal(current.proposed?.length ?? 0, client.writes > 0 ? 0 : 1);
});

test.each([guardHold.id, configurationSet.id, mcpServersApprove.id])(
  "a lost answer from %s is reconciled before reporting the outcome",
  async (step) => {
    const { client, refused, run } = serverWorld("on");
    client.lose.add(step);
    const reason = await refused(add());
    if (step === configurationSet.id) {
      // The write and its undo both lost their replies. The hold still needs removal.
      assert.equal(reason, "incomplete");
      assert.ok(client.held.has(server));
      const { manual } = await run(list);
      const row = manual?.[0];
      assert.ok(row?.added_here);
      client.lose.clear();
      await run(remove(row));
    } else {
      assert.equal(
        reason,
        step === guardHold.id ? "guard_missing" : "not_added"
      );
    }
    assert.equal(client.held.size, 0);
    assert.equal(client.servers.size, 0);
    assert.deepEqual(client.settings.mcpServers, {});
  }
);

test.each([mcpLoginSignOut.id, guardRelease.id])(
  "when undo stops at %s the row survives and Remove can finish it",
  async (step) => {
    const { client, refused, row, run, restart } = serverWorld("on");
    client.state = "needs_login";
    client.fail.add(mcpLoginStart.id);
    client.fail.add(step);
    assert.equal(await refused(add()), "incomplete");
    assert.equal(client.servers.has(server), step === mcpLoginSignOut.id);
    assert.ok(client.held.has(server));
    restart();
    client.fail.clear();
    assert.deepEqual(await run(remove(await row())), { removed: true });
    const after = await run(list);
    assert.deepEqual(after.manual, []);
    assert.equal(client.held.size, 0);
  }
);

test("a hold lost before approval blocks the connection", async () => {
  const { client, refused } = serverWorld("on");
  client.onWrite = (world) => {
    world.held.clear();
  };
  assert.equal(await refused(add()), "not_added");
  assert.equal(client.approved.length, 0);
  assert.equal(client.servers.size, 0);
});
