// Clients of iii's MCP door: connect saves each key for itself alone and keeps its digest; the door
// alone reads the digests; a client taken back is gone from both.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect, Exit, Redacted } from "effect";
import { call, CurrentInvocation } from "iii-effect";
import { stateList, stateSet } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import type { mcpClientsList } from "../src/contracts.ts";
import {
  addClient,
  bearerName,
  mcpClientsListLive,
  mcpClientsRevokeLive,
  mcpClientsShownLive,
} from "../src/mcp-clients.ts";
import { tailnetAddress } from "./declared-review-world.ts";
import { makeWorld, open } from "./harness.ts";
import type { WorldOptions } from "./harness.ts";

const KEY = Redacted.make("ab".repeat(32));
const DIGEST = createHash("sha256")
  .update(Redacted.value(KEY), "ascii")
  .digest("hex");

/** Call as this worker, as the engine names a caller. */
const asWorker =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::mcp-clients::list",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

const world = (options: WorldOptions = {}) => {
  const made = makeWorld(options);
  const opened = open(made);
  onTestFinished(opened.close);
  return { made, run: opened.run };
};

test("the door alone reads a client's digest, and no answer names a secret", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* door() {
      const id = yield* addClient("Laptop", KEY);
      const listed = yield* mcpClientsListLive
        .handler({})
        .pipe(asWorker("mcp-server"));
      const stranger = yield* mcpClientsListLive
        .handler({})
        .pipe(asWorker("gateway"), Effect.exit);
      const shown = yield* mcpClientsShownLive.handler({});
      return { id, listed, shown, stranger };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { id, listed, shown, stranger } = exit.value;
  assert.ok("id" in id);
  assert.match(id.id, /^laptop-[0-9a-f]{12}$/u);
  assert.equal(id.name, bearerName(id.id));
  assert.deepEqual(listed.clients, [
    { digest: DIGEST, id: id.id, label: "Laptop" },
  ]);
  assert.ok(Exit.isFailure(stranger));
  assert.match(String(stranger.cause), /NotOwnerOf/u);
  // The page gets neither the digest nor where a key might be.
  assert.doesNotMatch(JSON.stringify(shown), /secret:\/\/|[0-9a-f]{64}/u);
});

test("two clients of one label never share an id, and one taken back is gone from both places", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* twice() {
      const added = yield* Effect.all(
        [KEY, Redacted.make("1".repeat(64))].map((key) =>
          addClient("Laptop", key)
        ),
        { concurrency: "unbounded" }
      );
      const [first, second] = added.map((each) =>
        "id" in each ? each.id : ""
      );
      const revoked = yield* mcpClientsRevokeLive.handler({ id: first ?? "" });
      const again = yield* mcpClientsRevokeLive.handler({ id: first ?? "" });
      const listed = yield* mcpClientsListLive
        .handler({})
        .pipe(asWorker("mcp-server"));
      return { again, first, listed, revoked, second };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { again, first = "", listed, revoked, second = "" } = exit.value;
  assert.notEqual(first, second);
  assert.deepEqual([revoked.revoked, again.revoked], [true, false]);
  assert.deepEqual(
    listed.clients.map(({ id }) => id),
    [second]
  );
  assert.deepEqual(
    [first, second].map((id) => made.secrets.has(bearerName(id))),
    [false, true]
  );
});

test("a long label still makes a key that is listed, shown and taken back", async () => {
  const { made, run } = world();
  const label = "Claude Code on my laptop at home";
  const exit = await run(
    Effect.gen(function* longLabel() {
      const added = yield* addClient(label, KEY);
      const id = "id" in added ? added.id : "";
      const listed = yield* mcpClientsListLive
        .handler({})
        .pipe(asWorker("mcp-server"));
      const shown = yield* mcpClientsShownLive.handler({});
      const saved = made.secrets.has(bearerName(id));
      const { revoked } = yield* mcpClientsRevokeLive.handler({ id });
      return { id, listed, revoked, saved, shown };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { id, listed, revoked, saved, shown } = exit.value;
  // The label is cut, never the random part, within the 32 characters an id may have.
  assert.match(id, /^claude-code-on-my-l-[0-9a-f]{12}$/u);
  assert.equal(id.length, 32);
  assert.deepEqual(
    [listed.clients, shown.clients].map((all) => all.map((one) => one.label)),
    [[label], [label]]
  );
  assert.deepEqual([saved, revoked], [true, true]);
  assert.equal(made.secrets.has(bearerName(id)), false);
});

const HOLIDAYS = "swiss-open-data::holidays::list";
const doorAsks = (input: typeof mcpClientsList.input.Type) =>
  mcpClientsListLive.handler(input).pipe(
    asWorker("mcp-server"),
    Effect.map(({ clients }) => clients)
  );

test("a client held to a list is answered only to a door that holds clients to lists", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* doors() {
      yield* addClient("Everything", Redacted.make("1".repeat(64)));
      yield* addClient("Holidays", KEY, { functions: [HOLIDAYS] });
      const holds = yield* doorAsks({ supports_functions: true });
      const older = yield* doorAsks({});
      yield* mcpClientsRevokeLive.handler({
        id: holds.find(({ label }) => label === "Holidays")?.id ?? "",
      });
      const after = yield* doorAsks({ supports_functions: true });
      return { after, holds, older };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, holds, older } = exit.value;
  assert.deepEqual(
    holds.map(({ functions, label }) => [label, functions]),
    [
      ["Everything", undefined],
      ["Holidays", [HOLIDAYS]],
    ]
  );
  assert.deepEqual(
    [older, after].map((clients) => clients.map(({ label }) => label)),
    [["Everything"], ["Everything"]]
  );
});

test("an earlier connect finds nothing of a client held to a list in the store it reads", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* rollback() {
      yield* addClient("Holidays", KEY, { functions: [HOLIDAYS] });
      return yield* call(stateList, { scope: "connect.mcp-clients" });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, []);
});

test("a kept list that cannot be read opens nothing", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* damaged() {
      const client = { digest: DIGEST, label: "Damaged" };
      for (const value of [
        { ...client, functions: [], id: "empty" },
        { ...client, functions: ["swiss-open-data::*"], id: "pattern" },
        { ...client, id: "gone" },
      ]) {
        yield* call(stateSet, {
          key: value.id,
          scope: "connect.mcp-clients-bounded",
          value,
        });
      }
      return yield* doorAsks({ supports_functions: true });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, []);
});

