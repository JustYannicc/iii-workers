import assert from "node:assert/strict";

import { Effect, Exit, Layer, Schema, Scope } from "effect";
import { TestClock } from "effect/testing";
import { call, implement, serve, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { transcribe, transcriptionMoved } from "../src/contracts.ts";
import { titleOne } from "../src/enrichment.ts";
import { admission, settings } from "../src/settings.ts";
import { keysOf } from "../src/store-record.ts";
import { detail, save } from "../src/store.ts";
import { InvalidCaptureTitle } from "../src/titles.ts";
import {
  doctor,
  fillTranscripts,
  transcribeLive,
  transcriptionWorker,
  voice,
} from "../src/transcription.ts";
import { maxInline } from "../src/validation.ts";
import { wav } from "../src/wav.ts";
import { TimedWords } from "../src/words.ts";
import {
  privateState,
  storageServer,
  storeWorld,
  writtenBy,
} from "./store-stand-ins.ts";

const id = "12345678-aaaa-4321-8000-000000000000";
const second = "12345678-aaaa-4321-8000-000000000001";
const recording = (key: string, createdAt = 1) =>
  save(
    { audio: "wav", id: key, createdAt, source: "mac", text: "" },
    new Uint8Array([1, 2])
  );
const request = call(transcribe, { id, action: "queue" });
const cancel = call(transcribe, { id, action: "cancel" });

interface SpeechFixture {
  backend: string;
  problem: string | null;
  installed: boolean;
  text: string;
  calls: number;
  heard: number[];
  beforeReply: Effect.Effect<void, unknown, IIIWorker>;
}

const setup = async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects);
  const state: SpeechFixture = {
    backend: "whisper_cpp",
    problem: null,
    installed: false,
    text: "Train",
    calls: 0,
    heard: [],
    beforeReply: Effect.void,
  };
  const fake = serve(
    transcribeLive,
    implement(doctor, () =>
      Effect.succeed({
        stt: {
          backend: state.backend,
          installed: state.installed,
          problem: state.problem,
        },
      })
    ),
    implement(voice, ({ audio_base64: audio }) =>
      Effect.gen(function* answer() {
        state.calls += 1;
        state.heard.push(Buffer.from(audio, "base64").length);
        yield* state.beforeReply.pipe(Effect.orDie);
        return {
          segments: [{ end_secs: 1, start_secs: 0.5, text: state.text }],
          text: state.text,
        };
      })
    )
  ).pipe(Layer.provideMerge(world.layer));
  const scope = Effect.runSync(Scope.make());
  onTestFinished(async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  });
  const context = await Effect.runPromise(
    Layer.buildWithScope(Layer.merge(fake, TestClock.layer()), scope)
  );
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(effect.pipe(Effect.provide(context)));
  return { world, state, run, storage };
};

test("a missing model spends no attempts, reads no WAV and a later pass needs no new request", async () => {
  const { run, state, world } = await setup();
  await run(recording(id));
  await run(recording(second));
  await run(request);
  const start = world.sent.length;
  await run(fillTranscripts);
  assert.equal(world.records.get(id)?.transcription?.status, "waiting");
  await run(request);
  await run(fillTranscripts);
  assert.equal(world.records.get(id)?.transcription?.failures, 0);
  assert.equal(
    world.sent.slice(start).some((c) => c.functionId.startsWith("storage::")),
    false
  );
  const transcription = await run(detail(id));
  assert.equal(transcription.transcription, "waiting");
  state.installed = true;
  await run(fillTranscripts);
  await run(fillTranscripts);
  assert.equal(state.calls, 1);
  const transcript = await run(detail(id));
  assert.equal(transcript.transcript, "Train");
  assert.equal(world.records.get(second)?.transcript, undefined);
  assert.equal(world.records.get(id)?.transcription, undefined);
});

/** Where the recording was written to each time its transcription was announced, in order. */
const announced = (world: ReturnType<typeof storeWorld>) => {
  const steps: string[] = [];
  let written = "nothing";
  for (const sent of world.sent) {
    const { functionId, payload } = sent;
    if (functionId === privateState.swap.id) {
      const value = writtenBy(sent);
      written = value.transcript
        ? "transcript"
        : (value.transcription?.status ?? "none");
    }
    if (functionId === transcriptionMoved.id) {
      assert.deepEqual(payload, { id });
      steps.push(written);
    }
  }
  return steps;
};

