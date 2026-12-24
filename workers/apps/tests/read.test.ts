// apps::list and apps::get over an engine's answers, slow and broken neighbours included.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";
import { test } from "vitest";

import { get, list } from "../src/contracts.ts";
import { getLive, listLive } from "../src/read.ts";
import { engine, fails } from "./snapshot.ts";

const worker = (intercept: NonNullable<TestLayerOptions["intercept"]>) =>
  serve(listLive, getLive).pipe(
    Layer.provideMerge(testLayer({ intercept, name: "apps" }))
  );

test("the list has automations first, then apps, then what is part of iii", async () => {
  const { apps } = await Effect.runPromise(
    call(list, {}).pipe(Effect.provide(worker(engine())))
  );
  assert.deepEqual(
    apps.map(({ title }) => title),
    ["Briefing", "Door", "Expenses", "Greeter", "Cron", "iii Telemetry"]
  );
  assert.deepEqual(apps[0]?.counts, {
    events: 0,
    reactions: 0,
    schedules: 1,
    tools: 2,
    web_addresses: 0,
  });
});

test("an app comes with its instructions where the directory has them", async () => {
  const app = await Effect.runPromise(
    call(get, { app: "greeter" }).pipe(
      Effect.provide(
        worker(
          engine({
            "directory::skills::get": Effect.succeed({ body: "# greeter\n" }),
            "directory::skills::list": Effect.succeed({ skills: [] }),
          })
        )
      )
    )
  );
  assert.equal(app.instructions, "# greeter");
  assert.equal(app.diagrams[0]?.title, "How it connects");
});

test("a cron or directory worker that does not answer leaves its part out", async () => {
  const app = await Effect.runPromise(
    call(get, { app: "briefing" }).pipe(
      Effect.provide(
        worker(
          engine({
            "cron::schedules::list": fails("cron::schedules::list"),
            "directory::skills::get": fails("directory::skills::get"),
            "directory::skills::list": Effect.succeed({ skills: "broken" }),
          })
        )
      )
    )
  );
  assert.equal(app.instructions, undefined);
  // From the observers, as on a cron worker without a list.
  assert.equal(
    app.starts.schedules[0]?.when,
    "Every day at 06:30 (Chicago time)"
  );
});

test("an app that is not there fails with its name, and an engine that does not answer says so", async () => {
  const missing = await Effect.runPromise(
    call(get, { app: "nope" }).pipe(
      Effect.flip,
      Effect.provide(worker(engine()))
    )
  );
  assert.equal(missing._tag, "AppNotFound");
  const id = "engine::workers::list";
  const failed = await Effect.runPromise(
    call(list, {}).pipe(
      Effect.flip,
      Effect.provide(worker(engine({ [id]: fails(id) })))
    )
  );
  assert.equal(failed._tag, "CallFailed");
});
