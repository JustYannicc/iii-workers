// Changing a note or a deck's options hands back what it replaced, and handing that back undoes it:
// on Anki's own library, with a collection of its own that never syncs (run by
// tests/hands-back.test.ts once Anki's Python is there).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Layer, ManagedRuntime } from "effect";
import type { Effect } from "effect";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { afterAll, test } from "vitest";

import { activityLive } from "../../src/activity.ts";
import { bridgeLive } from "../../src/bridge.ts";
import {
  due,
  notesAdd,
  notesGet,
  notesUpdate,
  optionsGet,
  optionsSet,
} from "../../src/contracts.ts";
import { functions } from "../../src/functions.ts";
import { syncServerLive } from "../../src/server.ts";
import { settings } from "../../src/settings.ts";

const folder = mkdtempSync(path.join(tmpdir(), "anki-hands-back-"));
process.env.ANKI_FOLDER = folder;
process.env.ANKI_ACCOUNT = "";
process.env.ANKI_BACKUP_BUCKET = "";

const runtime = ManagedRuntime.make(
  serve(...functions).pipe(
    Layer.provide([bridgeLive, syncServerLive]),
    Layer.provideMerge(activityLive),
    Layer.provide(
      settings.of({
        checkEveryMinutes: 1,
        maxFileMegabytes: 1,
        serve: false,
        syncAfterWrites: false,
        syncEveryMinutes: 10,
      })
    ),
    Layer.provideMerge(testLayer({ name: "anki" }))
  )
);
const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
  await runtime.runPromise(effect);

test("a local collection says it does not sync", async () => {
  const answer = await run(call(due, {}));
  assert.equal(answer.sync_configured, false);
  assert.equal(answer.last_sync, null);
});

test("a note's old fields and tags come back, and handing them back undoes the change", async () => {
  const added = await run(
    call(notesAdd, {
      deck: "Default",
      fields: { Back: "hello", Front: "<b>hola</b>" },
      note_type: "Basic",
      tags: ["lang::es", "greeting"],
    })
  );
  const changed = await run(
    call(notesUpdate, {
      fields: { Front: "buenas" },
      id: added.id,
      tags: ["other"],
    })
  );
  assert.equal(changed.fields.Front, "buenas");
  // Only what the call changed: Back is not among it.
  assert.deepEqual(changed.before, {
    fields: { Front: "<b>hola</b>" },
    tags: ["greeting", "lang::es"],
  });
  await run(call(notesUpdate, { ...changed.before, id: added.id }));
  const { notes } = await run(call(notesGet, { ids: [added.id] }));
  assert.deepEqual(notes[0]?.fields, { Back: "hello", Front: "<b>hola</b>" });
  assert.deepEqual(notes[0].tags, ["greeting", "lang::es"]);
  const nothing = await run(call(notesUpdate, { id: added.id }));
  assert.deepEqual(nothing.before, {});
});

test("every option of a preset comes back as it was, those the call left out not among them", async () => {
  const deck = "Default";
  const { options: old } = await run(call(optionsGet, { deck }));
  const all = {
    bury_interday_learning: true,
    bury_new: true,
    bury_reviews: true,
    desired_retention: 0.8,
    easy_interval: 9,
    graduating_interval: 2,
    leech_action: "suspend",
    leech_threshold: 3,
    learning_steps: [3, 0.5],
    maximum_interval: 99,
    new_per_day: 7,
    relearning_steps: [],
    reviews_per_day: 9,
    starting_ease: 1.31,
  } as const;
  assert.deepEqual(Object.keys(all).toSorted(), Object.keys(old).toSorted());
  const changed = await run(call(optionsSet, { deck, options: all }));
  assert.deepEqual(changed.options, all);
  assert.deepEqual(changed.before, old);
  const undone = await run(call(optionsSet, { deck, options: changed.before }));
  assert.deepEqual(undone.options, old);
  const one = await run(
    call(optionsSet, { deck, options: { new_per_day: 5 } })
  );
  assert.deepEqual(one.before, { new_per_day: old.new_per_day });
});

afterAll(async () => {
  await runtime.dispose();
  rmSync(folder, { force: true, recursive: true });
});