test("each step of a transcription is announced by the capture's id, and its title too", async () => {
  const { run, state, world } = await setup();
  state.text = "Take the train to the mountains early on Saturday";
  await run(recording(id));
  assert.deepEqual(announced(world), []);
  await run(request);
  await run(fillTranscripts);
  await run(cancel);
  await run(request);
  state.installed = true;
  await run(fillTranscripts);
  const steps = [
    "queued",
    "waiting",
    "none",
    "queued",
    "running",
    "transcript",
  ];
  assert.deepEqual(announced(world), steps);
  const record = world.records.get(id);
  assert.ok(record);
  await run(titleOne(record, () => Effect.succeed("Train")));
  assert.ok(world.records.get(id)?.title);
  assert.deepEqual(announced(world), [...steps, "transcript"]);
});

test("an announcement that fails costs no step of the transcription", async () => {
  const { run, state, world } = await setup();
  state.installed = true;
  world.failures.set(transcriptionMoved.id, "TIMEOUT");
  await run(recording(id));
  await run(request);
  await run(fillTranscripts);
  assert.deepEqual(announced(world), ["queued", "running", "transcript"]);
  const { transcript } = await run(detail(id));
  assert.equal(transcript, "Train");
  assert.equal(state.calls, 1);
});

test("cancelling stops retries and a late answer cannot finish a newer request", async () => {
  const { run, state, world, storage } = await setup();
  await run(recording(id));
  await run(request);
  await run(fillTranscripts);
  await run(cancel);
  state.installed = true;
  await run(fillTranscripts);
  assert.equal(state.calls, 0);
  await run(request);
  state.beforeReply = cancel.pipe(Effect.andThen(request), Effect.asVoid);
  await run(fillTranscripts);
  assert.equal(world.records.get(id)?.transcription?.status, "queued");
  assert.equal(storage.objects.size, 1);
  state.beforeReply = Effect.void;
  state.text = "New transcript";
  await run(fillTranscripts);
  const transcript = await run(detail(id));
  assert.equal(transcript.transcript, "New transcript");
});

test("three empty replies stop automatic retries until explicitly requested again", async () => {
  const { run, state } = await setup();
  state.installed = true;
  state.text = "  ";
  await run(recording(id));
  await run(request);
  await run(
    Effect.forEach([1, 2, 3, 4, 5], () =>
      fillTranscripts.pipe(Effect.andThen(TestClock.adjust("10 minutes")))
    )
  );
  assert.equal(state.calls, 3);
  const transcription = await run(detail(id));
  assert.equal(transcription.transcription, "silent");
  state.text = "Later";
  await run(request);
  await run(fillTranscripts);
  const transcript = await run(detail(id));
  assert.equal(transcript.transcript, "Later");
});

test("only new saves under the enabled setting opt in, even across retries and backdated captures", async () => {
  const { run, state, world } = await setup();
  assert.equal(
    Schema.decodeUnknownSync(settings.schema)({}).transcribeNewRecordings,
    false
  );
  const on = admission.pipe(
    Layer.provide(
      settings.of({
        maxStoredMib: 1024,
        generateTitles: false,
        cleanupInstructions: "",
        cleanupModel: "",
        titleOlderNotes: false,
        transcribeNewRecordings: true,
      })
    )
  );
  await run(recording(id, 500));
  await run(recording(id, 500).pipe(Effect.provide(on)));
  await run(recording(second, 1).pipe(Effect.provide(on)));
  assert.equal(world.records.get(id)?.transcription, undefined);
  assert.equal(world.records.get(second)?.transcription?.status, "queued");
  state.installed = true;
  await run(fillTranscripts);
  const transcript = await run(detail(second));
  assert.equal(transcript.transcript, "Train");
  assert.equal(state.calls, 1);
});

test("a worker restart recovers an expired lease without duplicating an active attempt", async () => {
  const { run, state, world } = await setup();
  await run(recording(id));
  const original = world.records.get(id);
  assert.ok(original);
  world.records.set(id, {
    ...original,
    transcription: {
      status: "running",
      lease: "previous",
      failures: 1,
      nextAt: 60_000,
    },
  });
  state.installed = true;
  await run(fillTranscripts);
  assert.equal(state.calls, 0);
  await run(TestClock.adjust("1 minute"));
  await run(Effect.all([fillTranscripts, fillTranscripts], { concurrency: 2 }));
  assert.equal(state.calls, 1);
  assert.equal(world.records.get(id)?.transcription, undefined);
});

