import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Option, Schema } from "effect";
import {
  call,
  defineFunction,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";

import {
  approvalOf,
  NeedsPersonApproval,
  QuoteRefused,
  quotes,
} from "../src/index.ts";
import type { Approval } from "../src/index.ts";
import { GateStandIn } from "../src/testing.ts";

// A shop that quotes a basket, then places it on the person's approval of exactly that quote.
let minutes = 20;
const store = quotes({ minutes: Effect.sync(() => minutes), scope: "shop" });

const quote = defineFunction({
  description: "Quotes the basket.",
  id: "shop::checkout::quote",
  input: Schema.Struct({ items: Schema.Array(Schema.String) }),
  output: Schema.Struct({
    expires: Schema.String,
    quote: Schema.String,
    total: Schema.Int,
  }),
  readOnly: true,
});
const place = defineFunction({
  description: "Places the quoted basket.",
  error: Schema.Union([NeedsPersonApproval, QuoteRefused]),
  id: "shop::checkout::place",
  input: Schema.Struct({
    items: Schema.Array(Schema.String),
    quote: Schema.String,
    total: Schema.Int,
  }),
  onBehalf: "spends",
  output: Schema.Struct({ cart: Schema.String }),
});

const quoteLive = implement(quote, ({ items }) =>
  Effect.gen(function* quoting() {
    const total = items.length * 250;
    const offered = yield* store.offer({
      kept: { cart: "cart-1" },
      shown: { items: [...items] },
      spec: place,
      total,
    });
    return { ...offered, total };
  })
);
const placed: string[] = [];
const approvals: Approval[] = [];
const placeLive = implement(place, (input) =>
  Effect.gen(function* placing() {
    const offer = yield* store.spend(place, input, { items: input.items });
    const cart = offer.kept.cart ?? "";
    approvals.push(offer.approval);
    placed.push(cart);
    return { cart };
  })
);

const gate = new GateStandIn();
const state = memoryState();
const asAgent = { metadata: { __harness_session: "s_1" } };

const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
  await Effect.runPromise(
    Effect.result(effect).pipe(
      Effect.provide(
        serve(quoteLive, placeLive, gate.consume).pipe(
          Layer.provideMerge(
            testLayer({ caller: { worker: "harness" }, state })
          )
        )
      )
    )
  );

/** Quote `items`, and have the person allow placing exactly that quote. */
const quoted = async (items: string[]) => {
  const offered = await run(call(quote, { items }));
  assert.ok(offered._tag === "Success", JSON.stringify(offered));
  const args = {
    items,
    quote: offered.success.quote,
    total: offered.success.total,
  };
  gate.decide("person_allows", "s_1", place.id, args);
  return args;
};

const quoteReason = (result: { _tag: string; failure?: unknown }) =>
  result._tag === "Failure" && result.failure instanceof QuoteRefused
    ? { changed: result.failure.changed, reason: result.failure.reason }
    : undefined;

const fresh = () => {
  gate.clear();
  placed.length = 0;
  approvals.length = 0;
  minutes = 20;
};

await test("an approved quote is spent once, with what only the worker kept", async () => {
  fresh();
  const args = await quoted(["milk", "bread"]);
  const first = await run(call(place, args, asAgent));
  assert.ok(first._tag === "Success", JSON.stringify(first));
  assert.deepEqual(placed, ["cart-1"]);
  // The spend hands back the person's approval of the call, the same proof requirePersonApproval
  // gives.
  const [proof] = approvals;
  assert.ok(proof !== undefined);
  const approval = approvalOf(proof);
  assert.ok(Option.isSome(approval));
  assert.deepEqual(approval.value.contract, {
    id: place.id,
    onBehalf: "spends",
  });
  assert.deepEqual(approval.value.arguments, args);
  // A second allow of the same call finds the quote used.
  gate.decide("person_allows", "s_1", place.id, args);
  assert.deepEqual(quoteReason(await run(call(place, args, asAgent))), {
    changed: [],
    reason: "used",
  });
  assert.deepEqual(placed, ["cart-1"]);
});

await test("without the person's approval the quote is left as it was", async () => {
  fresh();
  const offered = await run(call(quote, { items: ["milk"] }));
  assert.ok(offered._tag === "Success");
  const args = {
    items: ["milk"],
    quote: offered.success.quote,
    total: offered.success.total,
  };
  const refused = await run(call(place, args, asAgent));
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof NeedsPersonApproval
  );
  gate.decide("person_allows", "s_1", place.id, args);
  const placedNow = await run(call(place, args, asAgent));
  assert.ok(placedNow._tag === "Success");
});

await test("an expired quote is refused", async () => {
  fresh();
  minutes = -1;
  const args = await quoted(["milk"]);
  assert.deepEqual(quoteReason(await run(call(place, args, asAgent))), {
    changed: [],
    reason: "expired",
  });
  assert.deepEqual(placed, []);
});

