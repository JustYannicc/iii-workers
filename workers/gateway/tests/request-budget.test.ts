import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { RequestBudget, withRequestBudget } from "../src/request-budget.ts";
import type {
  Attempt,
  BudgetRequest,
  BudgetStore,
  QuotaRequest,
} from "../src/request-budget.ts";

const attempt = (
  retry = false,
  signal = new AbortController().signal
): Attempt => ({ id: randomUUID(), retry, signal });
const create = (extra: typeof Schema.JsonObject.Type = {}): BudgetRequest => ({
  transport: "text",
  method: "GET",
  target: "/v1/responses",
  body: Buffer.from(
    JSON.stringify({ type: "response.create", model: "a", input: [], ...extra })
  ),
});
const messages: BudgetRequest = {
  transport: "http",
  method: "POST",
  target: "/v1/messages?beta=true",
  body: Buffer.from(
    JSON.stringify({ model: "b", messages: [], stream: true, max_tokens: 16 })
  ),
};
const discover: BudgetRequest = {
  transport: "http",
  method: "GET",
  target: "/v1/models",
  body: Buffer.alloc(0),
};
const budget = (requests: number, discovery = 1) =>
  ({
    requests,
    discovery,
    routes: [
      { endpoint: "/v1/responses", model: "a", billing: "quota" },
      { endpoint: "/v1/messages", model: "b", billing: "quota" },
    ],
    debits: [],
  }) satisfies typeof RequestBudget.Type;
const decode = Schema.decodeSync(Schema.fromJsonString(RequestBudget));

// Independent readers see snapshots. Yield before CAS so competing sends
// have to resolve stale reads, even on a single event loop.
const fixture = (initial: string) => {
  let saved = initial;
  let conflicts = 0;
  const sent: QuotaRequest[] = [];
  const connect = (): BudgetStore => ({
    read: Effect.sync(() => saved),
    swap: (expected, next) =>
      Effect.gen(function* compare() {
        yield* Effect.yieldNow;
        if (expected !== saved) {
          conflicts += 1;
          return false;
        }
        saved = next;
        return true;
      }),
  });
  const forward = (request: QuotaRequest) =>
    Effect.sync(() => {
      assert.equal(request.billing, "quota");
      sent.push(request);
    });
  const run = async (
    request: BudgetRequest,
    ticket = attempt(),
    store = connect()
  ) =>
    await Effect.runPromise(withRequestBudget(store, ticket, request, forward));
  const kind = async (
    request: BudgetRequest,
    ticket = attempt(),
    store = connect()
  ) => {
    const result = await run(request, ticket, store);
    return result.kind;
  };
  return {
    connect,
    kind,
    forward,
    run,
    sent,
    snapshot: () => saved,
    conflicts: () => conflicts,
    debits: () => decode(saved).debits,
  };
};

test("preparation, continuation, repeated event IDs, retries and Messages share one allowance", async () => {
  const f = fixture(JSON.stringify(budget(6)));
  const prepare = create({ generate: false });
  const generate = create({ event_id: "same", generate: true });
  const continuation = create({
    previous_response_id: "prior",
    input: [{ type: "function_call_output" }],
  });
  await Effect.runPromise(
    Effect.forEach(
      [prepare, generate, continuation, messages, prepare],
      (request) => withRequestBudget(f.connect(), attempt(), request, f.forward)
    )
  );
  assert.equal(await f.kind(generate, attempt(true)), "forwarded");
  assert.equal(await f.kind(messages), "exhausted");
  assert.equal(await f.kind(prepare), "exhausted");
  assert.deepEqual(
    f.debits().map(({ kind }) => kind),
    ["prepare", "generate", "generate", "messages", "prepare", "generate"]
  );
  assert.equal(f.debits().at(-1)?.retry, true);
  assert.equal(f.sent.length, 6);
  assert.equal(f.sent[2]?.body, continuation.body.toString());
  assert.equal(f.sent[3]?.target, messages.target);
  assert.doesNotMatch(f.snapshot(), /prior|same|function_call_output/u);
});

