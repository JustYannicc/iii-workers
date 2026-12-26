import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { Schema } from "effect";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { test } from "vitest";

import { parseInference } from "../src/team/request.ts";
import { teamDoor } from "../src/team/transport.ts";
import { fixture, route } from "./team-dispatch-fixture.ts";
import type { Stop, Refused } from "./team-dispatch-fixture.ts";

const dispatch = async (stop?: Stop, refused?: Refused) => {
  const { authorize, calls, record, holds } = fixture(stop, refused);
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
  if (refused?.kind === "paid") {
    assert.equal(await holds(), 0);
  }
  return calls;
};

// The accounts are checked before the turn, and again before the send.
const checked = ["authorize", "readiness"];
const admission = [...checked, "admission"];
const ready = [...admission, "initial inventory", "begin", "relay readiness"];
const relay = [...ready, "lease", "relay"];
const permit = [...relay, "checkDispatch", "inventory"];
const sent = [...permit, "proxy", "completed", "ok", "success"];
const unavailable = { code: "unavailable", status: 503 };
const unsent = ["never_dispatched", "failed", unavailable];

test("a stop during the readiness check or admission verification prevents an inventory read", async () => {
  assert.deepEqual(await dispatch(), sent);
  // Once readiness starts it can finish, but its result cannot admit a turn.
  assert.deepEqual(await dispatch("readiness"), [
    ...checked,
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
  "initial inventory",
  "denial verification",
  "initial inventory",
  "transaction",
];
const written = [...denial, "lease", "begin", "failed"];
const capacity = { code: "capacity", status: 429, retryAfterSeconds: 1 };
const begin = "database::beginTransaction";
const write = "database::transactionExecute";
const commit = "database::commitTransaction";
const rollback = "database::rollbackTransaction";
const denied = {
  calls: [
    ...written,
    "lease",
    { code: "inventory_unavailable", status: 503, retryAfterSeconds: 5 },
  ],
  committed: ["failed"],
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
  assert.deepEqual(await refusal("denial", "failed"), {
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
    "relay readiness",
    "readmission",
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
const discover = async (stop?: Stop, refused?: Refused) => {
  const { authorize, calls } = fixture(stop, refused);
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
    calls: ["authorize", "readiness", "catalog", "initial inventory"],
    status: 200,
    body: {
      object: "list",
      data: [{ id: route.model, object: "model", owned_by: route.provider }],
    },
  };
  assert.deepEqual(await discover(), listed);
  assert.deepEqual(await discover("readiness"), {
    calls: ["authorize", "readiness", "stop"],
    status: 503,
    body: { error: { code: "unavailable", message: "unavailable" } },
  });
  // A catalog read already in progress can still answer.
  assert.deepEqual(await discover("catalog"), {
    ...listed,
    calls: ["authorize", "readiness", "catalog", "stop", "initial inventory"],
  });
  assert.deepEqual(await discover("authorize"), {
    calls: ["authorize", "stop"],
    status: 503,
    body: { error: { code: "unavailable", message: "unavailable" } },
  });
});

test("the model list omits a metered-only model", async () => {
  const database = databaseInMemory();
  try {
    const response = await discover(undefined, { kind: "paid", database });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { object: "list", data: [] });
  } finally {
    database.main.close();
  }
});

test("a metered-only model is unavailable without holds or denial writes", async () => {
  const result = await refusal("paid");
  assert.deepEqual(result.calls, [
    ...admission,
    "initial inventory",
    { code: "model_unavailable", status: 404 },
  ]);
  assert.deepEqual(result.committed, []);
  assert.deepEqual(result.transactions, []);
});

test("a retry on the same account preserves the upstream throttle and never begins a second attempt", async () => {
  const result = await refusal("same");
  assert.equal(result.calls.filter((item) => item === "proxy").length, 1);
  assert.equal(result.calls.filter((item) => item === "begin").length, 1);
  assert.deepEqual(result.calls.at(-1), { ...capacity, retryAfterSeconds: 7 });
  assert.deepEqual(result.committed, ["reselecting", "throttled"]);
});