test("an unreadable file exhausts its own attempts without blocking a different recording", async () => {
  const { run, state, world, storage } = await setup();
  await run(recording(id));
  await run(recording(second));
  await run(request);
  await run(call(transcribe, { id: second, action: "queue" }));
  const ref = world.records.get(id)?.wav;
  assert.ok(ref);
  storage.objects.delete(ref.key);
  state.installed = true;
  await run(
    Effect.forEach([1, 2, 3, 4], () =>
      fillTranscripts.pipe(Effect.andThen(TestClock.adjust("10 minutes")))
    )
  );
  assert.equal(state.calls, 1);
  assert.equal(world.records.get(id)?.transcription?.status, "unreadable");
  assert.ok(world.records.get(second)?.transcript);
});

test("the background worker resumes a saved request on the next idle pass", async () => {
  const { run, state, world } = await setup();
  await run(recording(id));
  await run(request);
  await run(
    Effect.scoped(
      Effect.gen(function* resume() {
        yield* Layer.build(transcriptionWorker);
        yield* waitFor(
          "the request to wait for Voice",
          () => world.records.get(id)?.transcription?.status === "waiting"
        );
        state.installed = true;
        yield* TestClock.adjust("1 minute");
        yield* waitFor(
          "the stored transcript",
          () => world.records.get(id)?.transcript !== undefined
        );
      })
    )
  );
  assert.equal(state.calls, 1);
});

test("a crashing recognizer or expired final reservation cannot retry forever", async () => {
  const { run, state, world } = await setup();
  await run(recording(id));
  await run(request);
  state.installed = true;
  world.failures.set(voice.id, "invocation_stopped");
  await run(
    Effect.forEach([1, 2, 3, 4], () =>
      fillTranscripts.pipe(Effect.andThen(TestClock.adjust("10 minutes")))
    )
  );
  const attempts = world.sent.filter((entry) => entry.functionId === voice.id);
  assert.equal(attempts.length, 3);
  assert.equal(
    world.sent.filter((entry) => entry.functionId === doctor.id).length,
    3
  );
  const record = world.records.get(id);
  assert.equal(record?.transcription?.status, "voice_error");
  world.records.set(id, {
    ...record,
    transcription: {
      status: "running",
      nextAt: 0,
      failures: 3,
      lease: "expired",
    },
  });
  await run(fillTranscripts);
  assert.equal(world.records.get(id)?.transcription?.status, "voice_error");
  assert.equal(
    world.sent.filter((entry) => entry.functionId === voice.id).length,
    3
  );
});

test.each([
  { before: true, success: true },
  { before: false, success: true },
  { before: false, success: false },
])(
  "waiting preserves the title result (before reservation $before, success $success)",
  async ({ before, success }) => {
    const { world, run } = await setup();
    await run(
      save(
        {
          id,
          source: "mac",
          audio: "wav",
          text: "Check the train to the mountains for early Saturday",
          createdAt: 1,
        },
        new Uint8Array([2])
      )
    );
    await run(request);
    const original = world.records.get(id);
    assert.ok(original);
    if (before) {
      await run(fillTranscripts);
    }
    await run(
      titleOne(original, () =>
        fillTranscripts.pipe(
          Effect.orDie,
          Effect.andThen(
            success
              ? Effect.succeed("Train")
              : Effect.fail(
                  new InvalidCaptureTitle({ reason: "invalid_output" })
                )
          )
        )
      )
    );
    const record = world.records.get(id);
    assert.equal(record?.transcription?.status, "waiting");
    assert.equal(record?.titleLeaseUntil, undefined);
    if (success) {
      assert.ok(record?.title);
    } else {
      assert.equal(record?.titleAttempts, 1);
    }
  }
);

test.each(["before", "after"])(
  "a timeout %s the index write retains only referenced transcript data",
  async (when) => {
    const { world, storage, run, state } = await setup();
    state.installed = true;
    await run(recording(id));
    await run(request);
    world.transcriptWrite.timeout = when;
    await run(fillTranscripts);
    // The recording, and after a lost answer the transcript and its word times.
    assert.equal(storage.objects.size, when === "before" ? 1 : 3);
    const result = await run(detail(id));
    // Nobody knows whether the write landed, so it is announced either way.
    const steps = ["queued", "running", "transcript"];
    if (when === "before") {
      assert.equal(result.transcription, "retrying");
      assert.deepEqual(announced(world), [...steps, "retrying"]);
    } else {
      assert.equal(result.transcript, "Train");
      assert.deepEqual(announced(world), steps);
    }
  }
);

