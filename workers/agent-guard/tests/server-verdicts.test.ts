import assert from "node:assert/strict";

import { Effect, Ref } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { classify, functions, preCall, status } from "../src/contracts.ts";
import { guard, hold, registered, server, tool } from "./server-guard.ts";
import type { defaults } from "./server-guard.ts";

const list = call(functions, { only: "all" });
const report = call(status, {});
const ask = (namespace?: string) =>
  call(preCall, {
    call: { function_id: tool, ...(namespace !== undefined && { namespace }) },
    session_id: "chat",
  });

test("only tools of this server registered by mcp-client ask, with or without a namespace", async () => {
  const worker = guard();
  const others = [
    "instructions",
    "resources::list",
    "prompts::get",
    "ui::read",
  ].map((suffix) => registered(`mcp::${server}::${suffix}`));
  const [inventory, current, explicit, implicit] = await worker.run(
    hold.pipe(Effect.andThen(Effect.all([list, report, ask("work"), ask()]))),
    {
      functions: [
        registered(tool, "mcp-client", "work"),
        ...others,
        registered("mcp::notes-work::delete", "another"),
        registered("mcp::notes-home::save"),
      ],
    }
  );
  assert.deepEqual(inventory.held_servers, [server]);
  assert.deepEqual(current.held_servers, [server]);
  assert.equal(current.unclassified, others.length + 2);
  for (const row of inventory.functions) {
    if (row.function_id === tool) {
      assert.equal(row.standing, "asks");
      assert.equal(row.decided_by, "person");
      assert.equal(row.gate_holds, true);
      assert.equal(row.needs_read_only_mark, undefined);
    } else {
      assert.equal(row.standing, "unclassified", row.function_id);
    }
  }
  assert.equal(explicit.decision, "continue");
  assert.equal(implicit.decision, "continue");
  assert.equal(worker.calls.includes("engine::functions::info"), false);
  const noProbe = await worker.run(ask("default"), {
    fail: "approval::evaluate",
  });
  assert.equal(noProbe.decision, "deny");
  assert.match(noProbe.reason ?? "", /approval-gate would not hold it now/u);
  const other = await worker.run(ask(), {
    functions: [registered(tool), registered(tool, "other", "work")],
  });
  assert.equal(other.decision, "deny");
  Effect.runSync(Ref.set(worker.entry, { always_ask: [] }));
  const noFloor = await worker.run(ask());
  assert.equal(noFloor.decision, "deny");
});

test("a chat's earlier grant cannot stand in for approval of a held tool", async () => {
  const worker = guard();
  await worker.run(hold);
  const answer = await worker.run(ask("default"), { allowed: true });
  assert.equal(answer.decision, "deny");
  assert.equal(
    answer.reason,
    "This server asks each time, so an earlier yes for the chat doesn't count."
  );
  const unknown = await worker.run(ask("default"), {
    allowed: true,
    fail: "approval::get-settings",
  });
  assert.match(unknown.reason ?? "", /approval-gate would not hold it now/u);
  const away = await worker.run(ask("default"), {
    allowed: true,
    fail: "engine::observers::list",
  });
  assert.match(away.reason ?? "", /approval gate is away/u);
  const chosen = await worker.run(ask("default"), {
    allowed: true,
    definition: { asks: [tool] },
  });
  assert.equal(chosen.decision, "continue");
});

test("a tool's deny, personal choice, asks or reads comes first", async () => {
  const worker = guard();
  await worker.run(hold);
  const row = async (definition: Partial<typeof defaults>) => {
    const inventory = await worker.run(list, { definition });
    return inventory.functions[0];
  };
  const denied = await row({ deny: [tool] });
  const read = await row({ reads: [tool] });
  const account = await row({ reads: ["mcp::notes-*::save"] });
  const asking = await row({ asks: [tool] });
  assert.equal(denied?.standing, "denied_by_list");
  assert.equal(read?.standing, "reads");
  assert.equal(account?.needs_read_only_mark, true);
  assert.equal(asking?.decided_by, "definition");
  await worker.run(
    call(classify, {
      class: "never",
      functions: [{ namespace: "default", function_id: tool }],
    })
  );
  const never = await row({ reads: [tool] });
  const stillDenied = await row({ deny: [tool] });
  assert.equal(never?.standing, "never");
  assert.equal(stillDenied?.standing, "denied_by_list");
});

test("settings that later cover a server win, and list mode still checks marks", async () => {
  const worker = guard();
  await worker.run(hold);
  const definition = { asks: ["mcp::notes-*::*"] };
  const [inventory, current] = await worker.run(Effect.all([list, report]), {
    definition,
  });
  assert.deepEqual(inventory.held_servers, []);
  assert.deepEqual(current.held_servers, []);
  assert.equal(inventory.functions[0]?.decided_by, "definition");
  const afterTrust = await worker.run(list, {
    definition: { trustedMcpServers: ["notes-*"] },
  });
  assert.deepEqual(afterTrust.held_servers, []);
  assert.equal(afterTrust.functions[0]?.standing, "unclassified");
  const [asList, answer] = await worker.run(Effect.all([list, ask()]), {
    definition: { mode: "list" },
  });
  assert.deepEqual(asList.held_servers, []);
  assert.equal(asList.functions[0]?.standing, "unclassified");
  assert.equal(asList.functions[0]?.needs_read_only_mark, true);
  assert.equal(answer.decision, "deny");
  assert.match(answer.reason ?? "", /marked read-only/u);
});

test("thousands of tools on a pinned floor share one gate read and need no probes", async () => {
  const worker = guard();
  await worker.run(hold);
  worker.calls.length = 0;
  const tools = Array.from({ length: 2000 }, (_, i) =>
    registered(`${tool}-${i}`)
  );
  const inventory = await worker.run(list, { functions: tools });
  assert.equal(inventory.functions.length, tools.length);
  assert.ok(
    inventory.functions.every(
      (row) => row.standing === "asks" && row.gate_holds === true
    )
  );
  assert.equal(
    worker.calls.filter((id) => id === "configuration::get").length,
    1
  );
  assert.equal(worker.calls.includes("approval::evaluate"), false);
});
