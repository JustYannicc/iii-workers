// What a person shares from a phone: iii's `identity` worker may put it in, and nobody else may.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { keep } from "../src/contracts.ts";
import { keepLive } from "../src/handlers.ts";
import { detail } from "../src/store.ts";
import { maxShared } from "../src/validation.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

const ID = "12345678-aaaa-4321-8000-000000000000";
const shared = {
  createdAt: 1_700_000_000_000,
  id: ID,
  text: "Ask whether the dog may come along",
};
const quote = "Cabins open for booking on 12 January.";

const world = async (caller = "identity") => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const { layer, records } = storeWorld(
    storage.base,
    storage.objects,
    undefined,
    undefined,
    caller
  );
  const live = serve(keepLive).pipe(Layer.provideMerge(layer));
  const send = async (input: Partial<typeof keep.input.Type>) =>
    await Effect.runPromise(
      call(keep, { ...shared, ...input }).pipe(
        Effect.map(({ created }) => (created ? "created" : "kept before")),
        Effect.catchTag("CaptureError", ({ reason }) => Effect.succeed(reason)),
        Effect.catchTag("CallFailed", ({ code }) => Effect.succeed(code)),
        Effect.provide(live)
      )
    );
  const read = async () =>
    await Effect.runPromise(detail(ID).pipe(Effect.provide(layer)));
  return { read, records, send };
};

test("what identity passes on is kept as the phone's, and a retry is no second one", async () => {
  const { read, send } = await world();
  assert.equal(await send({ quote }), "created");
  assert.equal(await send({ quote }), "kept before");
  assert.deepEqual(await read(), {
    ...shared,
    audio: "",
    quote,
    source: "android",
    title: shared.text,
  });
  for (const other of [
    {},
    { quote: "Other" },
    { quote, text: "Other" },
    { createdAt: 1, quote },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, so a failure names its case
    assert.equal(await send(other), "conflict");
  }
});

test.each([
  "capture",
  "browser:abc",
  "harness",
  "mcp-apps",
  "identity-2",
  "approval-gate",
])("%s may not use the phones' way in", async (caller) => {
  const { records, send } = await world(caller);
  assert.equal(await send({}), "refused");
  assert.equal(records.size, 0);
});

test("only text and marked text pass, within their limits", async () => {
  const { records, send } = await world();
  const most = "é".repeat(maxShared / 2);
  for (const [input, answer] of [
    [{ text: "" }, "invalid"],
    [{ text: " \n" }, "invalid"],
    [{ quote: "", text: "a" }, "invalid"],
    [{ text: "half \uD83D" }, "invalid"],
    [{ quote: "half \uD83D" }, "invalid"],
    [{ id: ID.toUpperCase() }, "invalid"],
    [{ createdAt: 0 }, "invalid"],
    [{ text: `${most}a` }, "too_large"],
    [{ quote: "a", text: most }, "too_large"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, so a failure names its case
    assert.equal(await send(input), answer, JSON.stringify(input).slice(0, 60));
  }
  assert.equal(records.size, 0);
  assert.equal(await send({ text: most }), "created");
});

test("marked text alone is enough", async () => {
  const { read, send } = await world();
  assert.equal(await send({ quote, text: "" }), "created");
  const { title } = await read();
  assert.equal(title, "Marked text");
});