test("racing readers cannot spend the last slot twice or reuse an internal reservation", async () => {
  const f = fixture(JSON.stringify(budget(2)));
  const ticket = attempt();
  const first = await Promise.all([
    f.run(create(), ticket),
    f.run(create(), ticket),
  ]);
  assert.deepEqual(first.map((entry) => entry.kind).toSorted(), [
    "forwarded",
    "replay",
  ]);
  const last = await Promise.all(
    Array.from(
      { length: 16 },
      async (_, index) =>
        await f.run(index % 2 === 0 ? create({ generate: false }) : messages)
    )
  );
  assert.equal(last.filter((entry) => entry.kind === "exhausted").length, 15);
  assert.ok(f.conflicts() > 0);
  assert.equal(f.sent.length, 2);
  const restarted = fixture(f.snapshot());
  assert.equal(await restarted.kind(create(), ticket), "replay");
  assert.equal(await restarted.kind(messages), "exhausted");
  assert.equal(restarted.sent.length, 0);
});

test("only bounded local discovery sees the allowed models", async () => {
  const f = fixture(JSON.stringify(budget(1)));
  const results = await Promise.all([f.run(discover), f.run(discover)]);
  assert.deepEqual(
    results.find((entry) => entry.kind === "models"),
    { kind: "models", models: ["a", "b"] }
  );
  assert.equal(results.filter((entry) => entry.kind === "exhausted").length, 1);
  assert.equal(f.sent.length, 0);
  assert.equal(
    await f.kind({ ...messages, target: "/v1/messages" }),
    "forwarded"
  );
  assert.deepEqual(
    f.debits().map(({ kind }) => kind),
    ["discover", "messages"]
  );
});

test("unsupported paths, frames, overrides and mismatched models never reach dispatch", async () => {
  const f = fixture(JSON.stringify(budget(1)));
  const invalid = [
    { ...create(), body: Buffer.alloc(0) },
    { ...create(), transport: "binary" },
    { ...create(), transport: "http", method: "POST" },
    { ...create(), target: "/v1/responses?model=b" },
    { ...messages, target: "/v1/messages/count_tokens" },
    { ...messages, target: "/v1/messages?beta=true&key=other" },
    { ...messages, body: Buffer.from('{"model":"a"}') },
    { ...discover, target: "/v1/iii/limits" },
    { ...discover, body: messages.body },
    {
      ...create(),
      body: Buffer.from('{"type":"response.create","model":"a","model":"b"}'),
    },
    { ...create(), body: Buffer.from([255]) },
    create({ model: "b" }),
    create({ model: "a(low)" }),
    create({ type: "response.append" }),
    create({ type: "response.cancel" }),
    create({ generate: 0 }),
    create({ metered: true }),
    create({ service_tier: "priority" }),
    create({ extra_body: { model: "b" } }),
    create({ tools: [{ type: "web_search", name: "search" }] }),
  ] satisfies BudgetRequest[];
  await Promise.all(
    invalid.map(async (request) => {
      assert.equal(await f.kind(request), "denied");
    })
  );
  assert.equal(f.sent.length, 0);
  assert.deepEqual(f.debits(), []);
});

test("dispatch uses the checked tool definition even with a repeated nested field", async () => {
  const f = fixture(JSON.stringify(budget(1)));
  const body = Buffer.from(
    '{"type":"response.create","model":"a","tools":[{"type":"web_search","type":"function","name":"lookup","description":"","parameters":{},"strict":false}]}'
  );
  assert.equal(await f.kind({ ...create(), body }), "forwarded");
  assert.equal(
    f.sent[0]?.body,
    '{"type":"response.create","model":"a","tools":[{"type":"function","name":"lookup","description":"","parameters":{},"strict":false}]}'
  );
});

