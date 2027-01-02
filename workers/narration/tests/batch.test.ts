import assert from "node:assert/strict";

import { Deferred, Effect } from "effect";
import { call, CallFailed, eventText, waitFor } from "iii-effect";
import { test } from "vitest";

import type { SpeakRequest } from "../src/callees.ts";
import { batch, NarrationRefused } from "../src/contracts.ts";
import type { Done, Failed, WorkingSchema } from "../src/contracts.ts";
import { fixture, makeWorld, opusClip } from "./harness.ts";
import type { PresetRecord } from "./harness.ts";

const CLIPS = [
  { id: "intro", text: "[monotone] Here is the first line." },
  { id: "middle", text: "And the second one." },
  { id: "outro", text: "That's all." },
];

const PRESETS = {
  calm: {
    chain: [
      { model: "edge", voice: "en-US-Secret" },
      { model: "kokoro", voice: "af_heart" },
    ],
    fallback: "chain",
  },
  fireship: {
    chain: [
      { model: "eleven_v4", settings: { stability: 1 }, voice: "cloned-1" },
      { model: "edge", voice: "en-US-Other" },
    ],
    fallback: "fail",
    tags: { placement: "clause", tag: "[monotone]" },
  },
} satisfies Readonly<Record<string, PresetRecord>>;

type Answer = Done | Failed | typeof WorkingSchema.Type;

const done = (answer: Answer): Done => {
  if (answer.status !== "done") {
    assert.fail(JSON.stringify(answer));
  }
  return answer;
};

const failedOf = (answer: Answer): Failed => {
  if (answer.status !== "failed") {
    assert.fail(JSON.stringify(answer));
  }
  return answer;
};

test("renders every clip in the preset's first voice, in input order, with its length and word times", async () => {
  const world = makeWorld({ presets: PRESETS });
  const result = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(result._tag === "Success");
  const answer = done(result.success);
  assert.equal(answer.fell_back, false);
  assert.equal(answer.cached, false);
  assert.equal(answer.preset, "calm");
  assert.deepEqual(
    answer.clips.map((clip) => clip.id),
    ["intro", "middle", "outro"]
  );
  for (const clip of answer.clips) {
    assert.equal(clip.duration_secs, 1.37);
    assert.equal(clip.model, "edge");
    assert.equal(clip.voice, "en-US-Secret");
    assert.equal(clip.cached, false);
    assert.equal(clip.object.bucket, "narration");
    // <job>/<render>-<voice>/<clip>.<ext>: the first voice of this render.
    assert.match(
      clip.object.key,
      new RegExp(`^${answer.job}/[0-9a-f]{8}-0/${clip.id}\\.ogg$`, "u")
    );
    assert.ok(world.stored.has(`narration/${clip.object.key}`));
  }
  // Tags are not words; the words keep the script's spelling.
  assert.deepEqual(
    answer.clips[0]?.words?.map((word) => word.text),
    ["Here", "is", "the", "first", "line."]
  );
  assert.equal(answer.clips[0]?.characters_billed, CLIPS[0]?.text.length);
  assert.deepEqual(answer.attempts, [
    {
      characters_billed: CLIPS.reduce((sum, clip) => sum + clip.text.length, 0),
      failed: [],
      model: "edge",
      provider: "test-speech",
      rendered: 3,
    },
  ]);
  assert.ok(world.calls.spoken.every((spoken) => spoken.words === true));
  // One start and one end of the batch, told to observers.
  assert.deepEqual(
    world.calls.jobs.map((event) => event.status),
    ["working", "done"]
  );
});

test("a clip's length is the one the router answers", async () => {
  const world = makeWorld({
    presets: PRESETS,
    // Not the 1.37 seconds the file itself plays.
    speak: (request: SpeakRequest) =>
      opusClip(request, { duration_secs: request.text.length / 10 }),
  });
  const result = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    done(result.success).clips.map((clip) => clip.duration_secs),
    CLIPS.map((clip) => clip.text.length / 10)
  );
});

test.each([undefined, null, 0])(
  "a clip the router answers with %s for its length fails, billed and not kept",
  async (length) => {
    const world = makeWorld({
      presets: PRESETS,
      speak: (request: SpeakRequest) => {
        const { duration_secs: _, ...unmeasured } = opusClip(request);
        if (!request.text.includes("second")) {
          return opusClip(request);
        }
        return length === undefined
          ? unmeasured
          : { ...unmeasured, duration_secs: length };
      },
      settings: { concurrency: 1 },
    });
    const result = await world.run(
      call(batch, { clips: CLIPS, preset: "fireship" })
    );
    assert.ok(result._tag === "Success");
    const answer = failedOf(result.success);
    assert.deepEqual(answer.failed, [
      {
        id: "middle",
        message: "the router gave no length for audio of type audio/ogg",
        reason: "unmeasurable",
      },
    ]);
    assert.equal(answer.attempts[0]?.rendered, 2);
    assert.equal(world.stored.size, 0);
  }
);

test("asking again gives the same files, cached, with nothing rendered or billed again, after a restart too", async () => {
  const world = makeWorld({ presets: PRESETS });
  const first = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(first._tag === "Success");
  const spoken = world.calls.spoken.length;
  // A second process on the same state: the worker restarted.
  const again = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(again._tag === "Success");
  const answer = done(again.success);
  assert.equal(world.calls.spoken.length, spoken);
  assert.equal(answer.cached, true);
  assert.ok(answer.clips.every((clip) => clip.cached));
  assert.equal(answer.job, done(first.success).job);
  // By job alone, too.
  const joined = await world.run(call(batch, { job: answer.job }));
  assert.ok(joined._tag === "Success" && done(joined.success).cached);
});

