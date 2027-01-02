import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { test } from "vitest";

import {
  accept,
  add,
  address,
  dismiss,
  list,
  propose,
  remove,
  server,
  serverWorld,
} from "./mcp-server-world.ts";

const fallback = (host: string) =>
  `server-${createHash("sha256").update(host).digest("hex").slice(0, 8)}-1`;

test.each([
  ["github.com.some-long-name.example", "some-long-name-example-1"],
  ["long.leading.labels.tenant.github.io", "tenant-github-io-1"],
  ["long.leading.labels.example.co.uk", "labels-example-co-uk-1"],
  ["mcp.linear.app", "linear-app-1"],
  ["www.abcdefghijklmnopqrstu-example.com", undefined],
  ["docs.aaaa-github-enterprise.com", undefined],
  ["mcp.abcdefghijklmnopqrstu.github.io", undefined],
  ["[2001:db9:1234:abcd:1234:abcd:1234:abcd]", undefined],
])(
  "the approval name keeps the registered part of %s whole",
  async (host, expected) => {
    const { run } = serverWorld("on");
    const added = await run(add(`https://${host}/mcp`));
    assert.equal(added.server, expected ?? fallback(host));
    assert.ok(added.server.length <= 24);
  }
);

test("an edited server stays held until its settings are gone and the person finishes removing it", async () => {
  const { client, run, row, refused } = serverWorld("on");
  await run(add());
  const original = await row();
  const entry = client.servers.get(server);
  assert.ok(entry);
  client.settings.mcpServers[server] = {
    type: "http",
    url: address,
    auth: { type: "bearer", token: "secret://EXAMPLE" },
  };
  client.servers.set(server, {
    ...entry,
    auth: "bearer",
    fingerprint: "f".repeat(64),
  });
  const { manual } = await run(list);
  const edited = manual?.[0];
  assert.ok(edited);
  assert.equal(edited.asks_every_time, true);
  assert.equal(edited.added_here, undefined);
  assert.ok(edited.actions.includes("reconnect"));
  assert.equal(await refused(remove(original)), "changed");
  assert.equal(await refused(remove(edited)), "changed");
  assert.equal(client.held.has(server), true);
  client.settings.mcpServers = {};
  client.load();
  const left = await row();
  assert.equal(left.state, "not_listed");
  assert.equal(left.asks_every_time, true);
  await run(remove(left));
  assert.equal(client.held.size, 0);
  const after = await run(list);
  assert.deepEqual(after.manual, []);
});

const absolute = address.replace(".com/", ".com./");
test("an absolute host and its spelling without the final dot are one suggestion and dismissal", async () => {
  const { run } = serverWorld();
  const first = await run(propose(absolute));
  assert.ok(first.proposed);
  const { proposed } = await run(list);
  assert.equal(proposed?.[0]?.address, address);
  assert.deepEqual(await run(propose()), {
    proposed: false,
    because: "already_proposed",
  });
  await run(dismiss(first.id));
  assert.deepEqual(await run(propose()), {
    proposed: false,
    because: "dismissed",
  });
});

test("a listed address with a final dot also prevents a duplicate", async () => {
  const { run, client, refused } = serverWorld("on");
  client.servers.set("other", {
    name: "other",
    target: absolute,
    transport: "http",
    state: "ready",
    manual: true,
    auth: "none",
    approved: true,
    fingerprint: "a".repeat(64),
  });
  assert.deepEqual(await run(propose()), {
    proposed: false,
    because: "already_there",
  });
  assert.equal(await refused(add()), "already_there");
});

test.each([true, false])(
  "the stored address drops the final dot (from proposal %s)",
  async (suggested) => {
    const { run, client, dns } = serverWorld("on");
    if (suggested) {
      const first = await run(propose(absolute));
      assert.ok(first.proposed);
      await run(accept(first.id));
    } else {
      await run(add(absolute));
    }
    assert.equal(client.servers.get(server)?.target, address);
    assert.deepEqual(dns.calls, ["mcp.example.com"]);
  }
);
