import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { privateSql } from "iii-effect-adapters/private-sql";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import type { Route } from "pool-routing";
import { test } from "vitest";

import { routerWithStore } from "../src/routing/router.ts";
import { authorization } from "../src/team/dispatch.ts";
import { parseInference } from "../src/team/request.ts";
import { teamDoor } from "../src/team/transport.ts";
import type { Refusal } from "../src/team/transport.ts";
import { replayStore } from "./routing-shadow.ts";

const now = 100_000;
const route: Route = {
  account: "one",
  provider: "lab",
  model: "version",
  aliases: [],
  billing: "quota",
  connected: true,
  healthy: true,
  maxStreams: 1,
  restriction: null,
  observedAt: now,
  windows: [
    {
      bucket: "requests",
      unit: "requests",
      kind: "quota",
      shared: false,
      limit: 10,
      remaining: 10,
      observedAt: now,
      resetAt: now + 60_000,
      periodMs: 60_000,
    },
  ],
};

interface Refused {
  readonly kind: "denial" | "throttle";
  readonly database: ReturnType<typeof databaseInMemory>;
}

const run = async <A, E>(
  task: Effect.Effect<A, E, SqlClient.SqlClient>,
  signal: AbortSignal,
  environment: Layer.Layer<SqlClient.SqlClient>
) =>
  await Effect.runPromise(
    TestClock.setTime(now).pipe(
      Effect.andThen(task),
      Effect.provide(environment)
    ),
    { signal }
  );

type Stop =
  | "authorize"
  | "admission"
  | "readiness"
  | "relay readiness"
  | "transaction"
  | "denied"
  | "relay"
  | "inventory"
  | "catalog";

const fixture = (stop?: Stop, refused?: Refused) => {
  let stopped = false;
  const calls: (string | Refusal)[] = [];
  const record = async (step: string | Refusal) => {
    calls.push(step);
    if (step !== stop) {
      return;
    }
    const pending = Promise.withResolvers<undefined>();
    queueMicrotask(() => {
      stopped = true;
      calls.push("stop");
      pending.resolve(undefined);
    });
    await pending.promise;
  };

  const recordStep = (name: string) =>
    Effect.promise(async (): Promise<undefined> => {
      await record(name);
    });
  const environment = Layer.merge(
    TestClock.layer(),
    refused
      ? Layer.merge(sqlLayer(), refused.database.layer)
      : sqlLayer({ dialect: "postgres" })
  ).pipe(
    Layer.provide(
      testLayer({
        // The transaction is open, but the caller is still waiting for its id.
        intercept: ({ functionId }, proceed) =>
          functionId === "database::beginTransaction"
            ? proceed.pipe(Effect.tap(() => recordStep("transaction")))
            : proceed,
      })
    )
  );
  let admitted = false;
  const options = {
    pool: "test",
    grantExclusions: Effect.succeed(refused?.kind === "denial" ? [route] : []),
    generation: 1,
    check: Effect.void,
    key: Redacted.make(randomUUID()),
    maxQueue: 1,
    maxWaitMs: 5000,
    pinMs: 300_000,
    maxAgeMs: 60_000,
    inventory: Effect.promise(async () => {
      await record(admitted ? "inventory" : "initial inventory");
      return [route];
    }),
  };
  const router = routerWithStore(options, replayStore(options));
  const checks = [
    "authorize",
    "admission",
    refused?.kind === "denial" ? "denial verification" : "relay",
    "readmission",
  ];
  const authorize = authorization({
    access: {
      verify: async () => {
        await record(checks.shift() ?? "extra verification");
        return {
          caller: "one",
          credential: "credential",
          team: "team",
          maxConcurrent: 1,
          admin: false,
          expiresAt: now + 60_000,
          entitlements: [],
        };
      },
    },
    restored: Effect.promise(async () => {
      await record(admitted ? "relay readiness" : "readiness");
      return true;
    }),
    check: recordStep("lease"),
    router: {
      ...router,
      checkDispatch: (...args) => {
        calls.push("checkDispatch");
        return router.checkDispatch(...args);
      },
      finish: (ticket, outcome, onFinish) => {
        calls.push(outcome.kind);
        return router.finish(ticket, outcome, onFinish);
      },
    },
    outbox: {
      begin: () =>
        Effect.sync((): undefined => {
          admitted = true;
          calls.push("begin");
        }),
      finish: (_id, status, _usage, stage) =>
        Effect.gen(function* finish() {
          const entry = stage ?? status;
          if (refused) {
            const sql = Option.getOrThrow(
              yield* Effect.serviceOption(SqlClient.SqlClient)
            );
            yield* sql`INSERT INTO deliveries (entry) VALUES (${entry})`.pipe(
              privateSql
            );
          }
          return yield* recordStep(entry);
        }),
    },
    proxy: {
      dispatch: async () => {
        await record("proxy");
        if (refused?.kind === "throttle") {
          return new Response(null, {
            status: 429,
            headers: { "retry-after": "7" },
          });
        }
        return Response.json({ usage: { input_tokens: 1, output_tokens: 2 } });
      },
    },
    readCatalog: async (principal, signal) => {
      await record("catalog");
      return await run(router.discover(principal), signal, environment);
    },
    reserve: { tokens: 10, micros: 10, basisPoints: 10 },
    fault: (phase) =>
      stopped ? recordStep(phase) : Effect.die(new Error(phase)),
    stopped: () => stopped,
    run: async (task, signal) => await run(task, signal, environment),
  });
  return { authorize, calls, record };
};

