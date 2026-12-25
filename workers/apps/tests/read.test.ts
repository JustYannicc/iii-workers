// apps::list and apps::get over an engine's answers, slow and broken neighbours included.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, CallFailed, memoryState, serve, testLayer } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";
import { withJournalScopes } from "iii-effect-workflow/testing";
import { test } from "vitest";

import type { Automation } from "../src/automations/contracts.ts";
import { Store, storeLayer } from "../src/automations/store.ts";
import { get, list } from "../src/contracts.ts";
import { getLive, listLive } from "../src/read.ts";
import { engine, fails } from "./snapshot.ts";

const worker = (intercept: NonNullable<TestLayerOptions["intercept"]>) =>
  serve(listLive, getLive).pipe(
    Layer.provide(storeLayer),
    Layer.provideMerge(
      testLayer({
        intercept,
        name: "apps",
        state: withJournalScopes(memoryState()),
      })
    )
  );

test("the list has automations first, then apps, then what is part of iii", async () => {
  const { apps } = await Effect.runPromise(
    call(list, {}).pipe(Effect.provide(worker(engine())))
  );
  assert.deepEqual(
    apps.map(({ title }) => title),
    ["Briefing", "Door", "Expenses", "Guestbook", "Cron", "iii Telemetry"]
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
    call(get, { app: "guestbook" }).pipe(
      Effect.provide(
        worker(
          engine({
            "directory::skills::get": Effect.succeed({ body: "# guestbook\n" }),
            "directory::skills::list": Effect.succeed({ skills: [] }),
          })
        )
      )
    )
  );
  assert.equal(app.instructions, "# guestbook");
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

/** The engine as it is, and a store of automations that is otherwise in this. */
const withStore = (other: Partial<Store["Service"]>, intercept = engine()) =>
  serve(listLive, getLive).pipe(
    Layer.provide(
      Layer.effect(
        Store,
        Store.pipe(
          Effect.map((store) => ({
            ...store,
            ...other,
          }))
        )
      ).pipe(Layer.provide(storeLayer))
    ),
    Layer.provideMerge(
      testLayer({
        intercept,
        name: "apps",
        state: withJournalScopes(memoryState()),
      })
    )
  );
const away = new CallFailed({
  code: "timeout",
  functionId: "state::get",
  message: "the store did not answer",
});

const withoutStore = () =>
  withStore({
    automation: () => Effect.fail(away),
    automations: Effect.fail(away),
  });

test("a list says when the automations kept here could not be read, and only then", async () => {
  const whole = await Effect.runPromise(
    call(list, {}).pipe(Effect.provide(worker(engine())))
  );
  assert.equal("automations_unread" in whole, false);
  const lacking = await Effect.runPromise(
    call(list, {}).pipe(Effect.provide(withoutStore()))
  );
  assert.deepEqual(lacking, { ...whole, automations_unread: true });
});

test("an app is said not to be there only once the automations could be read", async () => {
  const [unknown, known] = await Effect.runPromise(
    Effect.all([
      call(get, { app: "bills-1a2b3c" }).pipe(Effect.flip),
      call(get, { app: "guestbook" }),
    ]).pipe(Effect.provide(withoutStore()))
  );
  assert.equal(unknown._tag, "CallFailed");
  assert.equal(known.app, "guestbook");
});

test("an app the engine knows does not wait for the store of the automations", async () => {
  const known = await Effect.runPromise(
    call(get, { app: "guestbook" }).pipe(
      Effect.provide(withStore({ automation: () => Effect.never }))
    )
  );
  assert.equal(known.app, "guestbook");
});

test("an automation kept here does not wait for an engine that does not answer", async () => {
  const kept: Automation = {
    changedAt: 0,
    createdAt: 0,
    description: "",
    id: "bills-1a2b3c",
    name: "Bills",
    on: true,
    removed: false,
    revision: 1,
    steps: [{ id: "end", kind: "stop", title: "Stop" }],
    trigger: { kind: "byHand" },
  };
  const own = await Effect.runPromise(
    call(get, { app: kept.id }).pipe(
      Effect.provide(
        withStore(
          { automation: () => Effect.succeedSome(kept) },
          engine({ "engine::workers::list": Effect.never })
        )
      )
    )
  );
  assert.equal(own.title, "Bills");
});

test("an engine that fails is told as that, also where no automation has the name", async () => {
  const id = "engine::workers::list";
  const failed = await Effect.runPromise(
    call(get, { app: "nope" }).pipe(
      Effect.flip,
      Effect.provide(worker(engine({ [id]: fails(id) })))
    )
  );
  assert.equal(failed._tag, "CallFailed");
});
