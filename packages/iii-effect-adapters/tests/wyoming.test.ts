import assert from "node:assert/strict";
import { Buffer } from "node:buffer";

import { Effect, Schema } from "effect";
import { CallFailed } from "iii-effect";
import { test } from "vitest";

import { wyoming } from "../src/wyoming.ts";
import { testWorker } from "./support/test-worker.ts";

// Python wave, two signed samples. The first contains a newline.
const wav = "UklGRigAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQQAAAAKAP+A";
const settings = {
  languages: {
    de: { speak: "local", transcribe: { final: "recognizer" } },
    en: { speak: "mobile" },
  },
  presets: {
    local: { chain: [{ model: "reader" }] },
    mobile: { chain: [{ model: "other", where: "device" }] },
  },
};
const line = (type: string, data: Schema.JsonObject = {}, length = 0) =>
  Buffer.from(`${JSON.stringify({ data, payload_length: length, type })}\n`);

const decode = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      data_length: Schema.Int,
      payload_length: Schema.Int,
      type: Schema.String,
    })
  )
);
const unpack = (bytes: Buffer) => {
  const end = bytes.indexOf(10);
  assert.ok(end > 0);
  const header = decode(bytes.toString("utf-8", 0, end));
  const start = end + 1 + header.data_length;
  assert.equal(start + header.payload_length, bytes.length);
  const data = Schema.decodeSync(Schema.fromJsonString(Schema.Json))(
    bytes.toString("utf-8", end + 1, start)
  );
  return { data, payload: bytes.subarray(start), type: header.type };
};

interface Answers {
  readonly settings?: Schema.Json;
  readonly audio?: string;
  readonly mime?: string;
  readonly fail?: string;
}
const run = async (bytes: Buffer, answers: Answers = {}) => {
  const calls: { id: string; input: unknown }[] = [];
  const worker = testWorker({
    intercept: ({ functionId, payload }) => {
      calls.push({ id: functionId, input: payload });
      if (functionId === answers.fail) {
        return Effect.fail(
          new CallFailed({
            code: "unavailable",
            functionId,
            message: "private details",
          })
        );
      }
      switch (functionId) {
        case "voice::settings::get": {
          return Effect.succeed(answers.settings ?? settings);
        }
        case "voice::speak": {
          return Effect.succeed({
            audio_base64: answers.audio ?? wav,
            mime: answers.mime ?? "audio/wav",
          });
        }
        case "voice::transcribe": {
          return Effect.succeed({ text: "schön" });
        }
        default: {
          return Effect.die(new Error("unexpected call"));
        }
      }
    },
  });
  const output = await Effect.runPromise(
    wyoming(bytes).pipe(Effect.provide(worker))
  );
  return { calls, events: output.map(unpack) };
};
const get = { id: "voice::settings::get", input: {} };
const describe = Buffer.from('{"type":"describe","version":"1.11.0"}\n');
const format = { channels: 1, rate: 16_000, width: 2 };
const start = line("audio-start", format);
const chunk = line("audio-chunk", format, 2);
const stop = line("audio-stop", { timestamp: null });
const transcribe = line("transcribe", { language: "de" });
const first = Buffer.from([10, 0]);
const second = Buffer.from([255, 128]);
const say = line("synthesize", { text: "Hallo" });

test("describe exposes only configured languages with a final recognizer or an engine voice", async () => {
  const { calls, events } = await run(describe);
  assert.deepEqual(calls, [get]);
  const artifact = {
    attribution: { name: "iii", url: "https://iii.dev" },
    description: null,
    installed: true,
    name: "voice",
    version: null,
  };
  assert.deepEqual(events, [
    {
      data: {
        asr: [{ ...artifact, models: [{ ...artifact, languages: ["de"] }] }],
        tts: [
          {
            ...artifact,
            supports_synthesize_streaming: false,
            voices: [{ ...artifact, languages: ["de"], name: "de" }],
          },
        ],
      },
      payload: Buffer.alloc(0),
      type: "info",
    },
  ]);
  const empty = await run(describe, {
    settings: { languages: {}, presets: {} },
  });
  assert.deepEqual(empty.events[0]?.data, { asr: [], tts: [] });
});

test("transcribe wraps ordered PCM as one WAV and returns the final UTF-8 transcript", async () => {
  const { calls, events } = await run(
    Buffer.concat([transcribe, start, chunk, first, chunk, second, stop])
  );
  assert.deepEqual(calls, [
    get,
    { id: "voice::transcribe", input: { audio_base64: wav, language: "de" } },
  ]);
  assert.deepEqual(events, [
    { data: { text: "schön" }, payload: Buffer.alloc(0), type: "transcript" },
  ]);
});

test("synthesize reads byte-counted JSON, uses the language preset and returns only PCM", async () => {
  const body = Buffer.from('{"text":"**schön**","voice":{"name":"de"}}');
  const wire = Buffer.concat([
    Buffer.from(`{"type":"synthesize","data_length":${body.length}}\n`),
    body,
  ]);
  const audio = Buffer.alloc(44 + 8194, 11);
  Buffer.from(wav, "base64").copy(audio);
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.writeUInt32LE(44_100, 24);
  audio.writeUInt32LE(88_200, 28);
  audio.writeUInt32LE(audio.length - 44, 40);
  const { calls, events } = await run(wire, {
    audio: audio.toString("base64"),
  });
  assert.deepEqual(calls, [
    get,
    {
      id: "voice::speak",
      input: {
        language: "de",
        preset: "local",
        text: "**schön**",
        text_format: "plain",
      },
    },
  ]);
  assert.deepEqual(
    events.map((e) => e.type),
    ["audio-start", "audio-chunk", "audio-chunk", "audio-stop"]
  );
  for (const frame of events.slice(0, 3)) {
    assert.deepEqual(frame.data, { ...format, rate: 44_100 });
  }
  assert.deepEqual(
    Buffer.concat(events.map((e) => e.payload)),
    audio.subarray(44)
  );
});

