// Clients of the engine's signed-in listener: kept apart from the MCP door's, answered to
// client-auth alone, with their exact functions; anything malformed or shared is left out whole.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect, Exit, Layer, Option, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, CallFailed, CurrentInvocation, serve } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { engineClientsList } from "../src/contracts.ts";
import {
  engineBearerName,
  engineClientsCreateLive,
  engineClientsListLive,
  engineClientsRevokeLive,
} from "../src/engine-clients.ts";
import { mcpClientsListLive } from "../src/mcp-clients.ts";
import { makeWorld, open } from "./harness.ts";

const asWorker =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::engine-clients::list",
      invocationId: "test",
      within: undefined,
    });

const world = () => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  return { made, run: opened.run };
};

/** A record as a test writes it straight into a store, broken ones included. */
interface Stored {
  readonly digest: string;
  readonly doors?: readonly string[];
  readonly functions?: readonly string[];
  readonly id: string;
  readonly label: string;
  readonly scope?: readonly {
    readonly account: string;
    readonly service: string;
  }[];
}

const keep = (scope: string, key: string, value: Stored) =>
  call(stateSet, { key, scope, value });

const digestOf = (bearer: string) =>
  createHash("sha256").update(bearer, "ascii").digest("hex");

test("a client's bearer goes to the secret store, and client-auth alone reads its digest and functions", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* engine() {
      const created = yield* engineClientsCreateLive.handler({
        functions: [
          "secrets::lend::ask",
          "secrets::lend::get",
          "secrets::lend::ask",
        ],
        label: "T3 lender",
      });
      const listed = yield* engineClientsListLive
        .handler({ supports_functions: true })
        .pipe(asWorker("client-auth"));
      const door = yield* engineClientsListLive
        .handler({ supports_functions: true })
        .pipe(asWorker("mcp-server"), Effect.exit);
      const stranger = yield* engineClientsListLive
        .handler({ supports_functions: true })
        .pipe(asWorker("gateway"), Effect.exit);
      // The MCP door never sees an engine client.
      const mcp = yield* mcpClientsListLive
        .handler({})
        .pipe(asWorker("mcp-server"));
      return { created, door, listed, mcp, stranger };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { created, door, listed, mcp, stranger } = exit.value;
  assert.deepEqual(created, { id: "t3-lender", label: "T3 lender" });
  const bearer = made.secrets.get(engineBearerName("t3-lender"));
  assert.match(bearer ?? "", /^[0-9a-f]{64}$/u);
  assert.deepEqual(listed.clients, [
    {
      digest: digestOf(bearer ?? ""),
      functions: ["secrets::lend::ask", "secrets::lend::get"],
      id: "t3-lender",
    },
  ]);
  for (const refused of [door, stranger]) {
    assert.ok(Exit.isFailure(refused));
    assert.match(String(refused.cause), /NotOwnerOf/u);
  }
  assert.deepEqual(mcp.clients, []);
});