test("pages and word times select from the same render, even after a restart", async () => {
  const world = makeWorld({ presets: PRESETS });
  const first = await world.run(
    Effect.gen(function* reading() {
      const start = done(
        yield* call(batch, {
          clips: CLIPS,
          include_words: false,
          limit: 1,
          preset: "calm",
        })
      );
      assert.equal(start.next_offset, 1);
      const middle = done(
        yield* call(batch, {
          job: start.job,
          offset: start.next_offset,
          limit: 1,
        })
      );
      return { start, middle };
    })
  );
  assert.ok(first._tag === "Success");
  const { start, middle } = first.success;
  assert.equal(start.cached, false);
  assert.equal(start.clips.length, 1);
  assert.equal(start.clips[0]?.words, undefined);
  assert.equal(start.words_omitted, true);
  assert.equal(start.attempts[0]?.rendered, CLIPS.length);
  assert.equal(middle.cached, true);
  assert.equal(middle.clips[0]?.id, "middle");
  assert.ok(middle.clips[0]?.words);
  assert.equal(middle.next_offset, 2);

  const last = await world.run(
    call(batch, {
      job: start.job,
      offset: middle.next_offset,
      include_words: false,
    })
  );
  assert.ok(last._tag === "Success");
  const end = done(last.success);
  assert.equal(end.next_offset, undefined);
  assert.deepEqual(
    end.clips.map((clip) => clip.id),
    ["outro"]
  );
  assert.equal(end.clips[0]?.words, undefined);
  assert.equal(end.clips[0]?.characters_billed, undefined);
  const full = await world.run(call(batch, { job: start.job }));
  assert.ok(full._tag === "Success");
  const original = done(full.success);
  assert.equal(original.clips.length, CLIPS.length);
  assert.ok(original.clips[0]?.words);
  assert.equal(original.attempts[0]?.characters_billed, undefined);
  assert.equal(world.calls.spoken.length, CLIPS.length);
  assert.equal(world.calls.jobs.length, 2);
});

test("a removed file renders the batch again instead of answering with a file that is gone", async () => {
  const world = makeWorld({ presets: PRESETS });
  const first = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(first._tag === "Success");
  const key = done(first.success).clips[1]?.object.key;
  world.stored.delete(`narration/${key}`);
  const again = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(again._tag === "Success");
  assert.equal(done(again.success).cached, false);
  assert.equal(world.calls.spoken.length, 6);
});

test("one failing clip moves the whole batch to the next voice, and its files go", async () => {
  const world = makeWorld({
    presets: PRESETS,
    speak: (request: SpeakRequest) => {
      if (request.model === "edge") {
        return request.text.startsWith("And")
          ? {
              fail: {
                code: "provider_error",
                message: "quota exceeded for this account",
              },
            }
          : opusClip(request, { characters_billed: null });
      }
      return {
        audio_base64: fixture("a.mp3").toString("base64"),
        duration_secs: 1.37,
        mime: "audio/mpeg",
        model: "kokoro",
        provider: "test-speech",
        voice: request.voice ?? null,
      };
    },
    settings: { concurrency: 1 },
  });
  const result = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(result._tag === "Success");
  const answer = done(result.success);
  assert.equal(answer.fell_back, true);
  assert.ok(
    answer.clips.every(
      (clip) => clip.model === "kokoro" && clip.mime === "audio/mpeg"
    )
  );
  assert.ok(answer.clips.every((clip) => clip.characters_billed === undefined));
  // The first voice rendered one clip (billed, its amount unknown), failed the second and never
  // started the third.
  assert.deepEqual(answer.attempts[0], {
    failed: [
      {
        id: "middle",
        message: "provider_error: quota exceeded for this account",
        reason: "quota",
      },
    ],
    model: "edge",
    provider: "test-speech",
    rendered: 1,
  });
  assert.equal(
    world.calls.spoken.filter((spoken) => spoken.model === "edge").length,
    2
  );
  // No word times from the second voice: said, not guessed.
  assert.ok(
    answer.clips.every(
      (clip) => clip.words === undefined && clip.words_note !== undefined
    )
  );
  // The first voice's file is gone; only the second voice's are kept.
  // The first voice's file is gone: only the second voice's, in a folder of its own, are kept.
  const clipsDeleted = world.calls.deleted.filter(
    (key) => !key.endsWith("/.ready")
  );
  assert.equal(clipsDeleted.length, 1);
  assert.match(clipsDeleted[0] ?? "", /-0\/intro\.ogg$/u);
  assert.ok(answer.clips.every((clip) => clip.object.key.includes("-1/")));
  assert.deepEqual(
    [...world.stored.keys()].toSorted(),
    answer.clips.map((clip) => `narration/${clip.object.key}`).toSorted()
  );
});

test("a preset that says fail fails the batch naming the clip and why, keeping nothing", async () => {
  const world = makeWorld({
    presets: PRESETS,
    speak: (request: SpeakRequest) =>
      request.text.includes("second")
        ? { fail: { code: "401", message: "invalid api key" } }
        : opusClip(request),
    settings: { concurrency: 1 },
  });
  const result = await world.run(
    call(batch, { clips: CLIPS, preset: "fireship" })
  );
  assert.ok(result._tag === "Success");
  const answer = failedOf(result.success);
  assert.deepEqual(
    answer.failed.map((clip) => [clip.id, clip.reason]),
    [["middle", "key"]]
  );
  assert.equal(answer.attempts.length, 1);
  assert.equal(world.stored.size, 0);
  // The preset's settings and tag reached the router; the tag is on the text, not the words.
  assert.deepEqual(world.calls.spoken[0]?.settings, { stability: 1 });
  assert.equal(world.calls.spoken[1]?.text, "[monotone] And the second one.");
  assert.deepEqual(world.calls.jobs.at(-1)?.failed, ["middle"]);
});

