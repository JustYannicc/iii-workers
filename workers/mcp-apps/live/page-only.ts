// An app standing in for one with a page-only write, for the door's proof on a scratch engine: a
// worker named `shop` whose `shop::cancel` only its worker and console page may call, beside a
// view-only read, a write any caller may ask for, and a payment that runs only on a person's
// approval of each call. None of them is a real app's.
//
//   node --env-file=../../.env live/page-only.ts     (from workers/mcp-apps, III_URL set)
import { Effect, Layer, Schema } from "effect";
import { defineFunction, implement, layer, runMain, serve } from "iii-effect";

const Order = Schema.Struct({ order: Schema.String });

// The page-only write: callers "app" refuses every caller but shop and a console page, and the
// door never offers it, whatever its visibility says.
const cancel = defineFunction({
  callers: "app",
  description: "Cancels an order. Only shop's console page calls it.",
  id: "shop::cancel",
  input: Order,
  onBehalf: "nobody_else",
  output: Schema.Struct({ cancelled: Schema.String }),
  visibility: ["app"],
});

// A read its views may call; any caller may.
const peek = defineFunction({
  callers: "any",
  description: "Reads an order's state.",
  id: "shop::peek",
  input: Order,
  output: Schema.Struct({ state: Schema.String }),
  readOnly: true,
  visibility: ["app"],
});

// A write any caller may ask for: through the door it needs approval-gate.
const rename = defineFunction({
  description: "Renames an order.",
  id: "shop::rename",
  input: Order,
  onBehalf: "nobody_else",
  output: Schema.Struct({ renamed: Schema.String }),
  visibility: ["model", "app"],
});

// A payment: it spends the person's money, so only the agent harness, carrying a person's
// approval of exactly this call, may run it. The door never offers it.
const pay = defineFunction({
  callers: "any",
  description: "Pays for an order.",
  id: "shop::pay",
  input: Order,
  onBehalf: "spends",
  output: Schema.Struct({ paid: Schema.String }),
  visibility: ["model", "app"],
});

runMain(
  serve(
    implement(cancel, ({ order }) => Effect.succeed({ cancelled: order })),
    implement(peek, ({ order }) => Effect.succeed({ state: `${order}: open` })),
    implement(rename, ({ order }) => Effect.succeed({ renamed: order })),
    implement(pay, ({ order }) => Effect.succeed({ paid: order }))
  ).pipe(
    Layer.provide(
      layer({
        description: "The door's proof app.",
        name: "shop",
        version: "0.0.1",
      })
    )
  )
);
