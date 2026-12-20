// Clients of iii's MCP door: connect makes each bearer straight into the secret store and keeps only
// its digest; the door alone reads the digests; a client taken back is gone from both.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect, Exit } from "effect";
import { call, CurrentInvocation } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import {
  bearerName,
  mcpClientsCreateLive,
  mcpClientsListLive,
  mcpClientsRevokeLive,
  mcpClientsShownLive,
} from "../src/mcp-clients.ts";
import { makeWorld, open } from "./harness.ts";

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

const world = () => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  return { made, run: opened.run };
};

test("a client's bearer goes to the secret store, and the door alone reads its digest", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* door() {
      const created = yield* mcpClientsCreateLive.handler({ label: "Laptop" });
      const listed = yield* mcpClientsListLive
        .handler({})
        .pipe(asWorker("mcp-server"));
      const stranger = yield* mcpClientsListLive
        .handler({})
        .pipe(asWorker("gateway"), Effect.exit);
      const shown = yield* mcpClientsShownLive.handler({});
      return { created, listed, shown, stranger };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { created, listed, shown, stranger } = exit.value;
  assert.equal(created.id, "laptop");
  // No answer names a secret: the page says where the bearer is from the id.
  assert.deepEqual(created, { id: "laptop", label: "Laptop" });
  assert.doesNotMatch(JSON.stringify([created, shown]), /secret:\/\//u);
  const bearer = made.secrets.get(bearerName("laptop"));
  assert.match(bearer ?? "", /^[0-9a-f]{64}$/u);
  assert.deepEqual(listed.clients, [
    {
      digest: createHash("sha256")
        .update(bearer ?? "", "ascii")
        .digest("hex"),
      id: "laptop",
      label: "Laptop",
    },
  ]);
  assert.ok(Exit.isFailure(stranger));
  assert.match(String(stranger.cause), /NotOwnerOf/u);
  // What the page shows: where the bearer is, never the bearer.
  assert.doesNotMatch(JSON.stringify(shown), new RegExp(bearer ?? "x", "u"));
});

test("a second client of the same label gets an id of its own, and a client taken back is gone", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* twice() {
      const first = yield* mcpClientsCreateLive.handler({ label: "Laptop" });
      const second = yield* mcpClientsCreateLive.handler({ label: "Laptop" });
      const revoked = yield* mcpClientsRevokeLive.handler({ id: first.id });
      const again = yield* mcpClientsRevokeLive.handler({ id: first.id });
      const listed = yield* mcpClientsListLive
        .handler({})
        .pipe(asWorker("mcp-server"));
      return { again, first, listed, revoked, second };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { again, first, listed, revoked, second } = exit.value;
  assert.notEqual(first.id, second.id);
  assert.equal(revoked.revoked, true);
  assert.equal(again.revoked, false);
  assert.deepEqual(
    listed.clients.map(({ id }) => id),
    [second.id]
  );
  assert.equal(made.secrets.has(bearerName(first.id)), false);
  assert.equal(made.secrets.has(bearerName(second.id)), true);
});

test("the page is told when each client was made, the door never; a client from before that was kept shows none", async () => {
  const { run } = world();
  const digest = "0".repeat(64);
  const exit = await run(
    Effect.gen(function* dated() {
      // A client kept before connect kept when it was made: its record has no date.
      yield* call(stateSet, {
        key: "old",
        scope: "connect.mcp-clients",
        value: { digest, id: "old", label: "Old laptop" },
      });
      const created = yield* mcpClientsCreateLive.handler({ label: "Laptop" });
      const shown = yield* mcpClientsShownLive.handler({});
      const listed = yield* mcpClientsListLive
        .handler({})
        .pipe(asWorker("mcp-server"));
      return { created, listed, shown };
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