test("word times that are not the clip's words are dropped, with why", async () => {
  const world = makeWorld({
    presets: PRESETS,
    speak: (request: SpeakRequest) =>
      opusClip(request, { words: [{ end: 1, start: 0, text: "Hmm" }] }),
  });
  const result = await world.run(
    call(batch, { clips: CLIPS.slice(1), preset: "calm" })
  );
  assert.ok(result._tag === "Success");
  const [clip] = done(result.success).clips;
  assert.equal(clip?.words, undefined);
  assert.equal(clip?.words_note, "the provider gave 1 word times for 4 words");
});

test("a voice worker without presets is said, and a voice and model still work", async () => {
  const world = makeWorld({ presets: "absent" });
  const refused = await world.run(
    call(batch, { clips: CLIPS, preset: "calm" })
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof NarrationRefused
  );
  assert.equal(refused.failure.reason, "presets_unavailable");
  const result = await world.run(
    call(batch, { clips: CLIPS, model: "edge", voice: "en-GB-Someone" })
  );
  assert.ok(result._tag === "Success");
  const answer = done(result.success);
  assert.equal(answer.preset, undefined);
  assert.ok(
    world.calls.spoken.every((spoken) => spoken.voice === "en-GB-Someone")
  );
});

test("a language finds its preset as the voice worker matches it, else the default language's", async () => {
  const world = makeWorld({
    presets: PRESETS,
    voiceSettings: { languages: { "en-US": { speak: "calm" } } },
  });
  // `en` finds the lone `en-US`.
  const english = await world.run(
    call(batch, { clips: CLIPS, language: "en" })
  );
  assert.ok(english._tag === "Success");
  assert.equal(done(english.success).preset, "calm");
  assert.equal(done(english.success).used_default_language, undefined);
  const none = await world.run(call(batch, { clips: CLIPS, language: "fr" }));
  assert.ok(
    none._tag === "Failure" && none.failure instanceof NarrationRefused
  );
  assert.equal(none.failure.reason, "no_voice");
  const fallback = makeWorld({
    presets: PRESETS,
    voiceSettings: {
      default_language: "en-US",
      languages: { "de-DE": {}, "en-US": { speak: "calm" } },
    },
  });
  const french = await fallback.run(
    call(batch, { clips: CLIPS, language: "fr" })
  );
  assert.ok(french._tag === "Success");
  const answer = done(french.success);
  assert.equal(answer.preset, "calm");
  assert.equal(answer.used_default_language, true);
  const again = await fallback.run(call(batch, { job: answer.job }));
  assert.ok(again._tag === "Success");
  assert.equal(done(again.success).used_default_language, true);
});

test("refuses repeated ids, empty clips and an unknown job before anything is rendered", async () => {
  const world = makeWorld({ presets: PRESETS });
  const twice = await world.run(
    call(batch, {
      clips: [CLIPS[0], CLIPS[0]].filter((clip) => clip !== undefined),
      preset: "calm",
    })
  );
  assert.ok(
    twice._tag === "Failure" && twice.failure instanceof NarrationRefused
  );
  const empty = await world.run(
    call(batch, { clips: [{ id: "a", text: "[sighs]" }], preset: "calm" })
  );
  assert.ok(
    empty._tag === "Failure" && empty.failure instanceof NarrationRefused
  );
  const unknown = await world.run(call(batch, { job: "nothing" }));
  assert.ok(
    unknown._tag === "Failure" && unknown.failure instanceof NarrationRefused
  );
  assert.equal(unknown.failure.reason, "unknown_job");
  assert.equal(world.calls.spoken.length, 0);
});

