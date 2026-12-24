import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Exit, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { CurrentInvocation } from "iii-effect";
import { deviceQueue } from "iii-effect-adapters/testing/device-notice";
import { onTestFinished, test } from "vitest";

import {
  checkAccountsLive,
  removeAccountLive,
  requestLive,
} from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { lasts, lowWords, tellLowLimits } from "../src/limit-notices.ts";
import { registerServiceLive } from "../src/services.ts";
import { makeWorld, open } from "./harness.ts";

const START = Date.parse("2026-12-01T12:00:00.000Z");
const DAY = 86_400_000;

const asSearch = Effect.provideService(CurrentInvocation, {
  caller: { function: undefined, invocation: undefined, worker: "search" },
  functionId: "connect::request",
  invocationId: "test",
  within: undefined,
});

/** A service whose answers say what `vendor` holds, and an engine whose queue answers as told. */
const setup = async (counts?: "all_accounts" | "one_kind") => {
  const vendor = { end: START + 20 * DAY, left: 2000 };
  const server = createServer((_, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        end: new Date(vendor.end).toISOString(),
        left: vendor.left,
        plan: 3000,
      })
    );
  });
  server.listen(0, "127.0.0.1");
  onTestFinished(() => {
    server.close();
  });
  await once(server, "listening");
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  const { layer: notify, queue } = deviceQueue();
  const world = makeWorld();
  const { close, run } = open(world);
  onTestFinished(close);
  const begin = Effect.gen(function* registerAndLink() {
    yield* TestClock.setTime(START);
    yield* registerServiceLive
      .handler({
        api: {
          base_url: `http://127.0.0.1:${port}`,
          limits: {
            answers: [
              {
                ...(counts === undefined ? undefined : { counts }),
                included: "/plan",
                name: "credits",
                path: "/usage",
                period_end: "/end",
                remaining: "/left",
                unit: "credits",
              },
            ],
          },
        },
        auth: { in: "header", name: "x-api-key", type: "api_key" },
        connecting: { key_from: { url: "https://search.example.com/keys" } },
        id: "search",
        name: "Search",
      })
      .pipe(asSearch);
    yield* linkNewKeyLive.handler({ key: "synthetic-key", service: "search" });
  });
  /** One ordinary request leaves `left`, then the round looks. */
  const after = (
    left: number,
    look = tellLowLimits(() => "Search"),
    account = "search"
  ) =>
    Effect.gen(function* requestAndLook() {
      vendor.left = left;
      yield* requestLive
        .handler({ account, method: "GET", path: "/usage", service: "search" })
        .pipe(asSearch);
      return yield* look;
    }).pipe(Effect.provide(Layer.fresh(notify)));
  return {
    after,
    begin,
    notify,
    queue,
    run,
    said: queue.handed,
    vendor,
    world,
  };
};

