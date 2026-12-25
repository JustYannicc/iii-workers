import assert from "node:assert/strict";

import { Effect, Exit, Layer, Scope } from "effect";
import { TestClock } from "effect/testing";
import { implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { fillCleanups } from "../src/cleanup-worker.ts";
import { cleanUp, dictionary } from "../src/cleanup.ts";
import { rememberTranscript, titleOne } from "../src/enrichment.ts";
import { keepMarks } from "../src/marks.ts";
import { savePolicy, settings } from "../src/settings.ts";
import { keysOf } from "../src/store-record.ts";
import { detail, save } from "../src/store.ts";
import { heardWords, wordsIn } from "../src/words.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";
import type { ModelFailure } from "./store-stand-ins.ts";

const id = "12345678-aaaa-4321-8000-000000000000";
const HEARD = "um call the garage about the motor cycle no wait about the clip";
const CLEAN = "Call the garage about the Clip.";

const nobody = () => "";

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
  const { failures, records, stop } = world;
  const missing = () =>
    [...records.values()]
      .flatMap(keysOf)
      .filter((key) => !storage.objects.has(key));
  return {
    asked,
    clean,
    failures,
    missing,
    record,
    records,
    run,
    stop,
    storage,
    stored,
  };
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

const LIMITED: ModelFailure = {
  content: [],
  error_details: { resets_at_ms: 90 * 60_000, usage_limit: true },
  error_kind: "rate_limited",
  error_message: `All credentials are cooling down: ${HEARD}`,
  stop_reason: "error",
};

test("a used-up limit waits for its reset, costs no try and is said with the note", async () => {
  const { asked, clean, record, run, stop } = await setup(() => CLEAN);
  stop.failed = LIMITED;
  for (let hour = 0; hour < 9; hour += 1) {
    // Every try is refused, and the reset is always 90 minutes away.
    stop.failed = {
      ...LIMITED,
      error_details: {
        resets_at_ms: (hour * 90 + 90) * 60_000,
        usage_limit: true,
      },
    };
    // eslint-disable-next-line no-await-in-loop -- one after the other
    await clean();
    // eslint-disable-next-line no-await-in-loop -- one after the other
    await run(TestClock.adjust("89 minutes"));
    // eslint-disable-next-line no-await-in-loop -- one after the other
    await clean();
    assert.equal(asked().length, hour + 1);
    // eslint-disable-next-line no-await-in-loop -- one after the other
    await run(TestClock.adjust("1 minute"));
  }
  assert.equal(record().cleanup?.failures, 0);
  const waiting = await run(detail(id));
  assert.equal(waiting.transcript, HEARD);
  assert.deepEqual(waiting.cleanup, {
    limited: true,
    nextAt: 9 * 90 * 60_000,
  });
  delete stop.failed;
  await clean();
  const shown = await run(detail(id));
  assert.equal(shown.transcript, CLEAN);
  assert.equal(shown.cleanup, undefined);
});

test("a limit nobody dates is asked about once an hour, and another model at once", async () => {
  const { asked, clean, run, stop } = await setup(() => CLEAN);
  stop.failed = { ...LIMITED, error_details: null };
  await clean();
  await run(TestClock.adjust("59 minutes"));
  await clean();
  assert.equal(asked().length, 1);
  await run(TestClock.adjust("1 minute"));
  await clean();
  assert.equal(asked().length, 2);
  delete stop.failed;
  await clean();
  assert.equal(asked().length, 2);
  await clean("other");
  const shown = await run(detail(id));
  assert.equal(shown.transcript, CLEAN);
});

test("one refusal makes every waiting transcript wait", async () => {
  const { asked, clean, records, run, stop } = await setup(() => CLEAN);
  const second = "12345678-aaaa-4321-8000-000000000001";
  await run(
    save(
      { audio: "wav", createdAt: 2, id: second, source: "clip", text: "" },
      new Uint8Array([3, 4])
    )
  );
  await run(rememberTranscript(second, HEARD, undefined, []));
  stop.failed = LIMITED;
  await clean();
  assert.equal(asked().length, 1);
  for (const { cleanup } of records.values()) {
    assert.deepEqual(cleanup, {
      failures: 0,
      limited: "test",
      nextAt: 90 * 60_000,
    });
  }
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

test("two workers cleaning at once ask once and never remove what the note uses", async () => {
  const { asked, clean, missing, run } = await setup(() => CLEAN);
  await Promise.all([clean(), clean()]);
  assert.equal(asked().length, 1);
  assert.deepEqual(missing(), []);
  const shown = await run(detail(id));
  assert.equal(shown.transcript, CLEAN);
});

test("a try that comes too late removes its own files and nothing else", async () => {
  let arrive = nobody;
  const { clean, missing, record, records, storage } = await setup(() => {
    arrive();
    return CLEAN;
  });
  // While the model answers, another worker finishes with the very same words.
  const count = storage.objects.size;
  arrive = () => {
    const key = "captures/other/text-done";
    storage.objects.set(key, Buffer.from(CLEAN));
    const { cleanup: _job, ...done } = record();
    assert.ok(done.transcript);
    records.set(id, {
      ...done,
      heard: done.transcript,
      transcript: { ...done.transcript, key },
    });
    return key;
  };
  await clean();
  assert.deepEqual(missing(), []);
  assert.equal(record().transcript?.key, "captures/other/text-done");
  assert.equal(storage.objects.size, count + 1);
});

test("an answer that was cut off is not used", async () => {
  const { clean, run, stop } = await setup(() => CLEAN);
  stop.reason = "length";
  await clean();
  const shown = await run(detail(id));
  assert.equal(shown.transcript, HEARD);
});

test("switching clean-up off stops the stretches that haven't gone out", async () => {
  const { asked, run } = await setup(() => CLEAN);
  let left = 2;
  const cleaned = await run(
    cleanUp(
      "test",
      "",
      Array.from({ length: 3000 }, (_, at) => `word${at}`).join(" "),
      [],
      Effect.sync(() => {
        left -= 1;
        return left >= 0;
      })
    )
  );
  assert.equal(cleaned, undefined);
  assert.equal(asked().length, 2);
});

test("a title made while clean-up and marks land is kept", async () => {
  const { clean, record, run } = await setup(() => CLEAN);
  const before = record();
  await run(
    titleOne(before, () =>
      Effect.promise(async () => {
        await clean();
        await run(keepMarks(id, [2]));
        return "Garage";
      })
    )
  );
  assert.ok(record().title);
  assert.equal(record().titleLeaseUntil, undefined);
  assert.deepEqual(record().marks, [2]);
  const shown = await run(detail(id));
  assert.equal(shown.title, "Garage");
  assert.equal(shown.transcript, CLEAN);
});