test("an omitted voice leaves detection and defaults to the voice worker", async () => {
  const both = {
    ...settings,
    languages: { de: { speak: "local" }, fr: { speak: "local" } },
  };
  const { calls } = await run(say, { settings: both });
  assert.deepEqual(calls, [
    get,
    { id: "voice::speak", input: { text: "Hallo", text_format: "plain" } },
  ]);
  const empty = await run(say, { settings: { languages: {}, presets: {} } });
  assert.deepEqual(empty.calls, [get]);
  assert.equal(empty.events[0]?.type, "error");
});

const frame = (
  type: string,
  data: Schema.JsonObject,
  payload = Buffer.alloc(0)
) => {
  const body = Buffer.from(JSON.stringify(data));
  const header = JSON.stringify({
    type,
    version: "1.11.0",
    data_length: body.length,
    payload_length: payload.length || undefined,
  });
  return Buffer.concat([Buffer.from(`${header}\n`), body, payload]);
};

test("Wyoming 1.11 sends extra JSON after each header and can include empty chunks", async () => {
  const metadata = { ...format, timestamp: null };
  const recording = Buffer.concat([
    frame("transcribe", { language: "de" }),
    frame("audio-start", metadata),
    frame("audio-chunk", metadata, first),
    frame("audio-chunk", metadata),
    frame("audio-chunk", metadata, second),
    frame("audio-stop", { timestamp: null }),
  ]);
  const { calls } = await run(recording);
  assert.deepEqual(calls, [
    get,
    { id: "voice::transcribe", input: { audio_base64: wav, language: "de" } },
  ]);
  const failed = await run(recording, { fail: "voice::transcribe" });
  const missing = await run(describe, { fail: get.id });
  assert.deepEqual(failed.calls, calls);
  assert.deepEqual(missing.calls, [get]);
  assert.deepEqual(failed.events, missing.events);
  assert.deepEqual(failed.events[0]?.data, {
    code: "unavailable",
    text: "Speech unavailable",
  });
});

test("bad framing, ordering, format, limits and unsupported operations reach no worker", async () => {
  await Promise.all(
    [
      Buffer.from('{"type":"describe","data_length":-1}\n'),
      Buffer.from('{"type":"synthesize","data_length":30}\n{}'),
      Buffer.from('{"type":"describe"}'),
      Buffer.from([255, 10]),
      Buffer.alloc(2 * 1024 * 1024 + 1),
      line("describe", { extra: "x".repeat(65_536) }),
      Buffer.from(
        `{"type":"describe","data_length":65537}\n{}${" ".repeat(65_535)}`
      ),
      Buffer.concat([transcribe, start, line("audio-chunk", format), stop]),
      Buffer.concat([
        transcribe,
        start,
        ...Array.from({ length: 4097 }, () => Buffer.concat([chunk, first])),
        stop,
      ]),
      Buffer.concat([describe, say]),
      line("synthesize-start"),
      line("synthesize", { text: "x".repeat(4001) }),
      line("synthesize", { text: "x", voice: { speaker: "a" } }),
      line("synthesize", { text: "x", text_format: "ssml" }),
      Buffer.concat([transcribe, start, stop]),
      Buffer.concat([transcribe, start, chunk, first]),
      Buffer.concat([transcribe, chunk, first, stop]),
      Buffer.concat([transcribe, start, chunk, first, stop, say]),
      Buffer.concat([
        transcribe,
        start,
        line("audio-chunk", format, 1),
        first.subarray(0, 1),
        stop,
      ]),
      Buffer.concat([
        transcribe,
        start,
        line("audio-chunk", { ...format, rate: 8000 }, 2),
        first,
        stop,
      ]),
    ].map(async (bytes) => {
      const { calls, events } = await run(bytes);
      assert.deepEqual(calls, []);
      assert.deepEqual(
        events.map((e) => e.type),
        ["error"]
      );
    })
  );
});

test("unadvertised choices cannot override routing", async () => {
  await Promise.all(
    [
      line("synthesize", { text: "x", voice: { name: "reader" } }),
      line("synthesize", { text: "x", voice: { name: "de", language: "en" } }),
      Buffer.concat([
        line("transcribe", { language: "en" }),
        start,
        chunk,
        first,
        stop,
      ]),
    ].map(async (bytes) => {
      const { calls, events } = await run(bytes);
      assert.deepEqual(calls, [get]);
      assert.equal(events[0]?.type, "error");
    })
  );
});

test("no retry or partial audio on missing settings, speech failure or incompatible output", async () => {
  await Promise.all(
    [
      { fail: get.id },
      { fail: "voice::speak" },
      { mime: "audio/mpeg" },
      { audio: "bad" },
      { audio: wav.slice(0, -4) },
      { audio: Buffer.alloc(46).toString("base64") },
    ].map(async (answers) => {
      const { calls, events } = await run(say, answers);
      assert.deepEqual(
        calls.map((c) => c.id),
        answers.fail === get.id ? [get.id] : [get.id, "voice::speak"]
      );
      assert.deepEqual(events, [
        {
          data: { code: "unavailable", text: "Speech unavailable" },
          payload: Buffer.alloc(0),
          type: "error",
        },
      ]);
    })
  );
});
