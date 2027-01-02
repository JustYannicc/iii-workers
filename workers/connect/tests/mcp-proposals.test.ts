import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import {
  mcpAccountsChanged,
  mcpServersAdd,
  mcpServersDismiss,
  mcpServersPropose,
  mcpServersRemove,
} from "../src/contracts.ts";
import { registry } from "../src/mcp-server-records.ts";
import { operatorFromEnv } from "../src/operator.ts";
import {
  accept,
  add,
  address,
  dismiss,
  list,
  propose,
  serverWorld,
} from "./mcp-server-world.ts";
import { MCP_URL } from "./mcp-world.ts";

test("only proposing is open to agents and a press names exactly one address or proposal", () => {
  for (const contract of [mcpServersAdd, mcpServersDismiss, mcpServersRemove]) {
    assert.equal(contract.callers, "app");
    assert.equal(contract.observable, false);
  }
  assert.equal(mcpServersPropose.onBehalf, "nobody_else");
  assert.equal(mcpServersPropose.callerBound, true);
  assert.equal(
    Schema.is(mcpServersAdd.input)({ address, proposal: "other" }),
    false
  );
});

test("a proposal checks only local records, tells the page and never resolves a host", async () => {
  const { client, dns, run } = serverWorld();
  await run(list);
  client.calls.length = 0;
  const first = await run(propose("https://MCP.example.com:443/mcp"));
  assert.ok(first.proposed);
  assert.equal(first.host, "mcp.example.com");
  assert.deepEqual(client.calls, [
    "mcp-client::servers::list",
    mcpAccountsChanged.id,
  ]);
  assert.deepEqual(dns.calls, []);
  assert.deepEqual(await run(propose()), {
    proposed: false,
    because: "already_proposed",
  });
  const { proposed } = await run(list);
  const shown = proposed?.[0];
  assert.ok(shown);
  assert.equal(shown.by, "Research");
  assert.equal(shown.address, address);
  assert.equal(shown.id, first.id);
  assert.equal(shown.name, "Agent's choice");
  assert.equal(shown.why, "Find documentation");
  assert.ok(Date.parse(shown.proposed_at));
});

test("only three per caller and ten in all survive concurrent proposals", async () => {
  const { run } = serverWorld();
  const submit = async (names: string[], offset: number) =>
    await run(
      Effect.all(
        names.map((name, n) => propose(`${address}/${n + offset}`, name)),
        { concurrency: "unbounded" }
      )
    );
  const one = await submit(
    Array.from({ length: 6 }, () => "Research"),
    0
  );
  assert.equal(one.filter((p) => p.proposed).length, 3);
  const others = await submit(
    Array.from({ length: 10 }, (_, i) => `Agent ${i}`),
    10
  );
  assert.equal(others.filter((p) => p.proposed).length, 7);
  assert.equal(
    others.filter((p) => !p.proposed && p.because === "too_many").length,
    3
  );
  const { proposed } = await run(list);
  assert.equal(proposed?.length, 10);
});

test("a dismissal covers every agent for 30 days and a later proposal gets a new id", async () => {
  const { run } = serverWorld("on");
  await run(
    Effect.gen(function* expiry() {
      const first = yield* propose();
      assert.ok(first.proposed);
      yield* dismiss(first.id);
      yield* TestClock.adjust("29 days");
      assert.deepEqual(yield* propose(address, "Other"), {
        proposed: false,
        because: "dismissed",
      });
      yield* TestClock.adjust("1 day");
      const next = yield* propose();
      assert.ok(next.proposed);
      assert.notEqual(first.id, next.id);
      assert.equal((yield* Effect.flip(accept(first.id))).code, "changed");
    }).pipe(Effect.provide(TestClock.layer()))
  );
});

test("changing the stored address cannot redirect an earlier press", async () => {
  const { client, run, storage, suggest, refused } = serverWorld("on");
  const id = await suggest();
  const book = await run(registry);
  storage("state::set", {
    scope: "connect.mcp-servers",
    key: "registry",
    value: {
      ...book,
      open: book.open.map((p) => ({ ...p, address: `${address}/other` })),
    },
  });
  assert.equal(await refused(accept(id)), "changed");
  assert.equal(client.writes, 0);
});

