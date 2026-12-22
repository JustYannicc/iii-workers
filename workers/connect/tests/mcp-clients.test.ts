// Clients of iii's MCP door: connect saves each key for itself alone and keeps its digest; the door
// alone reads the digests; a client taken back is gone from both.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect, Exit, Redacted } from "effect";
import { call, CurrentInvocation } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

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
  assert.deepEqual(id, { id: "laptop", name: bearerName("laptop") });
  assert.deepEqual(listed.clients, [
    { digest: DIGEST, id: "laptop", label: "Laptop" },
  ]);
  assert.ok(Exit.isFailure(stranger));
  assert.match(String(stranger.cause), /NotOwnerOf/u);
  // The page gets neither the digest nor where a key might be.
  assert.doesNotMatch(JSON.stringify(shown), /secret:\/\/|[0-9a-f]{64}/u);
});

test("a second client of the same label gets an id of its own, and one taken back is gone", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* twice() {
      yield* addClient("Laptop", KEY);
      const second = yield* addClient("Laptop", Redacted.make("1".repeat(64)));
      const revoked = yield* mcpClientsRevokeLive.handler({ id: "laptop" });
      const again = yield* mcpClientsRevokeLive.handler({ id: "laptop" });
      const listed = yield* mcpClientsListLive
        .handler({})
        .pipe(asWorker("mcp-server"));
      return { again, listed, revoked, second };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { again, listed, revoked, second } = exit.value;
  assert.deepEqual(second, { id: "laptop-2", name: bearerName("laptop-2") });
  assert.equal(made.secrets.has(bearerName("laptop")), false);
  assert.equal(made.secrets.has(bearerName("laptop-2")), true);
  assert.deepEqual([revoked.revoked, again.revoked], [true, false]);
  assert.deepEqual(
    listed.clients.map(({ id }) => id),
    ["laptop-2"]
  );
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
  const made = byId.get("laptop")?.made;
  assert.ok(made !== undefined && !Number.isNaN(Date.parse(made)), made);
  // The door reads only what it checks a bearer against.
  for (const client of listed.clients) {
    assert.deepEqual(Object.keys(client).toSorted(), ["digest", "id", "label"]);
  }
});