const dispatch = async (stop?: Stop, refused?: Refused) => {
  const { authorize, calls, record } = fixture(stop, refused);
  const { signal } = new AbortController();
  const session = await authorize(randomUUID(), signal);
  const input = parseInference(
    "/v1/responses",
    Buffer.from(JSON.stringify({ model: route.model })),
    false
  );
  assert.ok(input);
  const result = await session.dispatch(input, {
    signal,
    write: async () => {
      await Promise.resolve();
    },
  });
  await record(result ?? "success");
  return calls;
};

const admission = ["authorize", "admission"];
const ready = [
  ...admission,
  "readiness",
  "initial inventory",
  "begin",
  "relay readiness",
];
const relay = [...ready, "lease", "relay"];
const permit = [...relay, "checkDispatch", "inventory"];
const sent = [...permit, "proxy", "completed", "ok", "success"];
const unavailable = { code: "unavailable", status: 503 };
const unsent = ["never_dispatched", "denied", unavailable];

test("a stop during admission verification prevents the readiness check", async () => {
  assert.deepEqual(await dispatch(), sent);
  // Once readiness starts it can finish, but its result cannot admit a turn.
  assert.deepEqual(await dispatch("readiness"), [
    ...admission,
    "readiness",
    "stop",
    unavailable,
  ]);
  assert.deepEqual(await dispatch("admission"), [
    ...admission,
    "stop",
    unavailable,
  ]);
});

test("a stop during relay verification prevents the dispatch check and inventory read", async () => {
  assert.deepEqual(await dispatch(), sent);
  // An inventory read already inside checkDispatch completes. The final stop
  // check still keeps the request off the wire and releases the hold.
  assert.deepEqual(await dispatch("inventory"), [...permit, "stop", ...unsent]);
  assert.deepEqual(await dispatch("relay"), [...relay, "stop", ...unsent]);
});

test("a stop during relay readiness prevents the lease read and leaves the attempt unsent", async () => {
  assert.deepEqual(await dispatch(), sent);
  assert.deepEqual(await dispatch("relay readiness"), [
    ...ready,
    "stop",
    ...unsent,
  ]);
});

