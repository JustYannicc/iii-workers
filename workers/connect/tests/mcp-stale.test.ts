import assert from "node:assert/strict";

import { Exit, Option } from "effect";
import { test } from "vitest";

import { mcpAccounts } from "../src/mcp-account-records.ts";
import { mcpAccountsListLive } from "../src/mcp-account-rows.ts";
import {
  mcpAccountsAddLive,
  mcpAccountsRemoveLive,
  mcpAccountsSignInLive,
  mcpAccountsSignOutLive,
} from "../src/mcp-accounts.ts";
import { CLOUDFLARE, MCP_URL, mcpWorld, refusalOf } from "./mcp-world.ts";

const account = { label: "work", service: "cloudflare" };
const server = "cloudflare-work";
const add = mcpAccountsAddLive.handler(account);
const resume = mcpAccountsAddLive.handler({ ...account, resume: true });
const remove = mcpAccountsRemoveLive.handler(account);
const again = mcpAccountsSignInLive.handler(account);

const configure = (
  world: ReturnType<typeof mcpWorld>,
  auth: { scopes?: string[] }
) => {
  const { description } = CLOUDFLARE;
  world.declare([
    {
      ...CLOUDFLARE,
      description: { ...description, auth: { ...description.auth, ...auth } },
    },
  ]);
  world.mcp.templates = [
    {
      prefix: "cloudflare-",
      entry: { type: "http", url: MCP_URL, auth: { type: "oauth", ...auth } },
    },
  ];
};

test("a first put interrupted before the local write can be removed after a template change", async () => {
  const world = mcpWorld();
  const { mcp, run } = world;
  mcp.onPut = () => {
    mcp.breaks.set("mcp-client::managed::list", "down");
  };
  assert.equal(refusalOf(await run(add)).code, "cant_check");
  const record = await run(mcpAccounts.get(server));
  assert.ok(Exit.isSuccess(record) && Option.isNone(record.value));
  mcp.breaks.clear();
  delete mcp.onPut;
  configure(world, { scopes: ["read"] });
  assert.equal(refusalOf(await run(again)).code, "changed");
  assert.equal(
    refusalOf(await run(mcpAccountsSignOutLive.handler(account))).code,
    "changed"
  );
  mcp.conflicts.add(server);
  assert.equal(refusalOf(await run(remove)).code, "set_up_by_hand");
  mcp.conflicts.clear();
  const listed = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(listed));
  const result = await run(remove);
  assert.ok(Exit.isSuccess(result), String(result));
  assert.equal(mcp.servers.has(server), false);
  assert.ok(!mcp.calls.includes("mcp-client::login::sign-out"));
  assert.equal(listed.value.services[0]?.accounts[0]?.state, "remove_and_add");
  assert.ok(Exit.isSuccess(await run(add)));
});

test("dropping all pinned scopes requires removing the account before a plain OAuth add", async () => {
  const world = mcpWorld();
  const { mcp, run } = world;
  configure(world, { scopes: ["read"] });
  assert.ok(Exit.isSuccess(await run(add)));
  configure(world, {});
  mcp.calls.length = 0;
  assert.equal(refusalOf(await run(again)).code, "changed");
  assert.equal(refusalOf(await run(resume)).code, "changed");
  assert.ok(!mcp.calls.includes("mcp-client::managed::put"));
  assert.ok(!mcp.calls.includes("mcp-client::login::start"));
  const listed = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(listed));
  assert.equal(listed.value.services[0]?.accounts[0]?.state, "remove_and_add");
  assert.ok(Exit.isSuccess(await run(remove)));
  assert.ok(Exit.isSuccess(await run(add)));
});

test("after an interrupted replacement and a second change only the pending entry can be removed", async () => {
  const world = mcpWorld();
  const { mcp, run } = world;
  configure(world, { scopes: ["first"] });
  assert.ok(Exit.isSuccess(await run(add)));
  configure(world, { scopes: ["second"] });
  mcp.onPut = () => {
    mcp.breaks.set("mcp-client::managed::list", "down");
  };
  assert.equal(refusalOf(await run(again)).code, "cant_check");
  const pending = mcp.servers.get(server);
  assert.ok(pending);
  mcp.breaks.clear();
  delete mcp.onPut;
  configure(world, { scopes: ["third"] });
  mcp.calls.length = 0;
  assert.equal(refusalOf(await run(again)).code, "changed");
  assert.equal(
    refusalOf(await run(mcpAccountsSignOutLive.handler(account))).code,
    "changed"
  );
  mcp.servers.set(server, { ...pending, fingerprint: "f".repeat(64) });
  assert.equal(refusalOf(await run(remove)).code, "changed");
  mcp.servers.set(server, pending);
  mcp.conflicts.add(server);
  assert.equal(refusalOf(await run(remove)).code, "set_up_by_hand");
  mcp.conflicts.clear();
  assert.ok(!mcp.calls.includes("mcp-client::managed::remove"));
  const listed = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(listed));
  assert.ok(Exit.isSuccess(await run(remove)));
  assert.equal(listed.value.services[0]?.accounts[0]?.state, "remove_and_add");
  assert.ok(!mcp.calls.includes("mcp-client::login::sign-out"));
  assert.ok(!mcp.calls.includes("mcp-client::managed::put"));
  assert.ok(Exit.isSuccess(await run(add)));
  assert.deepEqual(mcp.servers.get(server)?.entry.auth.scopes, ["third"]);
});
