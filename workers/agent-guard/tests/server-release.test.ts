import assert from "node:assert/strict";

import { Effect, Ref } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { classify, functions, status } from "../src/contracts.ts";
import {
  guard,
  hold,
  pattern,
  registered,
  release,
  server,
  tool,
} from "./server-guard.ts";

const list = call(functions, { only: "all" });
const report = call(status, {});

test("a hold is taken back also once the settings name the server, and nothing else of it is", async () => {
  const worker = guard();
  const definition = { asks: ["mcp::notes-*::*"] };
  const before = await worker.run(Effect.flip(release), { definition });
  assert.equal(before.code, "named_already");
  await worker.run(hold);
  assert.deepEqual(await worker.run(release, { definition }), {
    server,
    held: false,
  });
  assert.deepEqual(worker.stored(), { always_ask: [], rules: [] });
  const after = await worker.run(Effect.flip(release), { definition });
  assert.equal(after.code, "named_already");
});

test("after a release the server's tools are refused as before the hold, the person's choices for them gone", async () => {
  const worker = guard();
  const read = `mcp::${server}::read`;
  const asks = `mcp::${server}::send`;
  const never = `mcp::${server}::drop`;
  const other = "mcp::notes-work-2::read";
  const tools = {
    functions: [read, asks, never, other, tool].map((id) => registered(id)),
  };
  const choose = async (id: string, cls: "reads" | "asks" | "never") =>
    await worker.run(
      call(classify, {
        class: cls,
        functions: [{ namespace: "default", function_id: id }],
      }),
      tools
    );
  const standings = async () => {
    const inventory = await worker.run(list, tools);
    return Object.fromEntries(
      inventory.functions.map((row) => [row.function_id, row.standing])
    );
  };
  const before = await standings();
  await worker.run(hold, tools);
  await choose(read, "reads");
  await choose(asks, "asks");
  await choose(never, "never");
  await choose(other, "reads");
  assert.deepEqual(await standings(), {
    [read]: "reads",
    [asks]: "asks",
    [never]: "never",
    [other]: "reads",
    [tool]: "asks",
  });
  await worker.run(release, tools);
  assert.deepEqual(await standings(), {
    ...before,
    [never]: "never",
    [other]: "reads",
  });
  assert.equal(before[read], "unclassified");
  // Held again under the same name: nothing comes back.
  await worker.run(hold, tools);
  assert.deepEqual(await standings(), {
    [read]: "asks",
    [asks]: "asks",
    [never]: "never",
    [other]: "reads",
    [tool]: "asks",
  });
});

test("release forgets tools across namespaces, but preserves unrelated choices", async () => {
  const worker = guard();
  const ownRead = `mcp::${server}::instructions`;
  const other = `mcp::${server}::other`;
  const tools = {
    functions: [
      registered(tool, "mcp-client", "work"),
      registered(ownRead),
      registered(other, "another"),
    ],
  };
  await worker.run(hold, tools);
  await worker.run(
    call(classify, {
      class: "reads",
      functions: tools.functions.map(({ namespace, function_id }) => ({
        namespace,
        function_id,
      })),
    }),
    tools
  );
  await worker.run(release, { functions: [] });
  const { functions: rows } = await worker.run(list, tools);
  assert.deepEqual(
    Object.fromEntries(rows.map((row) => [row.function_id, row.standing])),
    {
      [tool]: "unclassified",
      [ownRead]: "reads",
      [other]: "reads",
    }
  );
});

test("a release that stops at a choice leaves the server held", async () => {
  const worker = guard();
  await worker.run(hold);
  await worker.run(
    call(classify, {
      class: "reads",
      functions: [{ namespace: "default", function_id: tool }],
    })
  );
  const error = await worker.run(Effect.flip(release), {
    fail: "state::delete",
  });
  assert.equal(error.code, "gate_unavailable");
  const after = await worker.run(report);
  assert.deepEqual(after.held_servers, [server]);
});

test("holding a held server again puts back a pattern the gate has lost", async () => {
  const worker = guard();
  await worker.run(hold);
  Effect.runSync(Ref.set(worker.entry, { always_ask: [], rules: [] }));
  assert.deepEqual(await worker.run(hold), {
    server,
    held: true,
    added_to_gate: true,
  });
  assert.deepEqual(worker.stored(), { always_ask: [pattern], rules: [] });
  await worker.run(release);
  assert.deepEqual(worker.stored(), { always_ask: [], rules: [] });
});

test("a choice for a function in a namespace called server is kept", async () => {
  const worker = guard();
  const ours = [registered("notes::read", "notes", "server")];
  await worker.run(
    call(classify, {
      class: "reads",
      functions: [{ namespace: "server", function_id: "notes::read" }],
    }),
    { functions: ours }
  );
  const { functions: rows } = await worker.run(list, { functions: ours });
  assert.equal(rows[0]?.standing, "reads");
  const after = await worker.run(report);
  assert.deepEqual(after.held_servers, []);
});
