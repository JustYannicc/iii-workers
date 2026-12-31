// How often one note is ever sent to the title model, whatever the model does with it.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Scope } from "effect";
import { TestClock } from "effect/testing";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import type { Item } from "../src/contracts.ts";
import { transcriptionMoved } from "../src/contracts.ts";
import type { CaptureRecord } from "../src/store-record.ts";
import { detail, save } from "../src/store.ts";
import { fillTitles } from "../src/title-worker.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";
import { titleSettings } from "./title-settings.ts";

const id = "a663f77c-e6e2-4c33-8e19-a11b82168c99";
const note: Item = {
  audio: "",
  createdAt: 1,
  id,
  source: "mac",
  text: "Plan the Alpine route for the long weekend in June",
};

const setup = async (answer: string, text = note.text) => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  /** The note's record as it was on disk at each request. */
  const atRequest: CaptureRecord[] = [];
  const world = storeWorld(storage.base, storage.objects, undefined, () => {
    const record = world.records.get(id);
    assert.ok(record);
    atRequest.push(record);
    return answer;
  });
  const scope = Effect.runSync(Scope.make());
  onTestFinished(async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  });
  const worker = await Effect.runPromise(
    Layer.buildWithScope(Layer.merge(world.layer, TestClock.layer()), scope)
  );
  const run = async <A, E>(job: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(job.pipe(Effect.provide(worker)));
  await run(save({ ...note, text }, undefined));
  const asked = () =>
    world.sent.filter((call) => call.functionId === "router::complete").length;
  const pass = fillTitles.pipe(Effect.provide(titleSettings("model-a")));
  /** Four passes a day. The longest wait between two requests is a day. */
  const days = async (count: number) => {
    await run(
      pass.pipe(
        Effect.andThen(TestClock.adjust("6 hours")),
        Effect.repeat({ times: count * 4 - 1 })
      )
    );
  };
  return { ...world, asked, atRequest, days, pass, run, storage };
};

const failed = (kind: string) => ({
  content: [] as const,
  error_details: null,
  error_kind: kind,
  error_message: "refused",
  stop_reason: "error",
});

test.concurrent.each([
  ["nothing", "", "end"],
  ["a refusal in words", "I can't help with that.", "end"],
  ["an empty title", JSON.stringify({ title: "" }), "end"],
  ["a title cut off", '{"title":"A title that goes on and on and', "length"],
] as const)(
  "an answer with %s is asked for twice",
  async (_, answer, reason) => {
    const world = await setup(answer);
    world.stop.reason = reason;
    await world.days(12);
    assert.equal(world.asked(), 2);
  }
);

test.concurrent.each(["invalid_request", "permanent"])(
  "a request refused as %s is sent twice",
  async (kind) => {
    const world = await setup("");
    world.stop.failed = failed(kind);
    await world.days(12);
    assert.equal(world.asked(), 2);
  }
);

test.concurrent.each(["transient", "rate_limited", "auth_expired"])(
  "a model away with %s is given up on after eight requests",
  async (kind) => {
    const world = await setup("");
    world.stop.failed = failed(kind);
    await world.days(12);
    assert.equal(world.asked(), 8);
  }
);

test.concurrent("a worker killed during its requests sends a note twice", async () => {
  const world = await setup("");
  // Killed while the model was answering: only what was on disk by then is left.
  const killedPass = world.pass.pipe(
    Effect.andThen(
      Effect.sync(() => {
        const kept = world.atRequest.at(-1);
        assert.ok(kept);
        world.records.set(id, kept);
      })
    ),
    Effect.andThen(TestClock.adjust("2 minutes"))
  );
  await world.run(killedPass.pipe(Effect.repeat({ times: 4 })));
  assert.equal(world.asked(), 2);
});

test("after both tries, the first words are the title everywhere", async () => {
  const world = await setup("");
  await world.days(1);
  const saved = await world.run(detail(id));
  assert.equal(saved.title, "Plan the Alpine route for the long…");
});

test.concurrent.each([
  [
    "a note with a password",
    "The Wi-Fi password at the hut is edelweiss, ask Kim",
  ],
  ["a note that is its own title", "Buy milk"],
])("%s is never sent, and read once", async (_, text) => {
  const world = await setup(JSON.stringify({ title: "Unused" }), text);
  await world.days(0.25);
  const reads = () =>
    world.sent.filter((call) => call.functionId === "storage::presignUrl")
      .length;
  const once = reads();
  await world.days(1);
  assert.equal(reads(), once);
  assert.ok(!world.sent.some((call) => call.functionId.startsWith("router::")));
});

test("no more than 600 characters of a long note are sent", async () => {
  const world = await setup(
    JSON.stringify({ title: "Alpine route" }),
    `Start ${"walk on and ".repeat(200)}finish`
  );
  await world.days(0.25);
  const request = world.sent.find(
    (call) => call.functionId === "router::complete"
  );
  const sent = JSON.stringify(request);
  const kept = sent.slice(sent.indexOf("Start "), sent.indexOf("finish") + 6);
  assert.ok(kept.startsWith("Start walk on") && kept.endsWith("finish"));
  // The line break and the ellipsis between both ends are escaped twice.
  assert.ok(kept.length <= 600 + 6, String(kept.length));
});

test("a note waits for a usage limit of several days and gets its title then", async () => {
  const world = await setup(JSON.stringify({ title: "Alpine route" }));
  world.stop.failed = {
    ...failed("rate_limited"),
    error_details: { resets_at_ms: 6 * 24 * 60 * 60_000, usage_limit: true },
  };
  await world.days(5);
  assert.equal(world.asked(), 1);
  delete world.stop.failed;
  await world.days(2);
  assert.equal(world.asked(), 2);
  const saved = await world.run(detail(id));
  assert.equal(saved.title, "Alpine route");
});

test("who has the page open hears of the title once, and of no try before it", async () => {
  const world = await setup(JSON.stringify({ title: "Alpine route" }));
  const told = () =>
    world.sent.filter((call) => call.functionId === transcriptionMoved.id);
  world.stop.failed = failed("transient");
  await world.days(1);
  assert.ok(world.asked() > 1);
  assert.equal(told().length, 0);
  delete world.stop.failed;
  await world.days(2);
  assert.deepEqual(
    told().map((call) => call.payload),
    [{ id }]
  );
});
