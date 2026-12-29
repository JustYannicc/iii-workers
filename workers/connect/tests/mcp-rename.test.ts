// Rename on an MCP server's account: only the title on connect's record changes. The entry in
// mcp-client and its sign-in stay, and the title outlives a new sign-in.
import assert from "node:assert/strict";

import { setUpByHand } from "connect/testing";
import { Exit, Option } from "effect";
import { test } from "vitest";

import { mcpAccounts } from "../src/mcp-account-records.ts";
import { mcpAccountsListLive } from "../src/mcp-account-rows.ts";
import {
  mcpAccountsAddLive,
  mcpAccountsSignInLive,
} from "../src/mcp-accounts.ts";
import { mcpAccountsRenameLive } from "../src/mcp-rename.ts";
import { CLOUDFLARE, MCP_URL, mcpWorld, refusalOf } from "./mcp-world.ts";

const service = "cloudflare";
const add = (label: string) => mcpAccountsAddLive.handler({ label, service });
const rename = (label: string, title: string) =>
  mcpAccountsRenameLive.handler({ label, service, title });

/** Each account's title by its label, as the list answers it. */
const listed = async (run: ReturnType<typeof mcpWorld>["run"]) => {
  const exit = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(exit), String(exit));
  return Object.fromEntries(
    (exit.value.services[0]?.accounts ?? []).map(({ label, title }) => [
      label,
      title,
    ])
  );
};

test("a rename keeps the title on connect's record and touches nothing at mcp-client", async () => {
  const { mcp, run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(add("main"))));
  const before = await run(mcpAccounts.get("cloudflare-main"));
  assert.ok(Exit.isSuccess(before) && Option.isSome(before.value));
  const from = mcp.calls.length;
  const exit = await run(rename("main", "Work account"));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, { renamed: true });
  assert.deepEqual(
    mcp.calls
      .slice(from)
      .filter((id) =>
        /::(?:put|remove|approve|start|sign-out|reconnect)$/u.test(id)
      ),
    []
  );
  const after = await run(mcpAccounts.get("cloudflare-main"));
  assert.ok(Exit.isSuccess(after) && Option.isSome(after.value));
  assert.deepEqual(after.value.value, {
    ...before.value.value,
    title: "Work account",
  });
  assert.deepEqual(await listed(run), { main: "Work account" });
});

test("without a title the account goes by its automatic one again", async () => {
  const { run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(add("main"))));
  const automatic = await listed(run);
  assert.ok(Exit.isSuccess(await run(rename("main", "Office"))));
  assert.deepEqual(await listed(run), { main: "Office" });
  assert.ok(
    Exit.isSuccess(
      await run(mcpAccountsRenameLive.handler({ label: "main", service }))
    )
  );
  assert.deepEqual(await listed(run), automatic);
});

test("the title outlives signing in again", async () => {
  const { run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(add("main"))));
  assert.ok(Exit.isSuccess(await run(rename("main", "Office"))));
  assert.ok(
    Exit.isSuccess(
      await run(mcpAccountsSignInLive.handler({ label: "main", service }))
    )
  );
  // Resuming an add that stopped, too.
  assert.ok(
    Exit.isSuccess(
      await run(
        mcpAccountsAddLive.handler({ label: "main", resume: true, service })
      )
    )
  );
  assert.deepEqual(await listed(run), { main: "Office" });
});

test("a title another account shows is refused, whether given, typed as a label or the service's own", async () => {
  const { mcp, run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(add("main"))));
  assert.ok(Exit.isSuccess(await run(add("main-2"))));
  assert.ok(Exit.isSuccess(await run(add("work"))));
  setUpByHand(mcp, "cloudflare-lab", MCP_URL);
  const taken = async (label: string, title: string) => {
    assert.equal(
      refusalOf(await run(rename(label, title))).code,
      "title_taken"
    );
  };
  await taken("main-2", "Cloudflare");
  await taken("main-2", "work");
  await taken("main-2", "lab");
  assert.deepEqual(await listed(run), {
    lab: undefined,
    main: undefined,
    "main-2": undefined,
    work: undefined,
  });
  assert.ok(Exit.isSuccess(await run(rename("main-2", "Second"))));
  await taken("main", "Second");
  // Its own title again is no clash.
  assert.ok(Exit.isSuccess(await run(rename("main-2", "Second"))));
});

test("only an account connect added is renamed", async () => {
  const { mcp, run } = mcpWorld({ entries: [CLOUDFLARE] });
  setUpByHand(mcp, "cloudflare-lab", MCP_URL);
  const lab = await run(rename("lab", "Mine"));
  assert.equal(refusalOf(lab).code, "not_connects");
  const gone = await run(rename("gone", "Mine"));
  assert.equal(refusalOf(gone).code, "not_connects");
});

test("a rename goes through while mcp-client does not answer", async () => {
  const { mcp, run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(add("main"))));
  mcp.breaks.set("mcp-client::servers::list", "down");
  mcp.breaks.set("mcp-client::managed::list", "down");
  assert.ok(Exit.isSuccess(await run(rename("main", "Office"))));
  mcp.breaks.clear();
  assert.deepEqual(await listed(run), { main: "Office" });
});

test("while mcp-client does not say which entries are connect's, a renamed account keeps its name and stays connect's", async () => {
  const { mcp, run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(add("main"))));
  assert.ok(Exit.isSuccess(await run(rename("main", "Office"))));
  setUpByHand(mcp, "cloudflare-lab", MCP_URL);
  const read = async () => {
    const exit = await run(mcpAccountsListLive.handler({}));
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value.services[0]?.accounts.map(({ by, label, title }) => ({
      by,
      label,
      title,
    }));
  };
  const lab = { by: "hand", label: "lab", title: undefined };
  const main = { by: "connect", label: "main", title: "Office" };
  mcp.breaks.set("mcp-client::managed::list", "down");
  assert.deepEqual(await read(), [lab, main]);
  mcp.breaks.clear();
  assert.deepEqual(await read(), [lab, main]);
  // Once it answers that the entry is not connect's, the record does not make it so.
  setUpByHand(mcp, "cloudflare-main", MCP_URL);
  assert.deepEqual(await read(), [
    lab,
    { by: "conflict", label: "main", title: undefined },
  ]);
});

test("the names the page gives by itself are kept for the accounts they belong to", async () => {
  const { run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(add("main"))));
  assert.ok(Exit.isSuccess(await run(add("work"))));
  const reserved = async (label: string, title: string) => {
    assert.equal(
      refusalOf(await run(rename(label, title))).code,
      "title_reserved",
      title
    );
  };
  await reserved("work", "Cloudflare 2");
  await reserved("work", "cloudflare 7");
  await reserved("main", "Cloudflare 2");
  assert.ok(Exit.isSuccess(await run(rename("main", "Office"))));
  await reserved("work", "Cloudflare");
  // Its own automatic name back again, and a name that only begins like one.
  assert.ok(Exit.isSuccess(await run(rename("main", "Cloudflare"))));
  assert.ok(Exit.isSuccess(await run(rename("work", "Cloudflare work"))));
});
