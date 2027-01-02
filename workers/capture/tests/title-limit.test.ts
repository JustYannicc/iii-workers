// How often Capture asks the router for a title, whatever the router answers.
import assert from "node:assert/strict";

import { Duration, Effect, Exit, Layer, Scope } from "effect";
import { TestClock } from "effect/testing";
import { IIIWorker } from "iii-effect/client";
import { onTestFinished, test } from "vitest";

import type { Item } from "../src/contracts.ts";
import { transcriptionMoved } from "../src/contracts.ts";
import { titleOne } from "../src/enrichment.ts";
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
  const world = storeWorld(storage.base, storage.objects, () => {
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
    world.sent.filter((call) => call.functionId === "router::title").length;
  const pass = fillTitles.pipe(
    Effect.provide(titleSettings({ titleOlderNotes: true }))
  );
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

test.concurrent.each(["", "<invalid>", " … "])(
  "an unusable title %j costs a try and allows just one more",
  async (answer) => {
    const world = await setup(answer);
    await world.run(world.pass);
    await world.run(world.pass);
    assert.equal(world.asked(), 2);
    await world.days(12);
    assert.equal(world.asked(), 2);
  }
);

test.concurrent.each([
  ["router/invalid_request", 2],
  ["router/bad_answer", 2],
  ["router/unknown", 2],
  ["TIMEOUT", 2],
  ["UNKNOWN", 2],
  ["router/no_model", 14],
  ["function_not_found", 14],
  ["connection_failed", 14],
  ["CONNECTION_REFUSED", 14],
  ["ECONNREFUSED", 14],
] as const)(
  "a call failing with %s stops after %i requests",
  async (code, limit) => {
    const world = await setup("");
    world.failures.set("router::title", code);
    await world.days(20);
    assert.equal(world.asked(), limit);
  }
);

test.concurrent.each([
  ["router/no_model: none available", 0],
  ["function_not_found: router::title", 0],
  ["connect ECONNREFUSED", 0],
  ["Connection failed", 0],
  ["router/bad_answer: unusable", 1],
  ["router/invalid_request: wrong kind", 1],
  ["router/no_model_extra", 1],
  ["router/invalid_request: connection refused", 1],
  ["unknown failure", 1],
] as const)(
  "a wrapped failure '%s' leaves %i counted tries",
  async (message, attempts) => {
    const world = await setup("");
    world.refusals.set("router::title", message);
    await world.run(world.pass);
    assert.equal(world.records.get(id)?.titleAttempts, attempts);
  }
);

test("the reservation outlasts a full 120-second router call", async () => {
  const world = await setup("");
  const timeouts: number[] = [];
  await world.run(
    world.pass.pipe(
      Effect.updateService(IIIWorker, (worker) => ({
        ...worker,
        invoke: (request) => {
          if (
            request.functionId === "router::title" &&
            request.timeout !== undefined
          ) {
            timeouts.push(Duration.toMillis(request.timeout));
          }
          return worker.invoke(request);
        },
      }))
    )
  );
  assert.deepEqual(timeouts, [120_000]);
  const [reserved] = world.atRequest;
  assert.ok(reserved);
  assert.equal(reserved.titleAttempts, 1);
  assert.ok((reserved.titleLeaseUntil ?? 0) > 120_000);
  world.records.set(id, reserved);
  await world.run(TestClock.adjust("120 seconds"));
  await world.run(world.pass);
  assert.equal(world.asked(), 1);
});

test("a reservation delayed too long for a full call is returned unused", async () => {
  const world = await setup("");
  const initial = world.records.get(id);
  assert.ok(initial);
  await world.run(
    titleOne(
      initial,
      () => Effect.die("should not ask"),
      () =>
        world.records.get(id)?.titleLeaseUntil === undefined
          ? Effect.succeed(true)
          : TestClock.adjust("31 seconds").pipe(Effect.as(true))
    )
  );
  assert.deepEqual(world.records.get(id), initial);
});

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
    Effect.andThen(TestClock.adjust("3 minutes"))
  );
  await world.run(killedPass.pipe(Effect.repeat({ times: 4 })));
  assert.equal(world.asked(), 2);
  assert.deepEqual(
    world.atRequest.map((record) => record.titleAttempts),
    [1, 2]
  );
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
  const world = await setup("Unused", text);
  await world.days(0.25);
  const reads = () =>
    world.sent.filter((call) => call.functionId === "storage::presignUrl")
      .length;
  const once = reads();
  await world.days(1);
  assert.equal(reads(), once);
  assert.ok(!world.sent.some((call) => call.functionId.startsWith("router::")));
});

test("the router gets only the note kind and at most 600 characters", async () => {
  const text = `Start ${"walk on and ".repeat(200)}finish`;
  const world = await setup("Alpine route", text);
  await world.run(world.pass);
  const calls = world.sent.filter((call) =>
    call.functionId.startsWith("router::")
  );
  assert.deepEqual(calls, [
    {
      functionId: "router::title",
      payload: {
        kind: "note",
        text: `${text.slice(0, 298)}\n…\n${text.slice(-298)}`,
      },
    },
  ]);
});

test("no model gives back the try and doubles the wait from 15 minutes", async () => {
  const world = await setup("Alpine route");
  world.failures.set("router::title", "router/no_model");
  await world.run(world.pass);
  assert.equal(world.records.get(id)?.titleRetryAt, 15 * 60_000);
  await world.run(TestClock.adjust("15 minutes"));
  await world.run(world.pass);
  assert.equal(world.records.get(id)?.titleRetryAt, 45 * 60_000);
  assert.equal(world.records.get(id)?.titleAttempts, 0);
  world.failures.delete("router::title");
  await world.run(TestClock.adjust("30 minutes"));
  await world.run(world.pass);
  const saved = await world.run(detail(id));
  assert.equal(saved.title, "Alpine route");
});

test("who has the page open hears of the title once, and of no try before it", async () => {
  const world = await setup("Alpine route");
  const told = () =>
    world.sent.filter((call) => call.functionId === transcriptionMoved.id);
  world.failures.set("router::title", "router/no_model");
  await world.days(1);
  assert.ok(world.asked() > 1);
  assert.equal(told().length, 0);
  world.failures.delete("router::title");
  await world.days(2);
  assert.deepEqual(
    told().map((call) => call.payload),
    [{ id }]
  );
});