// Seven minutes at 16 kHz: over what Voice takes at once.
const long = () => {
  const samples = Buffer.alloc(7 * 60 * 32_000, 1);
  return wav({ frame: 2, rate: 16_000, samples }, 0, samples.length);
};
const saveLong = save(
  { audio: "wav", id, createdAt: 1, source: "clip", text: "" },
  long()
);

test("a recording over the inline limit is heard in pieces and kept as one transcript", async () => {
  const { run, state, storage, world } = await setup();
  state.installed = true;
  await run(saveLong);
  await run(request);
  await run(fillTranscripts);
  assert.equal(state.calls, 2);
  assert.ok(state.heard.every((bytes) => bytes <= maxInline));
  assert.equal(
    state.heard.reduce((sum, bytes) => sum + bytes - 44, 0),
    7 * 60 * 32_000
  );
  const heard = await run(detail(id));
  assert.equal(heard.transcript, "Train Train");
  const times = storage.objects.get(world.records.get(id)?.words?.key ?? "");
  const words = Schema.decodeUnknownSync(TimedWords)(times?.toString("utf-8"));
  // The second piece's word is timed from the start of the whole recording.
  assert.equal(words[0]?.start, 0.5);
  const cut = ((state.heard[0] ?? 0) - 44) / 32_000;
  assert.equal(words[1]?.start, cut + 0.5);
  assert.equal(world.records.get(id)?.transcription, undefined);
});

test("cancelling between pieces sends no further audio and keeps nothing", async () => {
  const { run, state, world, storage } = await setup();
  state.installed = true;
  await run(saveLong);
  await run(request);
  state.beforeReply = cancel.pipe(Effect.asVoid);
  await run(fillTranscripts);
  assert.equal(state.calls, 1);
  assert.equal(world.records.get(id)?.transcription, undefined);
  assert.equal(world.records.get(id)?.transcript, undefined);
  assert.equal(storage.objects.size, 1);
});

test("a provider that is away behind the router costs no attempts, before or during a call", async () => {
  const { run, state, world } = await setup();
  state.backend = "router";
  state.installed = true;
  state.problem = "No speech-to-text provider is connected.";
  await run(recording(id));
  await run(request);
  await run(fillTranscripts);
  assert.equal(state.calls, 0);
  assert.equal(world.records.get(id)?.transcription?.status, "waiting");
  // The check says that all is well, and the provider goes away just then.
  state.problem = null;
  for (const code of ["worker_away", "model_missing"]) {
    world.refusals.set(
      voice.id,
      `{"code":"${code}","message":"Not there right now."}`
    );
    // eslint-disable-next-line no-await-in-loop -- one pass after the other
    await run(fillTranscripts);
    assert.equal(world.records.get(id)?.transcription?.status, "waiting");
    assert.equal(world.records.get(id)?.transcription?.failures, 0);
  }
  world.refusals.clear();
  await run(fillTranscripts);
  const heard = await run(detail(id));
  assert.equal(heard.transcript, "Train");
});

test("a transcript cleaned before its lost answer times out keeps what was heard", async () => {
  const { run, state, storage, world } = await setup();
  state.installed = true;
  await run(recording(id));
  await run(request);
  world.transcriptWrite.timeout = "after";
  // Clean-up runs in the seconds before the caller learns that its write timed out.
  world.transcriptWrite.landed = () => {
    const record = world.records.get(id);
    assert.ok(record?.transcript);
    const key = `${record.transcript.key}-clean`;
    storage.objects.set(key, Buffer.from("Train"));
    world.records.set(id, {
      ...record,
      heard: record.transcript,
      transcript: { ...record.transcript, key },
    });
  };
  await run(fillTranscripts);
  const record = world.records.get(id);
  assert.ok(record?.heard);
  assert.deepEqual(
    keysOf(record).filter((key) => !storage.objects.has(key)),
    []
  );
});

test("a long recording renews its lease, so nobody else starts it meanwhile", async () => {
  const { run, state, world } = await setup();
  state.installed = true;
  await run(saveLong);
  await run(request);
  const leases: (number | undefined)[] = [];
  state.beforeReply = Effect.promise(async () => {
    leases.push(world.records.get(id)?.transcription?.nextAt);
    await run(TestClock.adjust("4 minutes"));
  });
  await run(fillTranscripts);
  assert.equal(leases.length, 2);
  assert.equal((leases[1] ?? 0) - (leases[0] ?? 0), 4 * 60_000);
  assert.deepEqual(announced(world), ["queued", "running", "transcript"]);
});