test("a declared service keeps its own row even with another path or trailing dot", async () => {
  const { run, dns } = serverWorld("on");
  for (const error of [
    await run(Effect.flip(propose(MCP_URL))),
    await run(Effect.flip(add(MCP_URL.replace(".com/", ".com./other/")))),
  ]) {
    assert.equal(error.code, "known_service");
    assert.equal(error.service, "cloudflare");
  }
  assert.deepEqual(dns.calls, []);
});

test.each([undefined, "allow", "refuse"])(
  "the default requires a client that refuses private addresses (%s)",
  async (policy) => {
    const { client, run, dns, refused } = serverWorld();
    client.privateAddresses = policy;
    const shown = await run(list);
    if (policy === "refuse") {
      assert.equal(shown.can_add, true);
      const answer = await run(add());
      assert.equal(answer.next, "none");
      return;
    }
    assert.equal(shown.can_add, undefined);
    assert.equal(await refused(add()), "not_yet");
    assert.deepEqual(dns.calls, []);
    assert.equal(client.writes, 0);
  }
);

test.each([undefined, "allow", "refuse"])(
  "on allows any client (%s)",
  async (policy) => {
    const { client, run } = serverWorld("on");
    client.privateAddresses = policy;
    const shown = await run(list);
    assert.equal(shown.can_add, true);
    const answer = await run(add());
    assert.equal(answer.next, "none");
  }
);

test.each([undefined, "allow", "refuse"])(
  "public_only checks the client before DNS or writing (%s)",
  async (policy) => {
    const { client, run, dns, suggest, refused } = serverWorld("public_only");
    client.privateAddresses = policy;
    const id = await suggest();
    const shown = await run(list);
    assert.equal(shown.can_add, policy === "refuse" ? true : undefined);
    if (policy === "refuse") {
      const answer = await run(accept(id));
      assert.equal(answer.next, "none");
      return;
    }
    const before = await run(registry);
    assert.equal(await refused(accept(id)), "not_yet");
    assert.deepEqual(await run(registry), before);
    assert.deepEqual(dns.calls, []);
    assert.equal(client.writes, 0);
    assert.deepEqual(await run(dismiss(id)), { dismissed: true });
  }
);

test("on accepts an older client but never a missing guard or an unknown setting", async () => {
  assert.throws(() => operatorFromEnv({ CONNECT_MCP_ADD: "" }));
  assert.throws(() => operatorFromEnv({ CONNECT_MCP_ADD: "other" }));
  const { client, run, refused } = serverWorld("on");
  const enabled = await run(list);
  assert.equal(enabled.can_add, true);
  client.supportsHold = false;
  const noHold = await run(list);
  assert.equal(noHold.can_add, undefined);
  assert.equal(await refused(add()), "guard_missing");
  client.supportsHold = true;
  client.fail.add("mcp-client::servers::list");
  const unavailable = await run(list);
  assert.equal(unavailable.can_add, undefined);
});

test("two chats have separate limits and no internal session name is shown", async () => {
  const { run } = serverWorld();
  await run(
    Effect.gen(function* suggestInChats() {
      for (const chat of ["s_example_one", "s_example_two"]) {
        for (let n = 0; n < 4; n += 1) {
          const url = `${address}/${chat.endsWith("one") ? "a" : "b"}/${n}`;
          const result = yield* propose(url, "harness", chat);
          assert.equal(result.proposed, n < 3);
        }
      }
    })
  );
  const { proposed } = await run(list);
  assert.equal(proposed?.length, 6);
  assert.doesNotMatch(JSON.stringify(proposed), /s_example|"agent"|"by"/u);
});

test("list mode cannot hold a server and refuses Add before any change", async () => {
  const { client, dns, run, refused } = serverWorld("on");
  client.guardMode = "list";
  const before = await run(registry);
  const shown = await run(list);
  assert.equal(shown.can_add, undefined);
  assert.equal(await refused(add()), "guard_missing");
  assert.deepEqual(await run(registry), before);
  assert.deepEqual(dns.calls, []);
  assert.equal(client.calls.includes("agent-guard::servers::hold"), false);
  assert.equal(client.writes, 0);
});