test("a record that names functions among those without a limit opens nothing and is not shown as one", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* misplaced() {
      yield* call(stateSet, {
        key: "misplaced",
        scope: "connect.mcp-clients",
        value: {
          digest: DIGEST,
          functions: [HOLIDAYS],
          id: "misplaced",
          label: "Misplaced",
        },
      });
      const { clients } = yield* mcpClientsShownLive.handler({});
      return [
        yield* doorAsks({}),
        yield* doorAsks({ supports_functions: true }),
        clients,
      ];
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, [[], [], []]);
});

test("a record that no longer decodes is still taken back, with its key, from either store", async () => {
  for (const scope of ["connect.mcp-clients", "connect.mcp-clients-bounded"]) {
    const { made, run } = world();
    made.secrets.set(bearerName("damaged"), Redacted.value(KEY));
    // oxlint-disable-next-line no-await-in-loop -- one world after the other
    const exit = await run(
      Effect.gen(function* damaged() {
        yield* call(stateSet, {
          key: "damaged",
          scope,
          value: { functions: [], id: "damaged" },
        });
        const { revoked } = yield* mcpClientsRevokeLive.handler({
          id: "damaged",
        });
        return { left: yield* call(stateList, { scope }), revoked };
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.deepEqual(exit.value, { left: [], revoked: true });
    assert.equal(made.secrets.has(bearerName("damaged")), false);
  }
});

test("one key is one client across both kinds", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* both() {
      yield* addClient("Laptop", KEY, { functions: [HOLIDAYS] });
      return yield* addClient("Other", KEY);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, { why: "known" });
});

test("the page is told where to make a key, or why nowhere", async () => {
  for (const { create, options } of [
    {
      create: {
        state: "open",
        url: `${tailnetAddress("connect", "example")}/connect/agents/new`,
      },
      options: {
        allow_logins: ["op@example.com"],
        public_address: "https://auth.example.org",
        tailnet_url: tailnetAddress("connect", "example"),
      },
    },
    {
      create: { state: "unavailable", why: "no_tailnet" },
      options: {
        allow_logins: ["op@example.com"],
        public_address: "https://auth.example.org",
      },
    },
    {
      create: { state: "unavailable", why: "no_login" },
      options: { public_address: tailnetAddress("connect", "example") },
    },
  ]) {
    const { run } = world(options);
    // oxlint-disable-next-line no-await-in-loop -- one world after the other
    const exit = await run(mcpClientsShownLive.handler({}));
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.deepEqual(exit.value.create, create);
  }
});

test("the page is told when each client was made, the door never; a client from before that was kept shows none", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* dated() {
      // A client kept before connect kept when it was made: its record has no date.
      yield* call(stateSet, {
        key: "old",
        scope: "connect.mcp-clients",
        value: { digest: "0".repeat(64), id: "old", label: "Old laptop" },
      });
      yield* addClient("Laptop", KEY);
      const shown = yield* mcpClientsShownLive.handler({});
      const listed = yield* mcpClientsListLive
        .handler({})
        .pipe(asWorker("mcp-server"));
      return { listed, shown };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { listed, shown } = exit.value;
  const byId = new Map(shown.clients.map((client) => [client.id, client]));
  assert.deepEqual(byId.get("old"), { id: "old", label: "Old laptop" });
  const made = shown.clients.find(({ label }) => label === "Laptop")?.made;
  assert.ok(made !== undefined && !Number.isNaN(Date.parse(made)), made);
  // The door reads only what it checks a bearer against.
  for (const client of listed.clients) {
    assert.deepEqual(Object.keys(client).toSorted(), ["digest", "id", "label"]);
  }
});
