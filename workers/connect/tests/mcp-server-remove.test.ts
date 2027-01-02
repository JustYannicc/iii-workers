import assert from "node:assert/strict";

import { test } from "vitest";

import {
  configurationSet,
  guardRelease,
  mcpLoginSignOut,
} from "../src/callees.ts";
import {
  add,
  address,
  list,
  remove,
  server,
  serverWorld,
} from "./mcp-server-world.ts";

test("remove signs out before deleting settings, confirms absence, and releases last", async () => {
  const { run, client, row, restart, refused } = serverWorld("public_only");
  client.privateAddresses = "refuse";
  await run(add());
  const shown = await row();
  client.privateAddresses = "allow";
  client.calls.length = 0;
  client.fail.add(guardRelease.id);
  client.onWrite = (world) => {
    assert.equal(world.held.has(server), true);
  };
  assert.equal(await refused(remove(shown)), "incomplete");
  const writes = [mcpLoginSignOut.id, configurationSet.id, guardRelease.id];
  assert.deepEqual(
    client.calls.filter((id) => writes.includes(id)),
    writes
  );
  assert.deepEqual(client.settings.mcpServers, {});
  assert.equal(client.held.has(server), true);
  restart();
  client.fail.clear();
  const left = await row();
  assert.equal(left.state, "not_listed");
  assert.deepEqual(await run(remove(left)), { removed: true });
  assert.deepEqual(await run(remove(left)), { removed: true });
  assert.equal(client.held.size, 0);
  const after = await run(list);
  assert.deepEqual(after.manual, []);
});

test("a stop after sign-out leaves removal repeatable even with the original revision", async () => {
  const { run, client, row, refused } = serverWorld("on");
  await run(add());
  const shown = await row();
  client.fail.add(configurationSet.id);
  assert.equal(await refused(remove(shown)), "incomplete");
  assert.equal(client.held.has(server), true);
  client.fail.clear();
  assert.deepEqual(await run(remove(shown)), { removed: true });
});

test("a changed revision or a replacement with the same URL cannot be removed", async () => {
  const { run, client, row, refused } = serverWorld("on");
  await run(add());
  const shown = await row();
  assert.equal(
    await refused(remove({ ...shown, revision: "a".repeat(64) })),
    "changed"
  );
  client.settings.mcpServers[server] = { type: "http", url: address };
  assert.equal(await refused(remove(shown)), "changed");
  assert.equal(client.calls.includes(mcpLoginSignOut.id), false);
  assert.equal(client.writes, 1);
  assert.equal(client.held.has(server), true);
});

test("an entry added elsewhere is never signed out or removed", async () => {
  const { run, client, refused } = serverWorld();
  client.servers.set(server, {
    name: server,
    target: address,
    transport: "http",
    state: "ready",
    auth: "none",
    manual: true,
    approved: true,
    fingerprint: "a".repeat(64),
  });
  const { manual } = await run(list);
  const shown = manual?.[0];
  assert.ok(shown);
  assert.equal(shown.added_here, undefined);
  assert.equal(await refused(remove(shown)), "changed");
  assert.equal(client.writes, 0);
  assert.equal(client.calls.includes(mcpLoginSignOut.id), false);
});

test.each([true, false])(
  "long hosts with the same short name get different numbers (first removed: %s)",
  async (removed) => {
    const { run, row, restart } = serverWorld("on");
    const a = "https://first-long-subdomain.company.com/mcp";
    const b = "https://other-long-subdomain.company.com/mcp";
    const first = await run(add(a));
    assert.equal(first.server, "company-com-1");
    const original = await row();
    if (removed) {
      await run(remove(original));
    }
    restart();
    const second = await run(add(b));
    assert.equal(second.server, "company-com-2");
    if (!removed) {
      await run(remove(original));
    }
    restart();
    const again = await run(add(a));
    assert.equal(again.server, first.server);
  }
);

test("a different host cannot reuse a name after removal and restart", async () => {
  const { run, row, restart } = serverWorld("on");
  const first = await run(add());
  assert.equal(first.server, server);
  await run(remove(await row()));
  restart();
  const other = await run(add("https://api.example.com/mcp"));
  assert.equal(other.server, "example-com-2");
  const again = await run(add());
  assert.equal(again.server, server);
  const second = await run(add(`${address}/other`));
  assert.equal(second.server, "example-com-3");
});

test("a hold without a local record still blocks the name", async () => {
  const { client, refused } = serverWorld("on");
  client.held.add(server);
  assert.equal(await refused(add()), "name_taken");
  assert.equal(client.writes, 0);
});

test("a stale Remove cannot take away a later addition at the same address", async () => {
  const { run, row, refused } = serverWorld("on");
  await run(add());
  const first = await row();
  await run(remove(first));
  await run(add());
  const current = await row();
  assert.notEqual(current.revision, first.revision);
  assert.equal(await refused(remove(first)), "changed");
});
