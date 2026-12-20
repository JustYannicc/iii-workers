// Against Microsoft's real service, so it needs the network and is off unless asked for:
// PROVIDER_EDGE_LIVE=1 pnpm test
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { speak, voices } from "../src/contracts.ts";
import { edgeLayer } from "../src/edge/client.ts";
import { microsoft } from "../src/edge/endpoint.ts";
import { voicesLive } from "../src/list-voices.ts";
import { settings } from "../src/settings.ts";
import { speakLive } from "../src/speak.ts";
import { voicesLayer } from "../src/voices.ts";

const live = process.env.PROVIDER_EDGE_LIVE !== "1";

const worker = serve(speakLive, voicesLive).pipe(
  Layer.provide(
    voicesLayer.pipe(
      Layer.provideMerge(edgeLayer),
      Layer.provide(microsoft),
      Layer.provide(FetchHttpClient.layer)
    )
  ),
  Layer.provide(
    settings.of({
      attempts: 3,
      fallbackVoice: "en-US-EmmaMultilingualNeural",
      languageVoices: {},
      mp3Bitrate: 48,
      silenceSeconds: 20,
      voiceListHours: 24,
    })
  ),
  Layer.provideMerge(testLayer({ name: "provider-edge" }))
);

test.skipIf(live)(
  "Edge lists its voices and speaks MP3 and Ogg/Opus with word times",
  async () => {
    const listed = await Effect.runPromise(
      call(voices, { language: "en-US" }).pipe(Effect.provide(worker))
    );
    assert.ok(listed.voices.some((voice) => voice.id === "en-US-AndrewNeural"));
    const formats = ["mp3", "opus"];
    const answers = await Promise.all(
      formats.map(
        async (format) =>
          await Effect.runPromise(
            call(speak, {
              format,
              text: "Hello there, world.",
              voice: "en-US-AndrewNeural",
              words: true,
            }).pipe(Effect.provide(worker))
          )
      )
    );
    for (const [index, answer] of answers.entries()) {
      const format = formats[index];
      assert.ok(
        answer.duration_secs > 0.5 && answer.duration_secs < 5,
        `${format}: ${answer.duration_secs}`
      );
      assert.deepEqual(
        answer.words?.map((word) => word.text),
        ["Hello", "there,", "world."]
      );
      assert.ok((answer.words?.at(-1)?.end ?? 0) <= answer.duration_secs);
    }
  }
);