test("unavailable, invalid, mixed billing and contested budgets fail closed", async () => {
  const f = fixture(JSON.stringify(budget(1)));
  const base = f.connect();
  const entry = { id: randomUUID(), kind: "generate", retry: false };
  const reads = [
    Effect.succeed(JSON.stringify({ ...budget(3), debits: [entry, entry] })),
    Effect.succeed(JSON.stringify({ ...budget(0), debits: [entry] })),
    Effect.succeed(
      JSON.stringify({
        ...budget(1, 0),
        debits: [{ ...entry, kind: "discover" }],
      })
    ),
    Effect.fail("offline"),
    Effect.succeed(undefined),
    Effect.succeed("{"),
    Effect.succeed(JSON.stringify(budget(-1))),
    Effect.succeed(f.snapshot().replace("quota", "metered")),
  ];
  const swaps = [() => Effect.fail("offline"), () => Effect.succeed(false)];
  const stores = [
    ...reads.map((read) => ({ ...base, read })),
    ...swaps.map((swap) => ({ ...base, swap })),
  ];
  await Promise.all(
    stores.map(async (store) => {
      assert.equal(await f.kind(create(), attempt(), store), "unavailable");
    })
  );
  assert.equal(f.sent.length, 0);
  assert.deepEqual(f.debits(), []);
});

test("a stalled reservation times out before dispatch", async () => {
  const f = fixture(JSON.stringify(budget(1)));
  const store = { ...f.connect(), swap: () => Effect.never };
  await Effect.runPromise(
    Effect.gen(function* timeout() {
      const pending = yield* Effect.forkChild(
        withRequestBudget(store, attempt(), messages, f.forward)
      );
      yield* TestClock.adjust("5 seconds");
      const result = yield* Fiber.join(pending);
      assert.equal(result.kind, "unavailable");
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(f.sent.length, 0);
});

test("a lost acknowledgement leaves a debit but no permission to send on replay", async () => {
  const f = fixture(JSON.stringify(budget(2)));
  const base = f.connect();
  const ticket = attempt();
  const result = await f.run(messages, ticket, {
    ...base,
    swap: (expected, next) =>
      base.swap(expected, next).pipe(Effect.andThen(Effect.fail("lost"))),
  });
  assert.equal(result.kind, "unavailable");
  assert.equal(await f.kind(messages, ticket), "replay");
  assert.equal(f.sent.length, 0);
  assert.equal(f.debits().length, 1);
  assert.equal(await f.kind(messages, attempt(true)), "forwarded");
  assert.equal(await f.kind(messages), "exhausted");
});

test("cancellation before admission skips it, disconnect during commit cannot refund it", async () => {
  const f = fixture(JSON.stringify(budget(1)));
  const controller = new AbortController();
  const ticket = attempt(false, controller.signal);
  const base = f.connect();
  const result = await f.run(create(), ticket, {
    ...base,
    swap: (expected, next) =>
      base.swap(expected, next).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            controller.abort();
          })
        )
      ),
  });
  assert.equal(result.kind, "cancelled");
  assert.equal(
    await f.kind(create(), attempt(false, controller.signal)),
    "cancelled"
  );
  assert.equal(await f.kind(create()), "exhausted");
  assert.equal(f.sent.length, 0);
  assert.equal(f.debits().length, 1);
});

test.each(["cancelled", "upstream unavailable"])(
  "%s stays charged without fallback",
  async (reason) => {
    const f = fixture(JSON.stringify(budget(1)));
    const controller = new AbortController();
    const ticket = attempt(false, controller.signal);
    const send = withRequestBudget(
      f.connect(),
      ticket,
      create(),
      (request, signal) =>
        Effect.gen(function* upstream() {
          assert.equal(f.debits().at(-1)?.id, ticket.id);
          yield* f.forward(request);
          if (reason === "cancelled") {
            controller.abort();
            assert.ok(signal.aborted);
          }
          return yield* Effect.fail(reason);
        })
    );
    assert.equal(await Effect.runPromise(Effect.flip(send)), reason);
    assert.equal(await f.kind(create()), "exhausted");
    assert.equal(f.sent.length, 1);
  }
);