test("a slow batch answers working, keeps running, and is joined by its job, told once", async () => {
  const gate = Effect.runSync(Deferred.make<boolean>());
  const world = makeWorld({
    presets: PRESETS,
    speak: (request: SpeakRequest) =>
      Deferred.await(gate).pipe(Effect.as(opusClip(request))),
  });
  const result = await world.run(
    Effect.gen(function* slowBatch() {
      const first = yield* call(batch, {
        clips: CLIPS,
        preset: "calm",
        wait_seconds: 0,
      });
      assert.equal(first.status, "working");
      // Joining while it runs starts nothing new.
      const second = yield* call(batch, {
        clips: CLIPS,
        preset: "calm",
        wait_seconds: 0,
      });
      assert.equal(second.status, "working");
      yield* Deferred.succeed(gate, true);
      const ended = yield* call(batch, { job: first.job, wait_seconds: 30 });
      const again = yield* call(batch, { job: first.job });
      return { again, ended };
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(done(result.success.ended).cached, false);
  assert.equal(done(result.success.again).cached, true);
  assert.equal(world.calls.spoken.length, 3);
});

test("the wide events carry counts and models, never the text or the voice", async () => {
  const world = makeWorld({ presets: PRESETS });
  const result = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(result._tag === "Success");
  await Effect.runPromise(
    waitFor("the batch's own event", () =>
      eventText(world.calls.events).includes('"attempts":')
    )
  );
  const text = eventText(world.calls.events);
  assert.ok(text.includes('"model":"edge"'));
  for (const secret of [
    "first line",
    "second one",
    "en-US-Secret",
    "monotone",
    fixture("c.ogg").toString("base64").slice(0, 40),
  ]) {
    assert.ok(!text.includes(secret), secret);
  }
});

test("an answer told again carries no billed characters, done or failed", async () => {
  const world = makeWorld({ presets: PRESETS });
  const first = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  const again = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(first._tag === "Success" && again._tag === "Success");
  assert.ok(done(first.success).attempts[0]?.characters_billed !== undefined);
  const told = done(again.success);
  assert.ok(told.clips.every((clip) => clip.characters_billed === undefined));
  assert.ok(
    told.attempts.every((attempt) => attempt.characters_billed === undefined)
  );
});

test("a failed batch is not handed to the next call: a retry renders again", async () => {
  let down = true;
  const world = makeWorld({
    presets: PRESETS,
    speak: (request: SpeakRequest) =>
      down
        ? { fail: { code: "provider_error", message: "quota exceeded" } }
        : opusClip(request),
  });
  const result = await world.run(
    Effect.gen(function* retry() {
      const failed = yield* call(batch, { clips: CLIPS, preset: "fireship" });
      // Joining it by its job tells the failure again, without its billed figures.
      const joined = yield* call(batch, { job: failed.job });
      down = false;
      const retried = yield* call(batch, { clips: CLIPS, preset: "fireship" });
      return { failed, joined, retried };
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(failedOf(result.success.failed).cached, false);
  assert.equal(failedOf(result.success.joined).cached, true);
  assert.equal(done(result.success.retried).cached, false);
});

test("fresh renders a finished batch again, even while it is still in memory", async () => {
  const world = makeWorld({ presets: PRESETS });
  const result = await world.run(
    Effect.gen(function* twice() {
      yield* call(batch, { clips: CLIPS, preset: "calm" });
      return yield* call(batch, { clips: CLIPS, fresh: true, preset: "calm" });
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(done(result.success).cached, false);
  assert.equal(world.calls.spoken.length, 6);
});

test("entries a device renders are skipped, and skipping is no fallback", async () => {
  const world = makeWorld({
    presets: {
      device: {
        chain: [
          { model: "apple", voice: "Samantha", where: "device" },
          { model: "edge", voice: "en-US-Secret" },
        ],
        fallback: "fail",
      },
      only: { chain: [{ model: "apple", where: "device" }] },
    },
  });
  const result = await world.run(
    call(batch, { clips: CLIPS, preset: "device" })
  );
  assert.ok(result._tag === "Success");
  const answer = done(result.success);
  assert.equal(answer.fell_back, false);
  assert.ok(world.calls.spoken.every((spoken) => spoken.model === "edge"));
  const only = await world.run(call(batch, { clips: CLIPS, preset: "only" }));
  assert.ok(only._tag === "Success");
  assert.match(failedOf(only.success).message, /device/u);
});

test("a state or storage worker that does not answer is refused, never taken for nothing kept", async () => {
  const down = makeWorld({ presets: PRESETS, stateDown: true });
  const refused = await down.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof NarrationRefused
  );
  assert.equal(refused.failure.reason, "unavailable");
  assert.equal(down.calls.spoken.length, 0);
});

test("a worker stopping mid-batch deletes what it stored", async () => {
  const gate = Effect.runSync(Deferred.make<boolean>());
  const world = makeWorld({
    presets: PRESETS,
    settings: { concurrency: 2 },
    speak: (request: SpeakRequest) =>
      request.text.startsWith("And")
        ? Deferred.await(gate).pipe(Effect.as(opusClip(request)))
        : opusClip(request),
  });
  const result = await world.run(
    Effect.gen(function* stopMidway() {
      yield* call(batch, { clips: CLIPS, preset: "calm", wait_seconds: 0 });
      yield* waitFor("the first clip stored", () => world.stored.size > 0);
    })
  );
  assert.ok(result._tag === "Success");
  await Effect.runPromise(
    waitFor("the stored clip deleted", () => world.stored.size === 0)
  );
  assert.ok(world.calls.deleted.length > 0);
});

test("only the preset's first voice reads its tag; a fallback voice reads the text as written", async () => {
  const world = makeWorld({
    presets: {
      tagged: {
        chain: [
          { model: "eleven_v4", voice: "a" },
          { model: "edge", voice: "b" },
        ],
        tags: { placement: "sentence", tag: "[calm]" },
      },
    },
    speak: (request: SpeakRequest) =>
      request.model === "eleven_v4"
        ? {
            fail: {
              code: "invocation_failed",
              message: "router/provider_rate_limited: slow down",
            },
          }
        : opusClip(request),
    settings: { concurrency: 1 },
  });
  const result = await world.run(
    call(batch, { clips: CLIPS.slice(1), preset: "tagged" })
  );
  assert.ok(result._tag === "Success");
  const answer = done(result.success);
  assert.equal(answer.fell_back, true);
  assert.equal(answer.attempts[0]?.failed[0]?.reason, "quota");
  assert.deepEqual(
    world.calls.spoken.map((spoken) => [spoken.model, spoken.text]),
    [
      ["eleven_v4", "[calm] And the second one."],
      ["edge", "And the second one."],
      ["edge", "That's all."],
    ]
  );
});

test("a render forgets the files of the render before it, in whatever type they were", async () => {
  let mp3 = false;
  const world = makeWorld({
    presets: PRESETS,
    speak: (request: SpeakRequest) =>
      mp3
        ? opusClip(request, {
            audio_base64: fixture("a.mp3").toString("base64"),
            mime: "audio/mpeg",
          })
        : opusClip(request),
  });
  const first = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(first._tag === "Success");
  mp3 = true;
  const again = await world.run(
    call(batch, { clips: CLIPS, fresh: true, preset: "calm" })
  );
  assert.ok(again._tag === "Success");
  assert.deepEqual(
    [...world.stored.keys()].toSorted(),
    done(again.success)
      .clips.map((clip) => `narration/${clip.object.key}`)
      .toSorted()
  );
  assert.ok([...world.stored.keys()].every((key) => key.endsWith(".mp3")));
});

test("a provider that answered is billed even when the router could not use its answer", async () => {
  const world = makeWorld({
    presets: PRESETS,
    speak: (request: SpeakRequest) =>
      request.model === "edge"
        ? {
            fail: {
              code: "invocation_failed",
              message:
                "router/bad_provider_response: provider::edge::speak returned empty audio_base64",
            },
          }
        : opusClip(request),
    settings: { concurrency: 1 },
  });
  const result = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(result._tag === "Success");
  const [first] = done(result.success).attempts;
  assert.equal(first?.rendered, 1);
  assert.equal(first?.characters_billed, undefined);
});

test("the router's own codes decide the reason", async () => {
  const world = makeWorld({
    presets: PRESETS,
    speak: () => ({
      fail: {
        code: "invocation_failed",
        message: "router/provider_auth_expired: sign in again",
      },
    }),
  });
  const result = await world.run(
    call(batch, { clips: CLIPS, model: "edge", voice: "x" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(failedOf(result.success).failed[0]?.reason, "key");
});

test("a storage worker that does not answer whether a kept file is there is refused", async () => {
  const world = makeWorld({ presets: PRESETS });
  const first = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(first._tag === "Success");
  const gone = makeWorld({
    presets: PRESETS,
    state: world.state,
    storageAbsent: true,
  });
  const refused = await gone.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof NarrationRefused
  );
  assert.equal(refused.failure.reason, "unavailable");
  assert.equal(gone.calls.spoken.length, 0);
});

test("a batch stopped by its worker says it ended", async () => {
  const gate = Effect.runSync(Deferred.make<boolean>());
  const world = makeWorld({
    presets: PRESETS,
    speak: (request: SpeakRequest) =>
      Deferred.await(gate).pipe(Effect.as(opusClip(request))),
  });
  const result = await world.run(
    Effect.gen(function* stop() {
      yield* call(batch, { clips: CLIPS, preset: "calm", wait_seconds: 0 });
      yield* waitFor(
        "a call to the router",
        () => world.calls.spoken.length > 0
      );
    })
  );
  assert.ok(result._tag === "Success");
  await Effect.runPromise(
    waitFor("the end of the batch announced", () =>
      world.calls.jobs.some((event) => event.status === "failed")
    )
  );
});

test("clip ids that differ only in case are refused", async () => {
  const world = makeWorld({ presets: PRESETS });
  const twice = await world.run(
    call(batch, {
      clips: [
        { id: "Intro", text: "One." },
        { id: "intro", text: "Two." },
      ],
      preset: "calm",
    })
  );
  assert.ok(
    twice._tag === "Failure" && twice.failure instanceof NarrationRefused
  );
});

test("a batch that failed while nobody waited is told to the next call before anything starts over", async () => {
  const gate = Effect.runSync(Deferred.make<boolean>());
  let calls = 0;
  const world = makeWorld({
    presets: PRESETS,
    speak: () => {
      calls += 1;
      return calls === 1
        ? Deferred.await(gate).pipe(
            Effect.andThen(
              Effect.fail(
                new CallFailed({
                  code: "invocation_failed",
                  functionId: "router::speak",
                  message: "router/provider_rate_limited: slow",
                })
              )
            )
          )
        : opusClip({ text: "x" });
    },
    settings: { concurrency: 1 },
  });
  const result = await world.run(
    Effect.gen(function* poll() {
      const first = yield* call(batch, {
        clips: CLIPS.slice(0, 1),
        preset: "fireship",
        wait_seconds: 0,
      });
      yield* Deferred.succeed(gate, true);
      yield* waitFor("the batch to end", () =>
        world.calls.jobs.some((event) => event.status === "failed")
      );
      const told = yield* call(batch, {
        clips: CLIPS.slice(0, 1),
        preset: "fireship",
      });
      const again = yield* call(batch, {
        clips: CLIPS.slice(0, 1),
        preset: "fireship",
      });
      return { again, first, told };
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.first.status, "working");
  assert.equal(failedOf(result.success.told).cached, false);
  assert.equal(done(result.success.again).cached, false);
  const renders = new Set(world.calls.jobs.map((event) => event.render));
  assert.equal(renders.size, 2);
});

test("a router call that timed out was sent, and counts as billed by an unknown amount", async () => {
  const world = makeWorld({
    presets: PRESETS,
    speak: () => ({
      fail: {
        code: "TIMEOUT",
        message: "router::speak did not answer in 150s",
      },
    }),
  });
  const result = await world.run(
    call(batch, { clips: CLIPS.slice(0, 1), model: "edge", voice: "x" })
  );
  assert.ok(result._tag === "Success");
  const [attempt] = failedOf(result.success).attempts;
  assert.equal(attempt?.rendered, 1);
  assert.equal(attempt?.characters_billed, undefined);
  assert.equal(attempt?.failed[0]?.reason, "provider_down");
});

test("a batch past its time limit fails each unfinished clip with timeout, counts what it sent and keeps nothing", async () => {
  const world = makeWorld({
    presets: PRESETS,
    settings: { concurrency: 2, timeoutMinutes: 0.01 },
    speak: (request: SpeakRequest) =>
      request.text.startsWith("[monotone]") ? opusClip(request) : Effect.never,
  });
  const result = await world.run(
    call(batch, { clips: CLIPS, preset: "calm", wait_seconds: 20 })
  );
  assert.ok(result._tag === "Success");
  const answer = failedOf(result.success);
  assert.deepEqual(
    answer.failed.map((clip) => [clip.id, clip.reason]),
    [
      ["middle", "timeout"],
      ["outro", "timeout"],
    ]
  );
  // Three calls sent: one answered, two still out when time ran out.
  assert.equal(answer.attempts[0]?.rendered, 3);
  assert.equal(answer.attempts[0]?.characters_billed, undefined);
  assert.equal(world.stored.size, 0);
});

test("a stopped batch's billed calls reach its own event", async () => {
  const gate = Effect.runSync(Deferred.make<boolean>());
  const world = makeWorld({
    presets: PRESETS,
    settings: { concurrency: 2 },
    speak: (request: SpeakRequest) =>
      Deferred.await(gate).pipe(Effect.as(opusClip(request))),
  });
  const result = await world.run(
    Effect.gen(function* stop() {
      yield* call(batch, { clips: CLIPS, preset: "calm", wait_seconds: 0 });
      yield* waitFor("two calls out", () => world.calls.spoken.length === 2);
    })
  );
  assert.ok(result._tag === "Success");
  await Effect.runPromise(
    waitFor("the batch's own event", () =>
      eventText(world.calls.events).includes('"rendered":2')
    )
  );
  assert.ok(eventText(world.calls.events).includes('"billed":null'));
});

test("a failure nobody heard is kept, and told once, after the worker restarted", async () => {
  const gate = Effect.runSync(Deferred.make<boolean>());
  const world = makeWorld({
    presets: PRESETS,
    speak: () =>
      Deferred.await(gate).pipe(
        Effect.andThen(
          Effect.fail(
            new CallFailed({
              code: "invocation_failed",
              functionId: "router::speak",
              message: "router/provider_rate_limited: slow",
            })
          )
        )
      ),
  });
  const started = await world.run(
    Effect.gen(function* failUnheard() {
      const first = yield* call(batch, {
        clips: CLIPS.slice(0, 1),
        preset: "fireship",
        wait_seconds: 0,
      });
      yield* Deferred.succeed(gate, true);
      yield* waitFor("the batch to end", () =>
        world.calls.jobs.some((event) => event.status === "failed")
      );
      return first;
    })
  );
  assert.ok(started._tag === "Success");
  // A new process on the same state: nothing in memory.
  const told = await world.run(call(batch, { job: started.success.job }));
  const again = await world.run(call(batch, { job: started.success.job }));
  assert.ok(told._tag === "Success" && again._tag === "Success");
  assert.equal(failedOf(told.success).cached, false);
  assert.ok(failedOf(told.success).attempts.length > 0);
  assert.equal(failedOf(again.success).cached, true);
});

test("a fresh render that fails leaves the earlier one as it was", async () => {
  let down = false;
  const world = makeWorld({
    presets: PRESETS,
    speak: (request: SpeakRequest) =>
      down
        ? {
            fail: {
              code: "invocation_failed",
              message: "router/provider_rate_limited: slow",
            },
          }
        : opusClip(request),
  });
  const first = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(first._tag === "Success");
  down = true;
  const fresh = await world.run(
    call(batch, { clips: CLIPS, fresh: true, preset: "calm" })
  );
  assert.ok(fresh._tag === "Success");
  failedOf(fresh.success);
  const kept = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(kept._tag === "Success");
  const answer = done(kept.success);
  assert.deepEqual(
    answer.clips.map((clip) => clip.object.key),
    done(first.success).clips.map((clip) => clip.object.key)
  );
  assert.ok(
    answer.clips.every((clip) =>
      world.stored.has(`narration/${clip.object.key}`)
    )
  );
});

test("while state takes no writes, an answer goes out without its billed figures rather than twice", async () => {
  let writesDown = false;
  const world = makeWorld({
    presets: PRESETS,
    speak: () => ({
      fail: {
        code: "invocation_failed",
        message: "router/provider_rate_limited: slow",
      },
    }),
    stateWritesDown: () => writesDown,
  });
  const result = await world.run(
    Effect.gen(function* twice() {
      const first = yield* call(batch, {
        clips: CLIPS.slice(0, 1),
        model: "edge",
        voice: "x",
      });
      writesDown = true;
      const retry = yield* call(batch, {
        clips: CLIPS.slice(0, 1),
        model: "edge",
        voice: "x",
      });
      return { first, retry };
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(failedOf(result.success.first).cached, false);
  // Its keeping may still land, so state, not this process, has to decide who hears it first,
  // and state does not answer: it is told without its billed figures.
  assert.equal(failedOf(result.success.retry).cached, true);
});

test("a done answer whose files went before anyone heard it is told as a storage failure", async () => {
  const gate = Effect.runSync(Deferred.make<boolean>());
  const world = makeWorld({
    presets: PRESETS,
    speak: (request: SpeakRequest) =>
      Deferred.await(gate).pipe(Effect.as(opusClip(request))),
  });
  const started = await world.run(
    Effect.gen(function* unheard() {
      const first = yield* call(batch, {
        clips: CLIPS,
        preset: "calm",
        wait_seconds: 0,
      });
      assert.equal(first.status, "working");
      yield* Deferred.succeed(gate, true);
      yield* waitFor("the batch to end", () =>
        world.calls.jobs.some((event) => event.status === "done")
      );
      return first;
    })
  );
  assert.ok(started._tag === "Success");
  world.stored.clear();
  // A new process: nothing in memory, the kept answer untold and its files gone.
  const told = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(told._tag === "Success");
  const answer = failedOf(told.success);
  assert.equal(answer.cached, false);
  assert.ok(answer.failed.every((clip) => clip.reason === "storage"));
  assert.ok(answer.attempts[0]?.characters_billed !== undefined);
});

test("a call the router's own time limit cut off had reached the provider, and counts as billed", async () => {
  const world = makeWorld({
    presets: PRESETS,
    speak: () => ({
      fail: { code: "invocation_failed", message: "invocation timed out" },
    }),
  });
  const result = await world.run(
    call(batch, { clips: CLIPS.slice(0, 1), model: "edge", voice: "x" })
  );
  assert.ok(result._tag === "Success");
  const [attempt] = failedOf(result.success).attempts;
  assert.equal(attempt?.rendered, 1);
  assert.equal(attempt?.characters_billed, undefined);
});

test("a keeping that lands late, after its answer was told, does not let it be told again", async () => {
  // Only the next compare-and-set is late: the render's keeping.
  let late = false;
  const world = makeWorld({
    lateSwaps: () => {
      const now = late;
      late = false;
      return now;
    },
    presets: PRESETS,
  });
  const first = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(first._tag === "Success");
  const fresh = await world.run(
    Effect.gen(function* freshWithLateKeep() {
      late = true;
      return yield* call(batch, { clips: CLIPS, fresh: true, preset: "calm" });
    })
  );
  assert.ok(fresh._tag === "Success");
  assert.equal(done(fresh.success).cached, false);
  await Effect.runPromise(
    waitFor("the late keeping to land", () => world.calls.landedLate.length > 0)
  );
  // A new process: the late write landed after the answer was marked told, and did not undo it.
  const again = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(again._tag === "Success");
  assert.equal(done(again.success).cached, true);
});

test("an answer whose keeping landed late is told first once, across two processes", async () => {
  const gate = Effect.runSync(Deferred.make<boolean>());
  let late = false;
  const world = makeWorld({
    lateSwaps: () => {
      const now = late;
      late = false;
      return now;
    },
    presets: PRESETS,
    speak: (request: SpeakRequest) =>
      Deferred.await(gate).pipe(Effect.as(opusClip(request))),
  });
  const result = await world.run(
    Effect.gen(function* twoProcesses() {
      const first = yield* call(batch, {
        clips: CLIPS,
        preset: "calm",
        wait_seconds: 0,
      });
      late = true;
      yield* Deferred.succeed(gate, true);
      yield* waitFor(
        "the late keeping to land",
        () => world.calls.landedLate.length > 0
      );
      // Another process asks with the same clips while this one still holds the batch.
      const other = yield* Effect.promise(
        async () =>
          await world.run(call(batch, { clips: CLIPS, preset: "calm" }))
      );
      const here = yield* call(batch, { job: first.job });
      return { here, other };
    })
  );
  assert.ok(result._tag === "Success");
  const { here, other } = result.success;
  assert.ok(other._tag === "Success");
  // Exactly one of the two hears it first, with the billed figures.
  const firsts = [done(other.success), done(here)].filter(
    (answer) => !answer.cached
  );
  assert.equal(firsts.length, 1);
});

test("an answer told while state was away, its keeping landing late, is not told first again", async () => {
  const gate = Effect.runSync(Deferred.make<boolean>());
  let late = false;
  let readsDown = false;
  const world = makeWorld({
    lateSwaps: () => {
      const now = late;
      late = false;
      return now;
    },
    presets: PRESETS,
    speak: (request: SpeakRequest) =>
      Deferred.await(gate).pipe(Effect.as(opusClip(request))),
    stateReadsDown: () => readsDown,
  });
  const result = await world.run(
    Effect.gen(function* awayThenBack() {
      const first = yield* call(batch, {
        clips: CLIPS,
        preset: "calm",
        wait_seconds: 0,
      });
      late = true;
      yield* Deferred.succeed(gate, true);
      yield* waitFor(
        "the late keeping to land",
        () => world.calls.landedLate.length > 0
      );
      readsDown = true;
      const away = yield* call(batch, { job: first.job });
      readsDown = false;
      const back = yield* call(batch, { job: first.job });
      const other = yield* Effect.promise(
        async () =>
          await world.run(call(batch, { clips: CLIPS, preset: "calm" }))
      );
      return { away, back, other };
    })
  );
  assert.ok(result._tag === "Success");
  const { away, back, other } = result.success;
  assert.ok(other._tag === "Success");
  const firsts = [done(away), done(back), done(other.success)].filter(
    (answer) => !answer.cached
  );
  assert.ok(firsts.length <= 1);
});

test("an answer another process told and then replaced is never told first again, nor its gone files", async () => {
  const gate = Effect.runSync(Deferred.make<boolean>());
  const world = makeWorld({
    presets: PRESETS,
    speak: (request: SpeakRequest) =>
      Deferred.await(gate).pipe(Effect.as(opusClip(request))),
  });
  const result = await world.run(
    Effect.gen(function* replacedElsewhere() {
      const first = yield* call(batch, {
        clips: CLIPS,
        preset: "calm",
        wait_seconds: 0,
      });
      yield* Deferred.succeed(gate, true);
      yield* waitFor("the batch to end", () =>
        world.calls.jobs.some((event) => event.status === "done")
      );
      // Another process hears it first, then renders it fresh, replacing it.
      const heard = yield* Effect.promise(
        async () =>
          await world.run(call(batch, { clips: CLIPS, preset: "calm" }))
      );
      const fresh = yield* Effect.promise(
        async () =>
          await world.run(
            call(batch, { clips: CLIPS, fresh: true, preset: "calm" })
          )
      );
      const here = yield* call(batch, { job: first.job });
      return { fresh, heard, here };
    })
  );
  assert.ok(result._tag === "Success");
  const { fresh, heard, here } = result.success;
  assert.ok(heard._tag === "Success" && fresh._tag === "Success");
  assert.equal(done(heard.success).cached, false);
  const answer = done(here);
  assert.equal(answer.cached, true);
  assert.ok(
    answer.clips.every((clip) =>
      world.stored.has(`narration/${clip.object.key}`)
    )
  );
});

test("a storage error that only mentions something missing is not a file gone, and nothing renders again", async () => {
  const world = makeWorld({ presets: PRESETS });
  const first = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(first._tag === "Success");
  const spoken = world.calls.spoken.length;
  const broken = makeWorld({
    presets: PRESETS,
    state: world.state,
    storageFails: JSON.stringify({
      code: "PROVIDER_ERROR",
      message: "Function secrets::resolve not found",
    }),
  });
  const refused = await broken.run(
    call(batch, { clips: CLIPS, preset: "calm" })
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof NarrationRefused
  );
  assert.equal(refused.failure.reason, "unavailable");
  assert.equal(broken.calls.spoken.length, 0);
  assert.equal(world.calls.spoken.length, spoken);
});

test("a preset whose voices are all a device's names every clip it could not render", async () => {
  const world = makeWorld({
    presets: { only: { chain: [{ model: "apple", where: "device" }] } },
  });
  const result = await world.run(call(batch, { clips: CLIPS, preset: "only" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    failedOf(result.success).failed.map((clip) => clip.id),
    ["intro", "middle", "outro"]
  );
});

test("a model without a voice is refused, not quietly ignored", async () => {
  const world = makeWorld({ presets: PRESETS });
  const refused = await world.run(
    call(batch, { clips: CLIPS, model: "edge", preset: "calm" })
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof NarrationRefused
  );
  assert.equal(refused.failure.reason, "bad_input");
});

test("a bucket that takes no files refuses before anything is rendered or billed", async () => {
  const world = makeWorld({
    presets: PRESETS,
    storageFails: JSON.stringify({
      code: "UNKNOWN_BUCKET",
      message: "no bucket narration",
    }),
  });
  const refused = await world.run(
    call(batch, { clips: CLIPS, preset: "calm" })
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof NarrationRefused
  );
  assert.equal(refused.failure.reason, "unavailable");
  assert.match(
    refused.failure.message,
    /does not take files \(UNKNOWN_BUCKET\)/u
  );
  assert.equal(world.calls.spoken.length, 0);
});

test("a put that fails ends the chain: another voice cannot mend storage", async () => {
  const world = makeWorld({
    presets: PRESETS,
    putFails: JSON.stringify({ code: "PROVIDER_ERROR", message: "disk full" }),
    settings: { concurrency: 1 },
  });
  const result = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(result._tag === "Success");
  const answer = failedOf(result.success);
  assert.equal(answer.attempts.length, 1);
  assert.equal(answer.failed[0]?.reason, "storage");
  assert.ok(world.calls.spoken.every((spoken) => spoken.model === "edge"));
});

test("a preset named with spaces around it is the same preset and the same job", async () => {
  const world = makeWorld({ presets: PRESETS });
  const first = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  const padded = await world.run(
    call(batch, { clips: CLIPS, preset: " calm " })
  );
  assert.ok(first._tag === "Success" && padded._tag === "Success");
  assert.equal(done(padded.success).job, done(first.success).job);
  assert.equal(done(padded.success).cached, true);
  const blank = await world.run(call(batch, { clips: CLIPS, preset: " " }));
  assert.ok(
    blank._tag === "Failure" && blank.failure instanceof NarrationRefused
  );
});

test("a bucket whose reads are refused but which takes files still renders", async () => {
  const world = makeWorld({
    headFails: JSON.stringify({ code: "PROVIDER_AUTH_FAILED", message: "403" }),
    presets: PRESETS,
  });
  const result = await world.run(call(batch, { clips: CLIPS, preset: "calm" }));
  assert.ok(result._tag === "Success");
  assert.equal(done(result.success).cached, false);
});

test("a batch past its time keeps the reason a clip already failed with", async () => {
  const world = makeWorld({
    presets: { one: { chain: [{ model: "edge", voice: "a" }] } },
    settings: { concurrency: 3, timeoutMinutes: 0.01 },
    speak: (request: SpeakRequest) =>
      request.text.startsWith("And")
        ? {
            fail: {
              code: "invocation_failed",
              message: "router/provider_rate_limited: slow",
            },
          }
        : Effect.never,
  });
  const result = await world.run(
    call(batch, { clips: CLIPS, preset: "one", wait_seconds: 20 })
  );
  assert.ok(result._tag === "Success");
  const reasons = new Map(
    failedOf(result.success).failed.map((clip) => [clip.id, clip.reason])
  );
  assert.equal(reasons.get("middle"), "quota");
  assert.equal(reasons.get("intro"), "timeout");
});