test("leaves out records that are not the engine's, broken, scoped without support, or share a digest", async () => {
  const { run } = world();
  const good = digestOf("a".repeat(64));
  const shared = digestOf("b".repeat(64));
  const exit = await run(
    Effect.gen(function* sorted() {
      const scope = "connect.engine-clients";
      const base = { doors: ["engine"], functions: ["secrets::lend::ask"] };
      yield* keep(scope, "good", {
        ...base,
        digest: good,
        id: "good",
        label: "Good",
      });
      yield* keep(scope, "mcp-only", {
        ...base,
        digest: digestOf("c".repeat(64)),
        doors: ["mcp"],
        id: "mcp-only",
        label: "MCP only",
      });
      yield* keep(scope, "pattern", {
        ...base,
        digest: digestOf("d".repeat(64)),
        functions: ["secrets::lend::*"],
        id: "pattern",
        label: "Pattern",
      });
      yield* keep(scope, "none", {
        ...base,
        digest: digestOf("e".repeat(64)),
        functions: [],
        id: "none",
        label: "None",
      });
      yield* keep(scope, "scoped", {
        ...base,
        digest: digestOf("f".repeat(64)),
        id: "scoped",
        label: "Scoped",
        scope: [{ account: "a", service: "github" }],
      });
      yield* keep(scope, "twin-1", {
        ...base,
        digest: shared,
        id: "twin-1",
        label: "Twin",
      });
      // The same digest held by an MCP door client: the engine record is left out here.
      yield* keep("connect.mcp-clients", "twin-2", {
        digest: shared,
        id: "twin-2",
        label: "Twin door",
      });
      // And one held by a door client with a list.
      yield* keep(scope, "twin-3", {
        ...base,
        digest: digestOf("9".repeat(64)),
        id: "twin-3",
        label: "Twin of a held one",
      });
      yield* keep("connect.mcp-clients-bounded", "twin-4", {
        digest: digestOf("9".repeat(64)),
        functions: ["swiss-open-data::holidays::list"],
        id: "twin-4",
        label: "Held door",
      });
      const plain = yield* engineClientsListLive
        .handler({ supports_functions: true })
        .pipe(asWorker("client-auth"));
      const scoping = yield* engineClientsListLive
        .handler({ supports_functions: true, supports_scope: true })
        .pipe(asWorker("client-auth"));
      return { plain, scoping };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { plain, scoping } = exit.value;
  assert.deepEqual(
    plain.clients.map(({ id }) => id),
    ["good"]
  );
  assert.deepEqual(scoping.clients.map(({ id }) => id).toSorted(), [
    "good",
    "scoped",
  ]);
});

test("a client taken back is gone at once, and the MCP door's clients keep reading as before", async () => {
  const { made, run } = world();
  const old = digestOf("9".repeat(64));
  const exit = await run(
    Effect.gen(function* revoke() {
      // A door client from before engine clients existed: no doors, no functions.
      yield* keep("connect.mcp-clients", "laptop", {
        digest: old,
        id: "laptop",
        label: "Laptop",
      });
      const created = yield* engineClientsCreateLive.handler({
        functions: ["secrets::lend::ask"],
        label: "Phone",
      });
      const revoked = yield* engineClientsRevokeLive.handler({
        id: created.id,
      });
      const again = yield* engineClientsRevokeLive.handler({ id: created.id });
      const listed = yield* engineClientsListLive
        .handler({ supports_functions: true })
        .pipe(asWorker("client-auth"));
      const door = yield* mcpClientsListLive
        .handler({})
        .pipe(asWorker("mcp-server"));
      return { again, created, door, listed, revoked };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { again, created, door, listed, revoked } = exit.value;
  assert.equal(revoked.revoked, true);
  assert.equal(again.revoked, false);
  assert.deepEqual(listed.clients, []);
  assert.equal(made.secrets.has(engineBearerName(created.id)), false);
  assert.deepEqual(door.clients, [
    { digest: old, id: "laptop", label: "Laptop" },
  ]);
});

test("a served list counts a record that no longer decodes as broken, and its digest as held", async () => {
  const events: WideEvent[] = [];
  const made = makeWorld({
    caller: { worker: "client-auth" },
    onEvent: (event) => {
      events.push(event);
    },
  });
  const live = serve(engineClientsListLive).pipe(
    Layer.provideMerge(made.layer)
  );
  const shared = digestOf("7".repeat(64));
  const good = digestOf("6".repeat(64));
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* served() {
      const scope = "connect.engine-clients";
      const base = { doors: ["engine"], label: "Client" };
      yield* keep(scope, "good", {
        ...base,
        digest: good,
        functions: ["secrets::lend::ask"],
        id: "good",
      });
      yield* keep(scope, "empty", {
        ...base,
        digest: digestOf("5".repeat(64)),
        functions: [],
        id: "empty",
      });
      // No functions at all: the record does not decode, yet its digest is still held.
      yield* keep(scope, "missing", { ...base, digest: shared, id: "missing" });
      yield* keep(scope, "twin", {
        ...base,
        digest: shared,
        functions: ["secrets::lend::ask"],
        id: "twin",
      });
      return yield* call(engineClientsList, { supports_functions: true });
    }).pipe(Effect.provide(live))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    exit.value.clients.map(({ id }) => id),
    ["good"]
  );
  const servedBy = Schema.decodeUnknownOption(
    Schema.Struct({ iii: Schema.Struct({ function: Schema.String }) })
  );
  const listed = events.find((event) =>
    Option.exists(
      servedBy(event),
      ({ iii }) => iii.function === "connect::engine-clients::list"
    )
  );
  assert.deepEqual(listed?.connect, {
    engine_clients: { answered: 1, left_out: { broken: 2, shared_digest: 1 } },
  });
  const text = JSON.stringify(events);
  for (const digest of [good, shared]) {
    assert.ok(!text.includes(digest), "a digest on a wide event");
  }
  assert.ok(
    !text.includes("secrets::lend::ask"),
    "a function list on a wide event"
  );
});

test("a record that no longer decodes can still be taken back, with its bearer", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* undecodable() {
      yield* keep("connect.engine-clients", "old", {
        digest: digestOf("4".repeat(64)),
        id: "old",
        label: "Old",
      });
      const revoked = yield* engineClientsRevokeLive.handler({ id: "old" });
      const again = yield* engineClientsRevokeLive.handler({ id: "old" });
      return { again, revoked };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.revoked.revoked, true);
  assert.equal(exit.value.again.revoked, false);
  assert.equal(made.secrets.has(engineBearerName("old")), false);
});

test("a failed read takes nothing back: the record and its bearer stay until a read succeeds", async () => {
  let failReads = false;
  const made = makeWorld({}, (asked, proceed) =>
    failReads && asked.functionId === stateGet.id
      ? Effect.fail(
          new CallFailed({
            code: "TIMEOUT",
            functionId: stateGet.id,
            message: "state did not answer",
          })
        )
      : proceed
  );
  const opened = open(made);
  onTestFinished(opened.close);
  const created = await opened.run(
    engineClientsCreateLive.handler({
      functions: ["secrets::lend::ask"],
      label: "Phone",
    })
  );
  assert.ok(Exit.isSuccess(created), String(created));
  const { id } = created.value;
  failReads = true;
  const failed = await opened.run(engineClientsRevokeLive.handler({ id }));
  assert.ok(Exit.isFailure(failed));
  assert.equal(made.secrets.has(engineBearerName(id)), true);
  failReads = false;
  const listed = await opened.run(
    engineClientsListLive
      .handler({ supports_functions: true })
      .pipe(asWorker("client-auth"))
  );
  assert.ok(Exit.isSuccess(listed));
  assert.deepEqual(
    listed.value.clients.map((client) => client.id),
    [id]
  );
  const revoked = await opened.run(engineClientsRevokeLive.handler({ id }));
  assert.ok(Exit.isSuccess(revoked));
  assert.equal(revoked.value.revoked, true);
  assert.equal(made.secrets.has(engineBearerName(id)), false);
});
