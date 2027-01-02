import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { test } from "vitest";

import { accountAttemptLive } from "../src/attempts.ts";
import {
  configurationSet,
  guardHold,
  guardRelease,
  mcpConfigValidate,
  mcpLoginSignOut,
  mcpLoginStart,
  mcpServersApprove,
  mcpServersList,
} from "../src/callees.ts";
import { endedAtMcpClient } from "../src/mcp-way-back.ts";
import {
  accept,
  add,
  address,
  list,
  propose,
  remove,
  server,
  serverWorld,
} from "./mcp-server-world.ts";

const other = {
  type: "http",
  url: "https://other.example.com",
  extra: [1, null, { foo: true }],
};
const refs = { api: "secret://EXAMPLE", nested: { a: "first", b: "last" } };

test("one press validates exactly what is saved and approved, then starts a bound sign-in", async () => {
  const { suggest, client, row, run } = serverWorld("on");
  client.state = "needs_login";
  client.settings = { future: refs, mcpServers: { other } };
  const result = await run(accept(await suggest()));
  assert.equal(result.next, "sign_in");
  assert.equal(result.server, server);
  const writes = [
    mcpConfigValidate.id,
    guardHold.id,
    configurationSet.id,
    mcpServersApprove.id,
    mcpLoginStart.id,
  ];
  assert.deepEqual(
    client.calls.filter((id) => writes.includes(id)),
    writes
  );
  assert.deepEqual(client.validated, [
    { [server]: client.settings.mcpServers[server] },
  ]);
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ url: address }))
    .digest("hex");
  assert.deepEqual(client.approved, [{ server, fingerprint }]);
  assert.deepEqual(client.session, {
    manual_server: server,
    manual_fingerprint: fingerprint,
    return_to: `http://127.0.0.1:3111/connect/callback?attempt=${result.attempt}`,
  });
  const shown = await row();
  assert.equal(shown.host, "mcp.example.com");
  assert.equal(shown.asks_every_time, true);
  assert.equal(shown.approved, true);
  assert.ok(shown.actions.includes("sign_in"));
  const entry = client.servers.get(server);
  assert.ok(entry);
  client.servers.set(server, { ...entry, state: "ready" });
  await run(endedAtMcpClient(result.attempt, "connected"));
  const attempt = await run(
    accountAttemptLive.handler({ attempt: result.attempt })
  );
  assert.equal(attempt.state, "done");
  assert.equal(JSON.stringify(client.settings.future), JSON.stringify(refs));
  assert.equal(
    JSON.stringify(client.settings.mcpServers.other),
    JSON.stringify(other)
  );
});

test.each([
  ["ready", "none"],
  ["auth_failed", "needs_key"],
])("a %s server starts no browser sign-in", async (state, next) => {
  const { run, client } = serverWorld("on");
  client.state = state;
  assert.deepEqual(await run(add()), { server, next });
  assert.equal(client.session, undefined);
  assert.deepEqual(await run(propose()), {
    proposed: false,
    because: "already_there",
  });
});

test("an edit before set is merged, a concurrent replacement after it is read from scratch", async () => {
  const { run, client, row } = serverWorld("on");
  client.onRead = (world) => {
    if (world.reads === 2) {
      world.settings.mcpServers.other = other;
    }
  };
  client.onWrite = (world) => {
    if (world.writes === 1) {
      world.settings = {
        ...world.settings,
        future: refs,
        mcpServers: { other },
      };
      world.load();
    }
  };
  await run(add());
  assert.equal(client.writes, 2);
  assert.ok(client.reads >= 8);
  assert.equal(client.approved.length, 1);
  await run(remove(await row()));
  assert.equal(
    JSON.stringify(client.settings),
    JSON.stringify({ mcpServers: { other }, future: refs })
  );
});

test("continuous edits stop the write after a bounded number of tries", async () => {
  const { refused, client } = serverWorld("on");
  client.onRead = (world) => {
    world.settings.edit = world.reads;
  };
  assert.equal(await refused(add()), "not_added");
  assert.equal(client.writes, 0);
  assert.ok(client.reads < 16);
  assert.equal(client.held.size, 0);
});

test("a different entry under the same name gets no approval, sign-out or deletion", async () => {
  const { refused, client } = serverWorld("on");
  client.onWrite = (world) => {
    world.settings.mcpServers[server] = other;
  };
  assert.equal(await refused(add()), "incomplete");
  assert.equal(client.approved.length, 0);
  assert.equal(client.calls.includes(mcpLoginSignOut.id), false);
  assert.equal(client.writes, 1);
  assert.deepEqual(client.settings.mcpServers[server], other);
});

test("a refused sign-in takes the entry and hold back in reverse order", async () => {
  const { refused, client, run } = serverWorld("on");
  client.state = "needs_login";
  client.fail.add(mcpLoginStart.id);
  assert.equal(await refused(add()), "not_added");
  const writes = [
    mcpLoginStart.id,
    mcpLoginSignOut.id,
    configurationSet.id,
    guardRelease.id,
  ];
  assert.deepEqual(
    client.calls.filter((id) => writes.includes(id)),
    [configurationSet.id, ...writes]
  );
  assert.equal(client.held.size, 0);
  const after = await run(list);
  assert.deepEqual(after.manual, []);
});

test.each([false, true])(
  "a half-finished press leaves one removable row (approved %s)",
  async (approved) => {
    const { client, row, suggest, run, refused, restart } = serverWorld("on");
    const id = await suggest();
    client.state = "needs_login";
    client.fail.add(approved ? mcpLoginStart.id : mcpServersApprove.id);
    client.onWrite = (world) => {
      world.fail.add(configurationSet.id);
    };
    assert.equal(await refused(accept(id)), "incomplete");
    restart();
    const shown = await row();
    assert.equal(shown.approved, approved);
    assert.equal(shown.state, approved ? "sign_in_again" : "unapproved");
    client.fail.clear();
    delete client.onWrite;
    if (approved) {
      assert.ok(shown.actions.includes("sign_in"));
    } else {
      const resumed = await run(add());
      assert.equal(resumed.next, "sign_in");
    }
    await run(remove(await row()));
    assert.equal(client.held.size, 0);
    const after = await run(list);
    assert.deepEqual(after.manual, []);
  }
);

test("a missing settings id or guard never writes settings", async () => {
  const { client, refused } = serverWorld("on");
  client.id = " ";
  assert.equal(await refused(add()), "cant_check");
  client.id = "example-mcp-settings";
  client.fail.add(guardHold.id);
  assert.equal(await refused(add()), "guard_missing");
  assert.equal(client.writes, 0);
});

test("each list uses one inventory and one guard answer and no settings read", async () => {
  const { client, run } = serverWorld("on");
  await run(add());
  client.calls.length = 0;
  await run(list);
  assert.equal(client.calls.filter((id) => id === mcpServersList.id).length, 1);
  assert.equal(
    client.calls.filter((id) => id === "agent-guard::status").length,
    1
  );
  assert.equal(client.calls.includes("configuration::get"), false);
});