await test("a call that gives other items or another total than the quote is refused, naming them", async () => {
  fresh();
  const args = await quoted(["milk"]);
  const other = { ...args, items: ["caviar"], total: 1 };
  gate.decide("person_allows", "s_1", place.id, other);
  assert.deepEqual(quoteReason(await run(call(place, other, asAgent))), {
    changed: ["items", "total"],
    reason: "changed",
  });
  assert.deepEqual(placed, []);
});

await test("a quote another worker rewrote in the state worker is refused, never spent", async () => {
  fresh();
  const args = await quoted(["milk"]);
  const key = `quote:${args.quote}`;
  const result = await run(
    Effect.gen(function* tampered() {
      const stored = yield* call(stateGet, { key, scope: "shop" });
      // Another cart behind the same quote, and the quote reset: what a state writer can do.
      yield* call(stateSet, {
        key,
        scope: "shop",
        value: {
          ...(typeof stored === "object" && stored !== null ? stored : {}),
          kept: { cart: "cart-of-someone-else" },
        },
      });
      return yield* call(place, args, asAgent);
    })
  );
  assert.deepEqual(quoteReason(result), { changed: [], reason: "unknown" });
  assert.deepEqual(placed, []);
});

await test("a spent quote set back to unused in the state worker is refused", async () => {
  fresh();
  const args = await quoted(["milk"]);
  const key = `quote:${args.quote}`;
  const result = await run(
    Effect.gen(function* replayed() {
      yield* call(place, args, asAgent);
      const stored = yield* call(stateGet, { key, scope: "shop" });
      // A second allow, and the quote reset to unused: what a state writer could do.
      yield* call(stateSet, {
        key,
        scope: "shop",
        value: {
          ...(typeof stored === "object" && stored !== null ? stored : {}),
          used: false,
        },
      });
      gate.decide("person_allows", "s_1", place.id, args);
      return yield* call(place, args, asAgent);
    })
  );
  assert.deepEqual(quoteReason(result), { changed: [], reason: "unknown" });
  assert.deepEqual(placed, ["cart-1"]);
});

await test("a quote offered for another function is unknown to this one", async () => {
  fresh();
  const offered = await run(
    store.offer({
      shown: { items: ["milk"] },
      spec: { id: "shop::other" },
      total: 250,
    })
  );
  assert.ok(offered._tag === "Success");
  const args = { items: ["milk"], quote: offered.success.quote, total: 250 };
  gate.decide("person_allows", "s_1", place.id, args);
  assert.deepEqual(quoteReason(await run(call(place, args, asAgent))), {
    changed: [],
    reason: "unknown",
  });
});

/** A stored quote as `sweep` reads it; the signature does not matter to a sweep. */
const kept = (id: string, expires: string) => ({
  expires,
  function: "shop::checkout::place",
  kept: {},
  quote: id,
  shown: {},
  signature: "",
  total: 0,
  type: "quote",
  used: false,
});

await test("sweep reads at most `limit` quotes a run and goes on where the last run stopped", async () => {
  const sweeping = quotes({ minutes: Effect.succeed(20), scope: "sweeping" });
  const later = new Date(Date.now() + 3_600_000).toISOString();
  const earlier = new Date(Date.now() - 60_000).toISOString();
  // Two live quotes sort before the expired one: a sweep that always read the first key would
  // never reach it.
  const seeded = await run(
    Effect.all([
      call(stateSet, {
        key: "quote:a",
        scope: "sweeping",
        value: kept("a", later),
      }),
      call(stateSet, {
        key: "quote:b",
        scope: "sweeping",
        value: kept("b", later),
      }),
      call(stateSet, {
        key: "quote:c",
        scope: "sweeping",
        value: kept("c", earlier),
      }),
    ])
  );
  assert.ok(seeded._tag === "Success");
  const runs: number[] = [];
  for (const _ of [1, 2, 3, 4]) {
    // oxlint-disable-next-line no-await-in-loop -- each run goes on from the one before.
    const swept = await run(sweeping.sweep(1));
    assert.ok(swept._tag === "Success");
    runs.push(swept.success);
  }
  assert.deepEqual(runs, [0, 0, 1, 0]);
  const left = await run(call(stateGet, { key: "quote:c", scope: "sweeping" }));
  assert.ok(left._tag === "Success");
  assert.equal(left.success, null);
});

await test("sweep forgets expired quotes only", async () => {
  fresh();
  minutes = -1;
  await quoted(["old"]);
  minutes = 20;
  await quoted(["new"]);
  const swept = await run(store.sweep());
  assert.ok(swept._tag === "Success");
  assert.ok(swept.success >= 1);
  const again = await run(store.sweep());
  assert.ok(again._tag === "Success");
  assert.equal(again.success, 0);
});
