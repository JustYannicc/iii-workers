import assert from "node:assert/strict";

import { Effect } from "effect";
import { test } from "vitest";

import type { BudgetRequest, BudgetStore } from "../src/request-budget.ts";
import {
  allowance,
  create,
  first,
  fixture,
  outside,
  paid,
  second,
} from "./request-budget-fixture.ts";

const throttle = { kind: "rejected", retryAfterSeconds: 5 } as const;

test("only a definite rejection retries, with a fresh ticket, debit and final permission", async ({
  onTestFinished,
}) => {
  const a = allowance(3);
  onTestFinished(a.close);
  const f = fixture(a.store, [first, second, paid, outside]);
  const original = create(false);
  const checked = original.body.toString();
  const order: string[] = [];
  f.control.current = (ticket) => {
    order.push("permit");
    queueMicrotask(() => {
      order.push("later");
    });
    return f.control.routes.find((route) => route.account === ticket.account);
  };
  f.control.reply = ({ ticket }) => {
    order.push("send");
    assert.equal(a.debits().at(-1)?.id, ticket.id);
    original.body.fill(0);
    return throttle;
  };
  assert.deepEqual(await f.run(original), {
    kind: "forwarded",
    value: throttle,
  });
  assert.deepEqual(order, [
    "permit",
    "send",
    "later",
    "permit",
    "send",
    "later",
  ]);
  assert.deepEqual(
    f.sent.map(({ ticket, request }) => [ticket.account, request.body]),
    [
      ["a", checked],
      ["b", checked],
    ]
  );
  const debits = a.debits();
  assert.deepEqual(
    debits.map(({ kind, retry }) => [kind, retry]),
    [
      ["prepare", false],
      ["prepare", true],
    ]
  );
  assert.equal(new Set(debits.map(({ id }) => id)).size, 2);
});

test("a generation succeeds on a second scoped account after a definite rejection", async ({
  onTestFinished,
}) => {
  const a = allowance(2);
  onTestFinished(a.close);
  const f = fixture(a.store);
  f.control.reply = ({ ticket }) =>
    ticket.attempt === 1 ? throttle : { kind: "completed" };
  assert.deepEqual(await f.run(create()), {
    kind: "forwarded",
    value: { kind: "completed" },
  });
  assert.deepEqual(
    f.sent.map(({ ticket }) => ticket.account),
    ["a", "b"]
  );
  assert.deepEqual(
    a.debits(),
    f.sent.map(({ ticket }, index) => ({
      id: ticket.id,
      kind: "generate",
      retry: index === 1,
    }))
  );
  assert.deepEqual(await f.run(create()), { kind: "exhausted" });
});

test.for([
  [1, second, "exhausted"],
  [2, paid, "refused"],
  [2, outside, "denied"],
] as const)(
  "refuses a retry on exhaustion or fallback outside the quota scope %#",
  async ([slots, alternative, kind], { onTestFinished }) => {
    const a = allowance(slots);
    onTestFinished(a.close);
    const f = fixture(a.store, [first, alternative]);
    f.control.reply = () => throttle;
    assert.deepEqual(await f.run(create()), { kind });
    assert.deepEqual(
      f.sent.map(({ ticket }) => ticket.account),
      ["a"]
    );
    assert.equal(a.debits().length, 1);
  }
);

test.for(["unknown", "cancel", "policy"])(
  "withholds the send after debit on %s",
  async (reason, { onTestFinished }) => {
    const a = allowance(1);
    onTestFinished(a.close);
    const stop = new AbortController();
    const store: BudgetStore = {
      read: a.store.read,
      swap: (expected, next) =>
        a.store.swap(expected, next).pipe(
          Effect.flatMap((committed) => {
            if (reason === "unknown") {
              return Effect.fail("lost");
            }
            if (reason === "cancel") {
              stop.abort();
            } else {
              f.control.routes = [second];
            }
            return Effect.succeed(committed);
          })
        ),
    };
    const f = fixture(store);
    assert.deepEqual(await f.run(create(), stop.signal), {
      kind: reason === "cancel" ? "cancelled" : "unavailable",
    });
    assert.deepEqual(await f.run(create()), { kind: "exhausted" });
    assert.equal(a.debits().length, 1);
    assert.deepEqual(f.sent, []);
  }
);

test.for([
  undefined,
  second,
  { ...first, provider: "other" },
  { ...first, model: "other" },
  { ...first, billing: "metered" } as const,
  { ...first, inactive: true },
  { ...first, connected: false },
  { ...first, healthy: false },
  first,
])(
  "refuses stale ownership, changed bindings or cancellation at final permission %#",
  async (route, { onTestFinished }) => {
    const a = allowance(1);
    onTestFinished(a.close);
    const f = fixture(a.store);
    const stop = new AbortController();
    f.control.current = () => {
      if (route === first) {
        stop.abort();
      }
      return route;
    };
    assert.deepEqual(await f.run(create(), stop.signal), {
      kind: "unavailable",
    });
    assert.equal(a.debits().length, 1);
    assert.deepEqual(f.sent, []);
  }
);

test("a send with an unknown outcome never triggers another attempt", async ({
  onTestFinished,
}) => {
  const a = allowance(2);
  onTestFinished(a.close);
  const f = fixture(a.store);
  f.control.reply = () => {
    throw new Error("lost reply");
  };
  assert.deepEqual(await f.run(create()), { kind: "unavailable" });
  assert.equal(f.sent.length, 1);
  assert.equal(a.debits().length, 1);
});

test("bounded discovery stays local and invalid messages consume nothing", async ({
  onTestFinished,
}) => {
  const a = allowance(1);
  onTestFinished(a.close);
  const f = fixture(a.store, []);
  const discovery: BudgetRequest = {
    method: "GET",
    target: "/v1/models",
    transport: "http",
    body: Buffer.alloc(0),
  };
  assert.deepEqual(await f.run(discovery), {
    kind: "models",
    models: ["version"],
  });
  assert.deepEqual(await f.run(discovery), { kind: "exhausted" });
  const denied = { kind: "denied" };
  assert.deepEqual(await f.run({ ...create(), transport: "binary" }), denied);
  assert.deepEqual(await f.run({ ...create(), target: "/v1/other" }), denied);
  f.control.routes = [first];
  assert.deepEqual(
    await f.run({
      ...create(),
      body: Buffer.from(
        '{"type":"response.create","model":"version","model":"version"}'
      ),
    }),
    denied
  );
  assert.deepEqual(
    a.debits().map(({ kind }) => kind),
    ["discover"]
  );
  assert.deepEqual(f.sent, []);
});