const refusal = async (kind: Refused["kind"], stop?: Stop) => {
  const database = databaseInMemory();
  try {
    database.main.exec("CREATE TABLE deliveries (entry TEXT)");
    const calls = await dispatch(stop, { kind, database });
    assert.equal(database.open.size, 0);
    const committed = database.main
      .prepare("SELECT entry FROM deliveries ORDER BY rowid")
      .all()
      .map((row) => row.entry);
    return {
      calls,
      committed,
      transactions: database.calls.map(({ id }) => id),
    };
  } finally {
    database.main.close();
  }
};

const denial = [
  ...admission,
  "readiness",
  "initial inventory",
  "denial verification",
  "readiness",
  "initial inventory",
  "transaction",
];
const written = [...denial, "lease", "begin", "denied"];
const capacity = { code: "capacity", status: 429, retryAfterSeconds: 1 };
const begin = "database::beginTransaction";
const write = "database::transactionExecute";
const commit = "database::commitTransaction";
const rollback = "database::rollbackTransaction";
const denied = {
  calls: [...written, "lease", capacity],
  committed: ["denied"],
  transactions: [begin, write, commit],
};

test("a stop while opening a denial transaction prevents its first lease read and rolls back", async () => {
  assert.deepEqual(await refusal("denial"), denied);
  assert.deepEqual(await refusal("denial", "transaction"), {
    calls: [...denial, "stop", "settlement_failed", unavailable],
    committed: [],
    transactions: [begin, rollback],
  });
});

test("a stop while finishing a denial prevents its final lease read and rolls back the write", async () => {
  assert.deepEqual(await refusal("denial"), denied);
  assert.deepEqual(await refusal("denial", "denied"), {
    calls: [...written, "stop", "settlement_failed", unavailable],
    committed: [],
    transactions: [begin, write, rollback],
  });
});

test("a stop while opening the terminal throttle transaction prevents its lease read and rolls back", async () => {
  const throttle = [
    ...permit,
    "proxy",
    "reselecting",
    "readmission",
    "relay readiness",
    "inventory",
    "transaction",
  ];
  assert.deepEqual(await refusal("throttle"), {
    calls: [
      ...throttle,
      "lease",
      "throttled",
      { ...capacity, retryAfterSeconds: 7 },
    ],
    committed: ["reselecting", "throttled"],
    transactions: ["database::execute", begin, write, commit],
  });
  assert.deepEqual(await refusal("throttle", "transaction"), {
    calls: [...throttle, "stop", "retry_unknown", unavailable],
    committed: ["reselecting"],
    transactions: ["database::execute", begin, rollback],
  });
});

const unexpected = (): never => {
  throw new Error("Unexpected control route");
};
const discover = async (stop?: Stop) => {
  const { authorize, calls } = fixture(stop);
  const door = teamDoor({
    authorize,
    access: unexpected,
    console: unexpected,
    health: unexpected,
    totalMs: 60_000,
  });
  try {
    door.server.listen(0, "127.0.0.1");
    await once(door.server, "listening");
    const address = Schema.decodeUnknownSync(
      Schema.Struct({ port: Schema.Int })
    )(door.server.address());
    const response = await fetch(`http://127.0.0.1:${address.port}/v1/models`, {
      headers: { authorization: `Bearer ${randomUUID()}` },
    });
    return { calls, status: response.status, body: await response.json() };
  } finally {
    door.close();
  }
};

test("a stop during discovery authorization returns 503 before reading the catalog", async () => {
  const listed = {
    calls: ["authorize", "catalog", "initial inventory"],
    status: 200,
    body: {
      object: "list",
      data: [{ id: route.model, object: "model", owned_by: route.provider }],
    },
  };
  assert.deepEqual(await discover(), listed);
  // Discovery checks only before starting the read. A pending catalog can still answer.
  assert.deepEqual(await discover("catalog"), {
    ...listed,
    calls: ["authorize", "catalog", "stop", "initial inventory"],
  });
  assert.deepEqual(await discover("authorize"), {
    calls: ["authorize", "stop"],
    status: 503,
    body: { error: { code: "unavailable", message: "unavailable" } },
  });
});
