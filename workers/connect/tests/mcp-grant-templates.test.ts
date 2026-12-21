import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { call, CurrentInvocation } from "iii-effect";
import { test } from "vitest";

import { mcpManagedBinding } from "../src/callees.ts";
import { mcpAccounts } from "../src/mcp-account-records.ts";
import { mcpAccountsListLive } from "../src/mcp-account-rows.ts";
import {
  mcpAccountsAddLive,
  mcpAccountsSignInLive,
  mcpAccountsRemoveLive,
} from "../src/mcp-accounts.ts";
import {
  mcpGrantsGrantLive,
  mcpGrantsListLive,
  mcpGrantsStopLive,
} from "../src/mcp-grants.ts";
import type { Intercept } from "./harness.ts";
import { CLOUDFLARE, MCP_URL, mcpWorld, refusalOf } from "./mcp-world.ts";

const account = { service: "cloudflare", label: "work" } as const;
const server = "cloudflare-work";
const generation = "a".repeat(32);
const page = mcpAccountsListLive.handler({});
const list = mcpGrantsListLive.handler({}).pipe(
  Effect.provideService(CurrentInvocation, {
    caller: {
      function: undefined,
      invocation: undefined,
      worker: "mcp-access",
    },
    functionId: "connect::mcp-grants::list",
    invocationId: "test",
    within: undefined,
  })
);
const template = (scope: string) => ({
  prefix: "cloudflare-",
  entry: {
    auth: { type: "oauth" as const, scopes: [scope] },
    type: "http" as const,
    url: MCP_URL,
  },
});
const declaration = (scope: string) => ({
  ...CLOUDFLARE,
  description: {
    ...CLOUDFLARE.description,
    auth: { ...CLOUDFLARE.description.auth, scopes: [scope] },
  },
});

const opened = async (options: { readonly intercept?: Intercept } = {}) => {
  const world = mcpWorld({ entries: [declaration("read")], ...options });
  world.mcp.templates = [template("read")];
  const added = await world.run(mcpAccountsAddLive.handler(account));
  assert.ok(Exit.isSuccess(added), String(added));
  const entry = world.mcp.servers.get(server);
  assert.ok(entry);
  entry.state = "ready";
  entry.generation = generation;
  const shown = await world.run(page);
  assert.ok(Exit.isSuccess(shown));
  const access = shown.value.services[0]?.accounts[0]?.access;
  assert.equal(access?.state, "off");
  const confirm = mcpGrantsGrantLive.handler({
    ...account,
    generation,
    revision: access.revision,
  });
  return { ...world, confirm };
};

test.each([
  "stale entry",
  "different declaration",
  "missing template",
  "legacy client",
  "missing record",
  "different saved scopes",
  "different saved client",
  "missing managed entry",
])(
  "an open confirmation and the page both refuse access with %s",
  async (change) => {
    const { run, confirm, declare, mcp } = await opened();
    switch (change) {
      case "stale entry": {
        declare([declaration("other")]);
        mcp.templates = [template("other")];
        break;
      }
      case "different declaration": {
        declare([declaration("other")]);
        break;
      }
      case "missing template": {
        mcp.templates = [];
        break;
      }
      case "legacy client": {
        delete mcp.templates;
        break;
      }
      case "missing record": {
        assert.ok(Exit.isSuccess(await run(mcpAccounts.remove(server))));
        break;
      }
      case "different saved scopes":
      case "different saved client": {
        const auth =
          change === "different saved scopes"
            ? { scopes: ["other"] }
            : {
                scopes: ["read"],
                client_metadata_url: "https://client.example.org/app.json",
              };
        const result = await run(
          mcpAccounts.modify(server, (record) =>
            Option.some({ ...record, auth: { type: "oauth", ...auth } })
          )
        );
        assert.ok(Exit.isSuccess(result) && Option.isSome(result.value));
        break;
      }
      case "missing managed entry": {
        mcp.servers.delete(server);
        break;
      }
      default: {
        assert.fail(change);
      }
    }
    mcp.calls.length = 0;
    const result = await run(confirm);
    assert.ok(Exit.isFailure(result), change);
    const shown = await run(page);
    assert.ok(Exit.isSuccess(shown));
    assert.equal(shown.value.services[0]?.accounts[0]?.access, undefined);
    assert.ok(!mcp.calls.includes("mcp-client::managed::binding"));
  }
);

