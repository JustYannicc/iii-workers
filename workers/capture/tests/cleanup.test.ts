import assert from "node:assert/strict";

import { Effect, Exit, Layer, Scope } from "effect";
import { TestClock } from "effect/testing";
import { implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { fillCleanups } from "../src/cleanup-worker.ts";
import { dictionary } from "../src/cleanup.ts";
import { rememberTranscript } from "../src/enrichment.ts";
import { keepMarks } from "../src/marks.ts";
import { savePolicy, settings } from "../src/settings.ts";
import { detail, save } from "../src/store.ts";
import { heardWords, wordsIn } from "../src/words.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

const id = "12345678-aaaa-4321-8000-000000000000";
const HEARD = "um call the garage about the motor cycle no wait about the clip";
const CLEAN = "Call the garage about the Clip.";

const setup = async (
  chat: (sent: string) => string,
  cleanTranscripts = true
) => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects, undefined, chat);
  const worker = serve(
    implement(dictionary, () =>
      Effect.succeed({
        entries: [
          { replaces: ["single box"], word: "Signalbox" },
          { replaces: [], word: "Clip" },
        ],
      })
    )
  ).pipe(Layer.provideMerge(world.layer));
  const scope = Effect.runSync(Scope.make());
  onTestFinished(async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  });
  const context = await Effect.runPromise(
    Layer.buildWithScope(Layer.merge(worker, TestClock.layer()), scope)
  );
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(
      effect.pipe(
        Effect.provideService(
          savePolicy,
          Effect.succeed({
            cleanTranscripts,
            maxBytes: 1_000_000,
            titleEnabledAtSave: false,
            transcribeNewRecordings: false,
          })
        ),
        Effect.provide(context)
      )
    );
  const clean = async (cleanupModel = "test") => {
    await run(
      fillCleanups.pipe(
        Effect.provide(
          settings.of({
            cleanupInstructions: "Never use the letter ß.",
            cleanupModel,
            maxStoredMib: 1,
            titleModel: "",
            titleOlderNotes: false,
            transcribeNewRecordings: false,
          })
        )
      )
    );
  };
  await run(
    save(
      { audio: "wav", createdAt: 1, id, source: "clip", text: "" },
      new Uint8Array([1, 2])
    )
  );
  const words = heardWords(
    wordsIn(HEARD).map((text, at) => ({
      end_secs: at + 1,
      start_secs: at,
      text,
    })),
    0
  );
  await run(rememberTranscript(id, HEARD, undefined, words));
  const asked = () =>
    world.sent.filter((entry) => entry.functionId === "router::complete");
  const record = () => {
    const found = world.records.get(id);
    assert.ok(found);
    return found;
  };
  const stored = (key: string | undefined) =>
    storage.objects.get(key ?? "")?.toString("utf-8");
  const { failures } = world;
  return { asked, clean, failures, record, run, storage, stored };
};

test("a transcript is cleaned with the person's instructions and words, and what was heard stays", async () => {
  let sent = "";
  const { asked, clean, record, run, storage, stored } = await setup((turn) => {
    sent = turn;
    return CLEAN;
  });
  assert.equal(stored(record().transcript?.key), HEARD);
  await clean();
  await clean();
  assert.equal(asked().length, 1);
  assert.match(sent, /Never use the letter ß/u);
  assert.match(sent, /Signalbox \(heard as: single box\)/u);
  const shown = await run(detail(id));
  assert.equal(shown.transcript, CLEAN);
  assert.equal(stored(record().heard?.key), HEARD);
  assert.equal(record().cleanup, undefined);
  const words = stored(record().words?.key) ?? "";
  assert.match(words, /"text":"Clip\."/u);
  // The recording, both texts and one list of times: nothing left over.
  assert.equal(storage.objects.size, 4);
});

test("an answer instead of a rewrite is not used, and is not asked for again", async () => {
  const { asked, clean, record, run } = await setup(() => "Sure! Which one?");
  await clean();
  await clean();
  assert.equal(asked().length, 1);
  const shown = await run(detail(id));
  assert.equal(shown.transcript, HEARD);
  assert.equal(record().heard, undefined);
  assert.equal(record().cleanup, undefined);
});

test("an outage waits longer each time, keeps the transcript and ends", async () => {
  const { asked, clean, failures, record, run } = await setup(() => CLEAN);
  failures.set("router::complete", "provider_unavailable");
  await clean();
  await clean();
  assert.equal(asked().length, 1);
  assert.equal(record().cleanup?.failures, 1);
  for (let day = 0; day < 12; day += 1) {
    // eslint-disable-next-line no-await-in-loop -- days pass one after the other
    await run(TestClock.adjust("25 hours"));
    // eslint-disable-next-line no-await-in-loop -- days pass one after the other
    await clean();
  }
  assert.equal(asked().length, 8);
  assert.equal(record().cleanup, undefined);
  const shown = await run(detail(id));
  assert.equal(shown.transcript, HEARD);
});

test("nothing goes to a model while clean-up is off, also not later", async () => {
  const off = await setup(() => CLEAN, false);
  await off.clean();
  assert.equal(off.asked().length, 0);
  const switchedOff = await setup(() => CLEAN);
  await switchedOff.clean("");
  assert.equal(switchedOff.asked().length, 0);
  assert.equal(switchedOff.record().cleanup?.failures, 0);
});

test("a note whose word times are gone is still shown, with its marks", async () => {
  const { record, run, storage, stored } = await setup(() => CLEAN);
  await run(keepMarks(id, [3]));
  const withTimes = await run(detail(id));
  assert.match(withTimes.marked?.[0]?.text ?? "", /garage/u);
  assert.notEqual(stored(record().words?.key), undefined);
  storage.objects.delete(record().words?.key ?? "");
  const without = await run(detail(id));
  assert.equal(without.transcript, HEARD);
  assert.deepEqual(without.marked, [{ at: 3, text: "" }]);
});
