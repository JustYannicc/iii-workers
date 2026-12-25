// Choosing `asks` writes approval-gate's stored settings: what else they hold stays, and settings the
// guard cannot read are left alone.
import assert from "node:assert/strict";

import { Effect, Layer, Predicate, Ref, Schema, Semaphore } from "effect";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { store } from "../src/classes.ts";
import { classify } from "../src/contracts.ts";
import { keyOf } from "../src/decide.ts";
import type { Choice, Registry } from "../src/decide.ts";
import { classifyLive } from "../src/surface.ts";

const SEND = "mail::send";

const REGISTRY: Registry = new Map([
  [
    keyOf("default", SEND),
    {
      description: "Sends a mail.",
      function_id: SEND,
      marks: { calledBy: false, onBehalf: undefined, readOnly: false },
      namespace: "default",
      version: "1.0.0",
      worker: "mail",
    },
  ],
]);

/** The gate's entry as iii stores it: any JSON. One with `refused` in it takes no new value. */
const settingsOf = (entry: Ref.Ref<typeof Schema.Json.Type>) =>
  [
    implement(
      defineFunction({
        description: "Stand-in for approval-gate::configuration-id.",
        id: "approval-gate::configuration-id",
        input: Schema.Struct({}),
        output: Schema.Struct({ id: Schema.String }),
      }),
      () => Effect.succeed({ id: "default-approval-gate" })
    ),
    implement(
      defineFunction({
        description: "Stand-in for configuration::get.",
        id: "configuration::get",
        input: Schema.Struct({ id: Schema.String, raw: Schema.Boolean }),
        output: Schema.Struct({ value: Schema.Json }),
      }),
      () => Ref.get(entry).pipe(Effect.map((value) => ({ value })))
    ),
    implement(
      defineFunction({
        description: "Stand-in for configuration::set.",
        id: "configuration::set",
        input: Schema.Struct({ id: Schema.String, value: Schema.Json }),
        output: Schema.Struct({}),
      }),
      ({ value }) =>
        Predicate.hasProperty(value, "refused")
          ? Effect.die("the value does not fit the schema")
          : Ref.set(entry, value).pipe(Effect.as({}))
    ),
  ] as const;

/** Chooses `asks` for the mail function: what became of it, of the choice and of the entry. */
const askFor = async (stored: typeof Schema.Json.Type) => {
  const entry = Ref.makeUnsafe(stored);
  const classes = Ref.makeUnsafe<ReadonlyMap<string, Choice>>(new Map());
  const worker = serve(
    classifyLive(
      Ref.makeUnsafe<Registry | undefined>(REGISTRY),
      classes,
      Semaphore.makeUnsafe(1)
    ),
    ...settingsOf(entry)
  ).pipe(Layer.provide(store));
  return await Effect.runPromise(
    Effect.gen(function* choose() {
      const became = yield* call(classify, {
        class: "asks",
        functions: [{ function_id: SEND, namespace: "default" }],
      }).pipe(
        Effect.match({
          onFailure: ({ message }) => ({ refused: message }),
          onSuccess: ({ held_by_gate }) => ({ held: held_by_gate }),
        })
      );
      return {
        became,
        chosen: (yield* Ref.get(classes)).size,
        entry: yield* Ref.get(entry),
      };
    }).pipe(
      Effect.provide(
        worker.pipe(Layer.provideMerge(testLayer({ name: manifest.name })))
      )
    )
  );
};

test("asks is added to the gate's list, and everything else in its settings stays", async () => {
  const others = { default_mode: "full", never: ["secrets::*"], rules: ["!a"] };
  const { became, chosen, entry } = await askFor({
    ...others,
    always_ask: ["chat::send"],
  });
  assert.deepEqual(became, { held: [SEND] });
  assert.equal(chosen, 1);
  assert.deepEqual(entry, { ...others, always_ask: ["chat::send", SEND] });
});

test("a gate without a list yet gets one", async () => {
  const entries = [{}, { always_ask: [], never: ["secrets::*"] }];
  const done = await Promise.all(entries.map(askFor));
  assert.deepEqual(
    done,
    entries.map((stored) => ({
      became: { held: [SEND] },
      chosen: 1,
      entry: { ...stored, always_ask: [SEND] },
    }))
  );
});

test("settings the guard cannot read are left as they are, and the choice is refused", async () => {
  const entries = [
    { always_ask: ["chat::send", 7], never: ["secrets::*"] },
    { always_ask: "chat::send" },
    { always_ask: ["chat::send"], never: { "secrets::*": true } },
    { always_ask: ["chat::send"], never: ["$", "{NEVER}"].join("") },
    ["chat::send"],
    "chat::send",
    null,
  ];
  const done = await Promise.all(entries.map(askFor));
  for (const { became } of done) {
    assert.ok("refused" in became);
    assert.match(became.refused, /nothing was changed there/u);
  }
  assert.deepEqual(
    done.map(({ chosen, entry }) => ({ chosen, entry })),
    entries.map((entry) => ({ chosen: 0, entry }))
  );
});

test("a write that iii refuses leaves no choice behind", async () => {
  const stored = { always_ask: ["chat::send"], refused: true };
  const { became, chosen, entry } = await askFor(stored);
  assert.ok("refused" in became);
  assert.match(became.refused, /so asks was not recorded/u);
  assert.equal(chosen, 0);
  assert.deepEqual(entry, stored);
});