test("a stale binding is unavailable and a saved grant can still be stopped", async () => {
  const { run, confirm, declare, mcp } = await opened();
  assert.ok(Exit.isSuccess(await run(confirm)));
  declare([declaration("other")]);
  mcp.templates = [template("other")];
  const binding = await run(call(mcpManagedBinding, { server }));
  assert.ok(Exit.isSuccess(binding));
  assert.deepEqual(binding.value, { error: { code: "INVALID_ENTRY" } });
  const shown = await run(page);
  assert.ok(Exit.isSuccess(shown));
  const row = shown.value.services[0]?.accounts[0];
  assert.equal(row?.access?.state, "unknown");
  assert.equal(row.access.generation, undefined);
  const grants = await run(list);
  assert.ok(Exit.isSuccess(grants));
  assert.deepEqual(grants.value.grants, []);
  mcp.running = false;
  assert.ok(Exit.isSuccess(await run(mcpGrantsStopLive.handler(account))));
  const saved = await run(mcpAccounts.get(server));
  assert.ok(Exit.isSuccess(saved) && Option.isSome(saved.value));
  assert.equal(saved.value.value.grant, undefined);
});

test("a scope change replaces the entry and only the new sign-in can be granted", async () => {
  const { run, confirm, declare, mcp } = await opened();
  assert.ok(Exit.isSuccess(await run(confirm)));
  declare([declaration("other")]);
  mcp.templates = [template("other")];
  assert.ok(Exit.isSuccess(await run(mcpAccountsSignInLive.handler(account))));
  const entry = mcp.servers.get(server);
  assert.ok(entry);
  assert.equal(entry.generation, undefined);
  entry.state = "ready";
  entry.generation = "b".repeat(32);
  assert.equal(refusalOf(await run(confirm)).code, "grant_changed");
  const shown = await run(page);
  assert.ok(Exit.isSuccess(shown));
  const access = shown.value.services[0]?.accounts[0]?.access;
  assert.equal(access?.state, "off");
  assert.equal(access.generation, entry.generation);
  const next = await run(
    mcpGrantsGrantLive.handler({
      ...account,
      generation: entry.generation,
      revision: access.revision,
    })
  );
  assert.ok(Exit.isSuccess(next), String(next));
  const granted = await run(list);
  assert.ok(Exit.isSuccess(granted));
  assert.equal(granted.value.grants[0]?.binding.generation, entry.generation);
  assert.equal(granted.value.grants[0]?.binding.fingerprint, entry.fingerprint);
  assert.ok(Exit.isSuccess(await run(mcpAccountsRemoveLive.handler(account))));
});

test("broker grants depend on the current template even when the saved sign-in is unchanged", async () => {
  const { run, confirm, mcp } = await opened();
  assert.ok(Exit.isSuccess(await run(confirm)));
  const before = await run(list);
  assert.ok(Exit.isSuccess(before));
  assert.equal(before.value.grants.length, 1);
  mcp.templates = [];
  const missing = await run(list);
  assert.ok(Exit.isSuccess(missing));
  assert.deepEqual(missing.value.grants, []);
  mcp.templates = [template("other")];
  const changed = await run(list);
  assert.ok(Exit.isSuccess(changed));
  assert.deepEqual(changed.value.grants, []);
  mcp.templates = [template("read")];
  mcp.running = false;
  const offline = await run(list);
  assert.ok(Exit.isSuccess(offline));
  assert.deepEqual(offline.value.grants, []);
  assert.ok(Exit.isSuccess(await run(mcpGrantsStopLive.handler(account))));
  mcp.running = true;
  const after = await run(list);
  assert.ok(Exit.isSuccess(after));
  assert.deepEqual(after.value.grants, []);
});

test("Stop while the manager is answering keeps the pending grant list empty", async () => {
  const requested = Promise.withResolvers<true>();
  const resume = Promise.withResolvers<true>();
  let pause = false;
  const { run, confirm } = await opened({
    intercept: ({ functionId }, send) => {
      if (!pause || functionId !== "mcp-client::managed::list") {
        return send;
      }
      requested.resolve(true);
      return Effect.promise(async () => await resume.promise).pipe(
        Effect.andThen(send)
      );
    },
  });
  assert.ok(Exit.isSuccess(await run(confirm)));
  pause = true;
  const pending = run(list);
  await requested.promise;
  try {
    assert.ok(Exit.isSuccess(await run(mcpGrantsStopLive.handler(account))));
  } finally {
    resume.resolve(true);
  }
  const result = await pending;
  assert.ok(Exit.isSuccess(result));
  assert.deepEqual(result.value.grants, []);
});