test("told once, before it runs out, and again only after it recovered", async () => {
  const { after, begin, run, said } = await setup();
  const exit = await run(
    Effect.gen(function* story() {
      yield* begin;
      assert.equal(yield* after(2000), 0);
      assert.equal(yield* after(300), 1);
      assert.deepEqual(said, [
        {
          body: "300 of 3,000 left. The period ends on 21 December. In iii: Connections, Limits.",
          deliveryId: said[0]?.deliveryId,
          title: "Search is nearly out of credits",
          urgency: "normal",
        },
      ]);
      assert.equal(yield* after(200), 0);
      // Just above the mark is not recovered yet, so going below it again is no news.
      assert.equal(yield* after(400), 0);
      assert.equal(yield* after(250), 0);
      assert.equal(yield* after(3000), 0);
      assert.equal(yield* after(100), 1);
      assert.notEqual(said[0]?.deliveryId, said[1]?.deliveryId);
      assert.equal(said.length, 2);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("nothing is sent without a device, and what was not taken goes again under its own id", async () => {
  const { after, begin, queue, run, said } = await setup();
  const exit = await run(
    Effect.gen(function* story() {
      yield* begin;
      queue.device = false;
      assert.equal(yield* after(100), 0);
      assert.equal(said.length, 0);
      queue.device = true;
      queue.answer = "OutboxUnavailable";
      assert.equal(yield* after(100), 0);
      // It may have arrived: the queue has it from here on.
      queue.answer = "DeliveryUnknown";
      assert.equal(yield* after(90), 1);
      assert.equal(yield* after(80), 0);
      assert.equal(said.length, 2);
      assert.equal(said[0]?.deliveryId, said[1]?.deliveryId);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("the next period is told of anew, and one that ends within the hour not at all", async () => {
  const { after, begin, run, said, vendor } = await setup();
  const exit = await run(
    Effect.gen(function* story() {
      yield* begin;
      assert.equal(yield* after(100), 1);
      yield* TestClock.setTime(START + 20 * DAY);
      vendor.end = START + 20 * DAY + 1_800_000;
      assert.equal(yield* after(100), 0);
      yield* TestClock.setTime(START + 21 * DAY);
      vendor.end = START + 50 * DAY;
      assert.equal(yield* after(100), 1);
      assert.equal(said.length, 2);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("two looks at once tell once, and so does the round the schedule runs", async () => {
  const { after, begin, notify, run, said } = await setup();
  const exit = await run(
    Effect.gen(function* story() {
      yield* begin;
      // No look yet: the request alone leaves the figure.
      yield* after(100, Effect.succeed(0));
      const look = tellLowLimits(() => "Search");
      const told = yield* Effect.all(
        [look, look, checkAccountsLive.handler({})],
        {
          concurrency: "unbounded",
        }
      ).pipe(Effect.provide(Layer.fresh(notify)));
      assert.equal(said.length, 1);
      assert.ok(told.length === 3);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("of two accounts the notice says which, by the name the page shows", async () => {
  const { after, begin, run, said } = await setup();
  const exit = await run(
    Effect.gen(function* story() {
      yield* begin;
      yield* linkNewKeyLive.handler({
        key: "synthetic-two",
        service: "search",
      });
      assert.equal(yield* after(100), 1);
      assert.doesNotMatch(said[0]?.body ?? "", /main/u);
      assert.match(said[0]?.body ?? "", /left on Search/u);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a limit all accounts share is told of once, whichever of them is removed or read last", async () => {
  const { after, begin, queue, run, said } = await setup("all_accounts");
  const exit = await run(
    Effect.gen(function* story() {
      yield* begin;
      yield* linkNewKeyLive.handler({
        key: "synthetic-two",
        service: "search",
      });
      const second = "search-2";
      yield* after(100, Effect.succeed(0), second);
      queue.answer = "OutboxUnavailable";
      assert.equal(yield* after(90), 0);
      // One hand-over a look, though two accounts have it.
      assert.equal(said.length, 1);
      queue.answer = "accepted";
      assert.equal(yield* after(80), 1);
      assert.equal(said[0]?.deliveryId, said[1]?.deliveryId);
      assert.match(said[1]?.body ?? "", /left, shared by every account\./u);
      yield* removeAccountLive.handler({
        account: "search",
        service: "search",
      });
      assert.equal(yield* after(70, undefined, second), 0);
      assert.equal(said.length, 2);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test.each(["client_ref", "client_id"] as const)(
  "what an app's accounts share is told of once for each app, by its %s",
  async (field) => {
    const { after, begin, run, said, world } = await setup("all_accounts");
    const exit = await run(
      Effect.gen(function* story() {
        yield* begin;
        yield* linkNewKeyLive.handler({
          key: "synthetic-two",
          service: "search",
        });
        yield* Effect.sync(() => {
          world.changeAccount("search", "search", (stored) => ({
            ...stored,
            [field]: "app-one",
          }));
          world.changeAccount("search", "search-2", (stored) => ({
            ...stored,
            [field]: "app-two",
          }));
        });
        // One app is nearly out, the other is not, whichever was read last.
        for (let round = 0; round < 3; round += 1) {
          yield* after(100);
          yield* after(2900, undefined, "search-2");
        }
        assert.equal(said.length, 1);
        assert.equal(yield* after(90, undefined, "search-2"), 1);
      }).pipe(Effect.provide(TestClock.layer()))
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  }
);

test("where a service does not name which limit it says, a fuller one makes nothing news", async () => {
  const { after, begin, run, said, vendor } = await setup("one_kind");
  const exit = await run(
    Effect.gen(function* story() {
      yield* begin;
      for (const left of [100, 2900, 90]) {
        yield* after(left);
      }
      assert.equal(said.length, 1);
      yield* TestClock.setTime(START + 21 * DAY);
      vendor.end = START + 50 * DAY;
      assert.equal(yield* after(100), 1);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("an account named like an address is told of without that name", async () => {
  const { after, begin, run, said, world } = await setup();
  const exit = await run(
    Effect.gen(function* story() {
      yield* begin;
      yield* linkNewKeyLive.handler({
        key: "synthetic-two",
        service: "search",
      });
      yield* Effect.sync(() => {
        world.changeAccount("search", "search", (stored) => ({
          ...stored,
          identity: { id: "one", name: "www.example.com" },
        }));
      });
      assert.equal(yield* after(100), 1);
      assert.match(said[0]?.body ?? "", /left on one of its accounts\./u);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a count of requests without a renewal is left to the page, a balance without one is not", () => {
  const reading = {
    limit: 60,
    name: "requests",
    observed_at: START,
    remaining: 3,
    unit: "requests",
  } as const;
  assert.equal(lasts(reading, START), false);
  assert.equal(lasts({ ...reading, resets_at: START + DAY }, START), true);
  assert.equal(lasts({ ...reading, unit: "bytes" }, START), true);
});

test("the words say what is left, whose, and when it renews", () => {
  const storage = {
    limit: 16_106_127_360,
    name: "storage",
    observed_at: START,
    remaining: 1_288_490_189,
    unit: "bytes",
  } as const;
  assert.deepEqual(lowWords(storage, "Google Drive", "work"), {
    body: "1.2 of 15 GB left on work. In iii: Connections, Limits.",
    title: "Google Drive is nearly out of storage",
  });
  assert.deepEqual(
    lowWords(
      {
        ...storage,
        limit: 500,
        remaining: 0,
        resets_at: START + DAY,
        unit: "requests",
      },
      "Desk",
      undefined
    ),
    {
      body: "0 of 500 left. It renews on 2 December. In iii: Connections, Limits.",
      title: "Desk has no requests left",
    }
  );
});
