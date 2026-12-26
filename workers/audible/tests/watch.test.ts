// The check behind the events: the first check of an account records what is there and raises
// nothing; a later one raises one event per change. Connect stands in for Audible, iii's state is
// the test layer's, and the events are served by handlers that record what they were raised with.
import assert from "node:assert/strict";

import {
  getAccount,
  request as connectRequest,
  UnknownService,
} from "connect/contracts";
import { SignInRequired } from "connect/service";
import { withConnect } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import {
  CallFailed,
  call,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import { fire } from "iii-effect-adapters/testing/schedule";
import { test } from "vitest";

import {
  onPreorderArrived,
  onPurchase,
  onWishlistSale,
} from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { checkAccount, SCOPE, watch } from "../src/watch.ts";
import type { Sent } from "./fixtures.ts";
import { defaults, product } from "./fixtures.ts";

interface Account {
  library: string[];
  preorders: string[];
  wishlist: Record<string, number>;
}

/**
 * Audible as connect reaches it: each account's state by the store it shops in (a request naming
 * no site goes to api.audible.com), and every other store refusing the account, as a store it
 * never shopped in does.
 */
const audibleIn =
  (stores: Readonly<Record<string, Account>>) => (sent: Sent) => {
    const state = stores[sent.site ?? "api.audible.com"];
    if (state === undefined) {
      return { body: { message: "Customer not found" }, status: 403 };
    }
    return audibleFor(state, sent);
  };

const audibleFor = (state: Account, sent: Sent) => {
  if (sent.path === "/1.0/library") {
    return {
      body: {
        items: state.library.map((asin) =>
          product(asin, { origin_type: "Purchase" })
        ),
      },
      status: 200,
    };
  }
  if (sent.path === "/1.0/orders") {
    return {
      body: {
        orders: state.preorders.map((asin) => ({
          date: "2026-11-01",
          items: [{ asin }],
          state: "ORDER_PENDING_PREORDER",
        })),
      },
      status: 200,
    };
  }
  return {
    body: {
      products: Object.entries(state.wishlist).map(([asin, lowest]) =>
        product(asin, {
          price: {
            credit_price: 1,
            is_credit_price_eligible: true,
            list_price: { base: 30, currency_code: "EUR" },
            lowest_price: { base: lowest, currency_code: "EUR" },
          },
        })
      ),
    },
    status: 200,
  };
};

const audible = (state: Account) => audibleIn({ "api.audible.com": state });

// The check runs inside an invocation on an engine (the schedule's); here, inside this one.
const Counts = Schema.Struct({
  arrived: Schema.Int,
  purchases: Schema.Int,
  sales: Schema.Int,
});
const runCheck = defineFunction({
  description: "Runs one check of the default account.",
  error: Schema.Unknown,
  id: "test::check",
  input: Schema.Struct({}),
  output: Counts,
});
const runCheckLive = implement(runCheck, () =>
  checkAccount("").pipe(
    Effect.provide(keyValueStore({ scope: "audible.watch" }))
  )
);

const raised: { id: string; asin: string; extra?: unknown }[] = [];
/** Each purchase raised, as `<marketplace>/<asin>`. */
const bought: string[] = [];
const recording = serve(
  implement(onPurchase, (event) =>
    Effect.sync(() => {
      raised.push({ asin: event.asin, extra: event.kind, id: "purchase" });
      bought.push(`${event.marketplace}/${event.asin}`);
      return event;
    })
  ),
  implement(onPreorderArrived, (event) =>
    Effect.sync(() => {
      raised.push({ asin: event.asin, id: "arrived" });
      return event;
    })
  ),
  implement(onWishlistSale, (event) =>
    Effect.sync(() => {
      raised.push({
        asin: event.asin,
        extra: [event.was?.amount ?? null, event.price.amount],
        id: "sale",
      });
      return event;
    })
  )
);

test("a first check raises nothing; later checks raise purchases, arrivals and sales", async () => {
  const state: Account = {
    library: ["B000000001"],
    preorders: ["B000000002"],
    wishlist: { B000000003: 30, B000000004: 12 },
  };
  const { run } = withConnect(
    Layer.mergeAll(recording, serve(runCheckLive)).pipe(
      Layer.provide(settings.of(defaults))
    ),
    audible(state),
    { service: service.service }
  );
  const check = Effect.gen(function* checks() {
    const first = yield* call(runCheck, {});
    // A pre-order released, a book bought, one wishlist title cheaper, one dearer.
    state.library = ["B000000005", "B000000002", "B000000001"];
    state.preorders = [];
    state.wishlist = { B000000003: 14.99, B000000004: 15 };
    const second = yield* call(runCheck, {});
    // Nothing changed: nothing raised again.
    const third = yield* call(runCheck, {});
    return { first, second, third };
  });

  const result = await run(check);
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(result.success.first, {
    arrived: 0,
    purchases: 0,
    sales: 0,
  });
  assert.deepEqual(result.success.second, {
    arrived: 1,
    purchases: 2,
    sales: 1,
  });
  assert.deepEqual(result.success.third, {
    arrived: 0,
    purchases: 0,
    sales: 0,
  });
  assert.deepEqual(raised, [
    { asin: "B000000005", extra: "owned", id: "purchase" },
    { asin: "B000000002", extra: "owned", id: "purchase" },
    { asin: "B000000002", id: "arrived" },
    { asin: "B000000003", extra: [30, 14.99], id: "sale" },
  ]);
});

test("each marketplace the account reaches is checked on its own, and its events name it", async () => {
  raised.length = 0;
  bought.length = 0;
  const us: Account = { library: ["B000000001"], preorders: [], wishlist: {} };
  const de: Account = { library: ["B000000011"], preorders: [], wishlist: {} };
  const { run, sent } = withConnect(
    Layer.mergeAll(recording, serve(runCheckLive)).pipe(
      Layer.provide(settings.of(defaults))
    ),
    audibleIn({ "api.audible.com": us, "api.audible.de": de }),
    { service: service.service }
  );
  const result = await run(
    Effect.gen(function* checks() {
      const first = yield* call(runCheck, {});
      de.library = ["B000000012", "B000000011"];
      us.library = ["B000000002", "B000000001"];
      const second = yield* call(runCheck, {});
      return { first, second };
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(result.success.first, {
    arrived: 0,
    purchases: 0,
    sales: 0,
  });
  assert.deepEqual(result.success.second, {
    arrived: 0,
    purchases: 2,
    sales: 0,
  });
  assert.deepEqual(bought.toSorted(), ["de/B000000012", "us/B000000002"]);
  // Every store was asked once whether the account shops there; the reach was kept after that.
  const probes = sent.filter(
    (one) => one.path === "/1.0/library" && one.query?.num_results === "1"
  );
  assert.equal(probes.length, 11);
});

test("a store that refuses is left out of a check, and what changed there meanwhile is raised once when it is back", async () => {
  raised.length = 0;
  bought.length = 0;
  const us: Account = { library: ["B000000001"], preorders: [], wishlist: {} };
  const de: Account = { library: ["B000000011"], preorders: [], wishlist: {} };
  const stores = audibleIn({ "api.audible.com": us, "api.audible.de": de });
  let refusing = false;
  const { run } = withConnect(
    Layer.mergeAll(recording, serve(runCheckLive)).pipe(
      Layer.provide(settings.of(defaults))
    ),
    (sent) =>
      refusing && sent.site === "api.audible.de"
        ? { body: {}, status: 400 }
        : stores(sent),
    { service: service.service }
  );
  const result = await run(
    Effect.gen(function* checks() {
      yield* call(runCheck, {});
      refusing = true;
      de.library = ["B000000012", "B000000011"];
      us.library = ["B000000002", "B000000001"];
      yield* call(runCheck, {});
      const without = [...bought];
      refusing = false;
      yield* call(runCheck, {});
      yield* call(runCheck, {});
      return without;
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(result.success, ["us/B000000002"]);
  assert.deepEqual(bought, ["us/B000000002", "de/B000000012"]);
});

test("a renamed account keeps its watch history and a replacement starts with none", async () => {
  const account = { account: "main", account_id: "original" };
  const state: Account = {
    library: ["B000000001"],
    preorders: [],
    wishlist: {},
  };
  const { run } = withConnect(
    Layer.mergeAll(recording, serve(runCheckLive)).pipe(
      Layer.provide(settings.of(defaults))
    ),
    audible(state),
    { account, service: service.service }
  );
  const result = await run(
    Effect.gen(function* checks() {
      yield* call(runCheck, {});
      account.account = "renamed";
      state.library.push("B000000002");
      const renamed = yield* call(runCheck, {});
      account.account_id = "replacement";
      state.library = ["B000000003"];
      const replacement = yield* call(runCheck, {});
      return [renamed.purchases, replacement.purchases];
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [1, 0]);
});

const EVENT_KINDS = new Map([
  [onPreorderArrived.id, "arrived"],
  [onPurchase.id, "purchase"],
  [onWishlistSale.id, "sale"],
]);
const Asin = Schema.Struct({ asin: Schema.String });

/**
 * The scheduled check on a test worker whose raises of audible's events fail with the code
 * `failing(<kind>/<asin>)` names, as the engine answers it, or go through when it names none.
 * Every raise sent is noted in `tried` by that id. Connect answers as Audible for one connected
 * account.
 */
const watchingWhile = (
  state: Account,
  failing: (id: string) => string | undefined,
  tried: string[],
  events: WideEvent[],
  eventAttempts = defaults.eventAttempts,
  /** What connect fails with now, if it does: not to know the service, or a sign-in that ended. */
  refusing: () => "signed out" | "unknown" | undefined = () => {}
) => {
  const answer = audible(state);
  const connect = serve(
    implement(connectRequest, (sent) =>
      Effect.gen(function* answering() {
        if (refusing() === "signed out") {
          return yield* new SignInRequired({
            account: "us",
            reason: "Sign in again.",
            service: sent.service,
            sign_in_url: "http://127.0.0.1:3111/connect/start",
          });
        }
        const reply = answer(sent);
        return {
          account: sent.account ?? "us",
          body: reply.body,
          content_type: null,
          headers: {},
          labels: [],
          status: reply.status,
        };
      })
    ),
    implement(getAccount, (input) =>
      refusing() === "unknown"
        ? Effect.fail(new UnknownService({ known: [], service: input.service }))
        : Effect.succeed({
            account: input.account ?? "us",
            account_id: "original",
            connected_at: "2026-01-01T00:00:00.000Z",
            default: input.account === undefined,
            identity: { id: "1", name: "someone" },
            labels: [],
            scopes: [],
            service: input.service,
            services: [input.service],
            sign_in_url: `http://127.0.0.1:3111/connect/start?service=${input.service}`,
            status: "connected" as const,
          })
    )
  );
  return Layer.mergeAll(
    recording,
    connect,
    watch.layer.pipe(Layer.provide(keyValueStore({ scope: SCOPE })))
  ).pipe(
    Layer.provide(settings.of({ ...defaults, eventAttempts })),
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) => {
          const kind = EVENT_KINDS.get(made.functionId);
          if (kind === undefined) {
            return proceed;
          }
          assert.equal(made.dispatch, "remote");
          const id = `${kind}/${Schema.decodeUnknownSync(Asin)(made.payload).asin}`;
          tried.push(id);
          const code = failing(id);
          return code === undefined
            ? proceed
            : Effect.fail(
                new CallFailed({
                  code,
                  functionId: made.functionId,
                  message: `${code}: the engine did not take the event`,
                })
              );
        },
        name: "audible",
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
};

/** Runs the scheduled check once per step, after the step changes what Audible answers. */
const ticks = async (
  worker: ReturnType<typeof watchingWhile>,
  steps: readonly (() => void)[]
) => {
  let nextTick = Date.UTC(2026, 0, 1);
  return await Effect.runPromise(
    Effect.result(
      Effect.forEach(
        steps,
        (step) =>
          Effect.suspend(() => {
            step();
            const at = new Date(nextTick);
            nextTick += 5 * 60_000;
            // A check is due once its interval has passed since the last.
            return TestClock.adjust("2 hours").pipe(
              Effect.andThen(fire(watch, at)),
              Effect.flatMap((result) =>
                Effect.sync(() => {
                  assert.equal(
                    result.ran,
                    true,
                    `scheduled test tick did not run: ${result.skipped}`
                  );
                })
              )
            );
          }),
        { discard: true }
      )
    ).pipe(Effect.provide(worker.pipe(Layer.provideMerge(TestClock.layer()))))
  );
};

/** What each scheduled check said under `field` on its wide event. */
const said = (events: readonly WideEvent[], field: string) =>
  events.flatMap((event) =>
    event.action === watch.spec.id ? [event[field] ?? null] : []
  );

const unchanged = () => {
  // Audible answers as it did at the check before.
};

test("a raise that times out or is refused stays due, the check goes on, and it is raised at a later check", async () => {
  raised.length = 0;
  const state: Account = {
    library: ["B000000001"],
    preorders: [],
    wishlist: {},
  };
  const failures = ["TIMEOUT", "FORBIDDEN"];
  const tried: string[] = [];
  const events: WideEvent[] = [];
  const worker = watchingWhile(state, () => failures.shift(), tried, events);
  const result = await ticks(worker, [
    // The first check only remembers the library.
    unchanged,
    () => {
      state.library = ["B000000005", "B000000001"];
    },
    unchanged,
    // Nothing fails now: the book bought is raised, since it stayed due.
    unchanged,
    // It went out: not raised again.
    unchanged,
  ]);
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(tried, [
    "purchase/B000000005",
    "purchase/B000000005",
    "purchase/B000000005",
  ]);
  assert.deepEqual(raised, [
    { asin: "B000000005", extra: "owned", id: "purchase" },
  ]);
  assert.deepEqual(said(events, "not_raised"), [
    null,
    { "purchase/us/B000000005": "TIMEOUT" },
    { "purchase/us/B000000005": "FORBIDDEN" },
    null,
    null,
  ]);
  assert.deepEqual(said(events, "gave_up"), [null, null, null, null, null]);
});

test("a raise that times out every time is tried eventAttempts times, given up once, and holds nothing after it", async () => {
  raised.length = 0;
  const state: Account = {
    library: ["B000000001"],
    preorders: [],
    wishlist: {},
  };
  const tried: string[] = [];
  const events: WideEvent[] = [];
  const worker = watchingWhile(
    state,
    (id) => (id === "purchase/B000000005" ? "TIMEOUT" : undefined),
    tried,
    events,
    3
  );
  const result = await ticks(worker, [
    unchanged,
    // One book that never goes out, and one found after it in the same check.
    () => {
      state.library = ["B000000005", "B000000006", "B000000001"];
    },
    // Another bought while the first is still due.
    () => {
      state.library = ["B000000007", ...state.library];
    },
    unchanged,
    unchanged,
  ]);
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.equal(tried.filter((id) => id === "purchase/B000000005").length, 3);
  assert.deepEqual(raised, [
    { asin: "B000000006", extra: "owned", id: "purchase" },
    { asin: "B000000007", extra: "owned", id: "purchase" },
  ]);
  assert.deepEqual(said(events, "gave_up"), [
    null,
    null,
    null,
    ["purchase/us/B000000005"],
    null,
  ]);
  assert.deepEqual(said(events, "not_raised"), [
    null,
    { "purchase/us/B000000005": "TIMEOUT" },
    { "purchase/us/B000000005": "TIMEOUT" },
    { "purchase/us/B000000005": "TIMEOUT" },
    null,
  ]);
});

test("a refused raise stays due past eventAttempts and goes out once the engine answers, a sale with the price it dropped from", async () => {
  raised.length = 0;
  const state: Account = {
    library: ["B000000001"],
    preorders: [],
    wishlist: { B000000003: 30 },
  };
  const tried: string[] = [];
  const events: WideEvent[] = [];
  let refusing = true;
  const worker = watchingWhile(
    state,
    () => (refusing ? "FORBIDDEN" : undefined),
    tried,
    events,
    2
  );
  const result = await ticks(worker, [
    unchanged,
    () => {
      state.library = ["B000000005", "B000000001"];
      state.wishlist = { B000000003: 14.99 };
    },
    unchanged,
    unchanged,
    unchanged,
    () => {
      refusing = false;
    },
    unchanged,
  ]);
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.equal(tried.filter((id) => id === "purchase/B000000005").length, 5);
  assert.equal(tried.filter((id) => id === "sale/B000000003").length, 5);
  assert.deepEqual(raised, [
    { asin: "B000000005", extra: "owned", id: "purchase" },
    { asin: "B000000003", extra: [30, 14.99], id: "sale" },
  ]);
  assert.ok(said(events, "gave_up").every((ids) => ids === null));
});

/** How often a line was said on the wide events of the check. */
const timesSaid = (events: readonly WideEvent[], line: string) =>
  events.filter(
    (event) =>
      event.action === watch.spec.id && JSON.stringify(event).includes(line)
  ).length;

test("while connect does not have the service no check begins, it is said once, and the next tick asks again", async () => {
  const state: Account = {
    library: ["B000000001"],
    preorders: [],
    wishlist: {},
  };
  const events: WideEvent[] = [];
  let unknown = true;
  const worker = watchingWhile(
    state,
    () => {},
    [],
    events,
    defaults.eventAttempts,
    () => (unknown ? "unknown" : undefined)
  );
  const start = Date.UTC(2026, 0, 1);
  const result = await Effect.runPromise(
    Effect.result(
      Effect.gen(function* checks() {
        const store = yield* KeyValueStore.KeyValueStore;
        const kept: (string | undefined)[] = [];
        yield* TestClock.setTime(start);
        for (const minutes of [0, 5, 10, 15]) {
          unknown = minutes < 10;
          yield* TestClock.setTime(start + minutes * 60_000);
          yield* fire(watch, new Date(start + minutes * 60_000));
          kept.push(yield* store.get("checked"));
        }
        return kept;
      }).pipe(Effect.provide(keyValueStore({ scope: SCOPE })))
    ).pipe(Effect.provide(worker.pipe(Layer.provideMerge(TestClock.layer()))))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const checked = '{"checked_at":"2026-01-01T00:10:00.000Z"}';
  assert.deepEqual(result.success, [undefined, undefined, checked, checked]);
  assert.equal(timesSaid(events, "Looking for Audible's accounts failed"), 1);
  assert.equal(
    timesSaid(events, "Looking for Audible's accounts works again"),
    1
  );
});

test("an account whose sign-in ended is said once, and once more when it works again", async () => {
  const state: Account = {
    library: ["B000000001"],
    preorders: [],
    wishlist: {},
  };
  const events: WideEvent[] = [];
  let signedOut = true;
  const worker = watchingWhile(
    state,
    () => {},
    [],
    events,
    defaults.eventAttempts,
    () => (signedOut ? "signed out" : undefined)
  );
  const result = await ticks(worker, [
    unchanged,
    unchanged,
    () => {
      signedOut = false;
    },
    unchanged,
  ]);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(
    timesSaid(
      events,
      "Checking Audible's default account failed: SignInRequired"
    ),
    1
  );
  assert.equal(
    timesSaid(events, "Checking Audible's default account works again"),
    1
  );
  // Each check still says it on its own event.
  assert.equal(timesSaid(events, "failed_default"), 2);
});

test.each(["not json", '{"checked_at":"yesterday"}'])(
  "a last check kept as %s counts as none: the check runs, says so once and keeps a time that can be read",
  async (kept) => {
    const state: Account = {
      library: ["B000000001"],
      preorders: [],
      wishlist: {},
    };
    const events: WideEvent[] = [];
    const worker = watchingWhile(state, () => {}, [], events);
    const result = await Effect.runPromise(
      Effect.result(
        Effect.gen(function* checks() {
          const store = yield* KeyValueStore.KeyValueStore;
          yield* TestClock.setTime(Date.UTC(2026, 0, 1));
          yield* store.set("checked", kept);
          yield* fire(watch, new Date(Date.UTC(2026, 0, 1)));
          const now = yield* store.get("checked");
          yield* fire(watch, new Date(Date.UTC(2026, 0, 1, 0, 5)));
          return now;
        }).pipe(Effect.provide(keyValueStore({ scope: SCOPE })))
      ).pipe(Effect.provide(worker.pipe(Layer.provideMerge(TestClock.layer()))))
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success, '{"checked_at":"2026-01-01T00:00:00.000Z"}');
    const checks = events.filter((event) => event.action === watch.spec.id);
    assert.deepEqual(
      checks.map((event) =>
        JSON.stringify(event).includes("could not be read: checking now")
      ),
      [true, false]
    );
  }
);

test("a direct call of the check, a tick of the caller's own making included, does nothing", async () => {
  raised.length = 0;
  const state: Account = {
    library: ["B000000001"],
    preorders: [],
    wishlist: {},
  };
  const tried: string[] = [];
  const events: WideEvent[] = [];
  const worker = watchingWhile(state, () => {}, tried, events);
  const result = await Effect.runPromise(
    Effect.result(
      Effect.all([
        call(watch.spec, {}),
        call(watch.spec, {
          input: {
            actual_time: "2026-12-14T00:00:00.000Z",
            expression: "0 */5 * * * *",
            scheduled_time: "2026-12-14T00:00:00.000Z",
          },
        }),
      ])
    ).pipe(Effect.provide(worker))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.map((each) => each.skipped),
    ["not delivered", "not delivered"]
  );
  assert.deepEqual(tried, []);
  assert.deepEqual(raised, []);
});
