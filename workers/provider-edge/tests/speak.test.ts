import assert from "node:assert/strict";

import { Effect, Layer, Option, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import type { WideEvent } from "evlog";
import { call, eventText, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  EdgeRefused,
  EdgeUnavailable,
  InvalidSpeech,
  NoAudio,
  speak,
  UnknownVoice,
  voices,
} from "../src/contracts.ts";
import { edgeLayer } from "../src/edge/client.ts";
import { secMsGec } from "../src/edge/token.ts";
import { voicesLive } from "../src/list-voices.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import { speakLive } from "../src/speak.ts";
import { voicesLayer } from "../src/voices.ts";
import { fakeEdge, SKEW_SECONDS, SPOKEN, WORD_SECONDS } from "./fake-edge.ts";
import type { Behaviour, FakeEdge } from "./fake-edge.ts";

const SETTINGS: Settings = {
  attempts: 3,
  fallbackVoice: "en-US-EmmaMultilingualNeural",
  languageVoices: {},
  mp3Bitrate: 48,
  silenceSeconds: 5,
  voiceListHours: 24,
};

// Serve speak and voices against the stand-in, call them as the router would, and keep what the
// stand-in saw and the wide events.
const run = async <A, E>(
  use: (fake: FakeEdge) => Effect.Effect<A, E, IIIWorker>,
  options: {
    readonly next?: Behaviour[];
    readonly settings?: Partial<Settings>;
  } = {}
) => {
  const events: WideEvent[] = [];
  const program = Effect.scoped(
    Effect.gen(function* withFake() {
      const fake = yield* fakeEdge;
      fake.next.push(...(options.next ?? []));
      const worker = serve(speakLive, voicesLive).pipe(
        Layer.provide(
          voicesLayer.pipe(
            Layer.provideMerge(edgeLayer),
            Layer.provide(fake.layer),
            Layer.provide(FetchHttpClient.layer)
          )
        ),
        Layer.provide(settings.of({ ...SETTINGS, ...options.settings })),
        Layer.provideMerge(
          testLayer({
            name: "provider-edge",
            onEvent: (event) => {
              events.push(event);
            },
          })
        )
      );
      const result = yield* Effect.result(
        use(fake).pipe(Effect.provide(worker))
      );
      return { fake, result };
    })
  );
  const { fake, result } = await Effect.runPromise(program);
  return { events, fake, result };
};

/** The counts the `speak` block of a wide event carries. */
const decodeSpeak = Schema.decodeUnknownOption(
  Schema.Struct({
    connections: Schema.optionalKey(Schema.Finite),
    text_length: Schema.optionalKey(Schema.Finite),
  })
);
const speakField = (
  event: WideEvent | undefined,
  name: "connections" | "text_length"
): number | undefined =>
  Option.getOrUndefined(decodeSpeak(event?.speak))?.[name];

const SENTENCE = "Hello there, world. It's — fine";

test("speaks MP3 in the named voice, with its exact duration and one timing per word", async () => {
  const { fake, result } = await run(() =>
    call(speak, { text: SENTENCE, voice: "en-US-AndrewNeural", words: true })
  );
  assert.ok(result._tag === "Success");
  const answer = result.success;
  assert.equal(answer.mime, "audio/mpeg");
  assert.equal(answer.voice, "en-US-AndrewNeural");
  assert.equal(answer.model, "edge");
  assert.equal(answer.characters_billed, 0);
  // Six words spoken by the stand-in, 3.1 s, in whole 24 ms frames: 130 frames.
  assert.equal(answer.duration_secs, 130 * 0.024);
  assert.equal(Buffer.from(answer.audio_base64, "base64").length, 130 * 144);
  assert.deepEqual(
    answer.words?.map((word) => word.text),
    ["Hello", "there,", "world.", "It's", "—", "fine"]
  );
  assert.equal(answer.words?.[0]?.start, 0.1);
  // The stand-in times "—" too, since it times every word it is sent.
  assert.equal(answer.words?.[5]?.start, 0.1 + 5 * WORD_SECONDS);
  const [config, ssml] = fake.seen[0]?.frames ?? [];
  assert.ok(config?.includes("audio-24khz-48kbitrate-mono-mp3") === true);
  assert.ok(
    ssml?.includes(
      "Microsoft Server Speech Text to Speech Voice (en-US, AndrewNeural)"
    ) === true
  );
  assert.ok(ssml?.includes("It&apos;s"));
  assert.match(
    fake.seen[0]?.url ?? "",
    /Sec-MS-GEC=[0-9A-F]{16}-[0-9A-F]{64}&Sec-MS-GEC-Version=2-/u
  );
});

test("speaks Ogg/Opus remuxed from Edge's WebM, its duration the samples less the pre-skip", async () => {
  const { fake, result } = await run(() =>
    call(speak, {
      format: "opus",
      text: "one two",
      voice: "en-US-AndrewNeural",
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.mime, "audio/ogg; codecs=opus");
  const audio = Buffer.from(result.success.audio_base64, "base64");
  assert.equal(audio.subarray(0, 4).toString("latin1"), "OggS");
  assert.ok(audio.includes(Buffer.from("OpusHead")));
  // 1.1 s in 20 ms packets is 55 packets of 960 samples, less 312 of pre-skip.
  assert.equal(result.success.duration_secs, (55 * 960 - 312) / 48_000);
  assert.equal(result.success.words, undefined);
  assert.ok(
    fake.seen[0]?.frames[0]?.includes("webm-24khz-16bit-mono-opus") === true
  );
});

test("takes what the router sends for what its caller left out (nulls), and wav as MP3", async () => {
  const { result } = await run(() =>
    call(speak, {
      format: "wav",
      language: null,
      model: null,
      speed: null,
      text: "hi",
      voice: null,
      words: null,
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.mime, "audio/mpeg");
  assert.equal(result.success.voice, "en-US-EmmaMultilingualNeural");
});

test("picks the language's home voice from Edge's list, or the one the settings name", async () => {
  const listed = await run(() =>
    call(speak, { language: "de", text: "hallo" })
  );
  assert.ok(listed.result._tag === "Success");
  assert.equal(listed.result.success.voice, "de-DE-TanjaNeural");
  const chosen = await run(
    () => call(speak, { language: "de-AT", text: "servus" }),
    {
      settings: { languageVoices: { de: "de-AT-IngridNeural" } },
    }
  );
  assert.ok(chosen.result._tag === "Success");
  assert.equal(chosen.result.success.voice, "de-AT-IngridNeural");
});

test("refuses a voice Edge does not list, since Edge would answer in another voice", async () => {
  const { fake, result } = await run(() =>
    call(speak, { text: "hallo", voice: "de-DE-KatjaNeural" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnknownVoice
  );
  assert.equal(result.failure.voice, "de-DE-KatjaNeural");
  assert.equal(fake.seen.length, 0);
});

test("refuses empty text, a speed Edge does not do, an unknown format and another model", async () => {
  const inputs = [
    { text: "  " },
    { speed: 2.5, text: "hi" },
    { format: "flac", text: "hi" },
    { model: "eleven_v3", text: "hi" },
  ];
  const answers = await Promise.all(
    inputs.map(async (input) => await run(() => call(speak, input)))
  );
  for (const [index, { result }] of answers.entries()) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof InvalidSpeech,
      JSON.stringify(inputs[index])
    );
  }
});

test("sends speed as SSML rate", async () => {
  const { fake, result } = await run(() =>
    call(speak, { speed: 0.75, text: "slow" })
  );
  assert.ok(result._tag === "Success");
  assert.ok(fake.seen[0]?.frames[1]?.includes("rate='-25%'") === true);
});

test("tries again when Edge drops the connection or goes quiet, then answers", async () => {
  const { events, fake, result } = await run(
    () => call(speak, { text: "again" }),
    {
      next: ["drop", "quiet"],
      // The schema's floor is 5 s; a second is enough for a stand-in on loopback.
      settings: { silenceSeconds: 1 },
    }
  );
  assert.ok(result._tag === "Success");
  assert.equal(fake.seen.length, 3);
  assert.equal(speakField(events.at(-1), "connections"), 3);
});

test("stops after the attempts the settings allow, saying what Edge did", async () => {
  const { fake, result } = await run(() => call(speak, { text: "again" }), {
    next: ["drop", "drop"],
    settings: { attempts: 2 },
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof EdgeUnavailable
  );
  assert.match(
    result.failure.reason,
    /closed the connection \(1007\) before any audio/u
  );
  assert.equal(fake.seen.length, 2);
});

test("a refused token is signed again from Edge's Date once, even when the clocks agree", async () => {
  const { fake, result } = await run(() => call(speak, { text: "again" }), {
    next: ["refuse"],
    settings: { attempts: 1 },
  });
  assert.ok(result._tag === "Success");
  assert.equal(fake.seen.length, 2);
});

test("a token refused twice is EdgeRefused, said plainly, and not tried a third time", async () => {
  const { fake, result } = await run(() => call(speak, { text: "no" }), {
    next: ["refuse", "refuse"],
  });
  assert.ok(result._tag === "Failure" && result.failure instanceof EdgeRefused);
  assert.equal(
    result.failure.message,
    "Edge refused the connection: token rejected, even with the clock corrected (HTTP 403)"
  );
  assert.equal(result.failure.status, 403);
  assert.equal(fake.seen.length, 2);
});

test("a turn that ends without audio is NoAudio, not tried again", async () => {
  const { fake, result } = await run(() => call(speak, { text: "mute" }), {
    next: ["mute"],
  });
  assert.ok(result._tag === "Failure" && result.failure instanceof NoAudio);
  assert.equal(fake.seen.length, 1);
});

// Each turn's audio is whole 24 ms frames covering 0.1 s plus half a second a word.
const seconds = (count: number) =>
  Math.ceil((0.1 + count * WORD_SECONDS) / 0.024) * 0.024;

const close = (actual: number | undefined, expected: number) => {
  assert.ok(
    actual !== undefined && Math.abs(actual - expected) < 0.001,
    `${actual} is not ${expected}`
  );
};

test("text longer than one turn is spoken in turns, word times moved by the audio before them", async () => {
  // 900 words of five bytes: two turns of at most 4096 bytes.
  const text = Array.from(
    { length: 900 },
    (_, index) => `w${String(index).padStart(3, "0")}`
  ).join(" ");
  const { fake, result } = await run(() => call(speak, { text, words: true }));
  assert.ok(result._tag === "Success");
  assert.equal(fake.seen.length, 2);
  const words = result.success.words ?? [];
  assert.equal(words.length, 900);
  const turnWords = fake.seen.map(
    (seen) =>
      SPOKEN.exec(seen.frames[1] ?? "")?.groups?.text?.split(" ").length ?? 0
  );
  const [first = 0, second = 0] = turnWords;
  assert.equal(first + second, 900);
  close(words[first]?.start, seconds(first) + 0.1);
  close(
    words.at(-1)?.end,
    seconds(first) + 0.1 + (second - 1) * WORD_SECONDS + 0.4
  );
  close(result.success.duration_secs, seconds(first) + seconds(second));
});

test("the wide event carries the text's length and never the text", async () => {
  const { events } = await run(() =>
    call(speak, { text: "a secret sentence", words: true })
  );
  const text = eventText(events);
  assert.equal(text.includes("secret"), false);
  assert.equal(speakField(events.at(-1), "text_length"), 17);
});

test("lists Edge's voices as the router's rows, narrowed to a language", async () => {
  const { result } = await run(() => call(voices, { language: "en" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.voices[0], {
    description: "English (United States): warm, confident",
    gender: "male",
    id: "en-US-AndrewNeural",
    languages: ["en-US"],
    name: "Andrew",
  });
  assert.equal(result.success.voices.length, 2);
  assert.equal(result.success.voices[1]?.name, "Emma Multilingual");
});

const TOKEN = /Sec-MS-GEC=(?<token>[0-9A-F-]+)&/u;

const tokenOf = (url: string | undefined) =>
  TOKEN.exec(url ?? "")?.groups?.token;

test("a token refused with Edge's clock an hour ahead is signed again from that clock, beyond the attempts", async () => {
  const { events, fake, result } = await run(
    () => call(speak, { text: "again" }),
    { next: ["skewed"], settings: { attempts: 1 } }
  );
  assert.ok(result._tag === "Success");
  assert.equal(fake.seen.length, 2);
  assert.equal(speakField(events.at(-1), "connections"), 2);
  const corrected = tokenOf(fake.seen[1]?.url);
  assert.notEqual(corrected, tokenOf(fake.seen[0]?.url));
  // Cut from the hour-ahead clock: the five-minute window of now plus the skew, or the one
  // before it when the test crosses a window's edge.
  const ahead = Date.now() / 1000 + SKEW_SECONDS;
  assert.ok([secMsGec(ahead), secMsGec(ahead - 300)].includes(corrected ?? ""));
});

test("a token refused again after the clock is corrected is EdgeRefused, saying so", async () => {
  const { fake, result } = await run(() => call(speak, { text: "no" }), {
    next: ["skewed", "skewed"],
  });
  assert.ok(result._tag === "Failure" && result.failure instanceof EdgeRefused);
  assert.equal(
    result.failure.reason,
    "token rejected, even with the clock corrected (HTTP 403)"
  );
  assert.equal(fake.seen.length, 2);
});

test("a voice list Edge cannot give is tried once more, then remembered as failed for a while", async () => {
  const { fake, result } = await run(
    (stand) =>
      Effect.gen(function* twice() {
        stand.listAnswers.push(503, 503);
        const first = yield* Effect.result(call(voices, {}));
        const second = yield* Effect.result(call(voices, {}));
        return [first, second];
      }),
    {}
  );
  assert.ok(result._tag === "Success");
  for (const answer of result.success) {
    assert.ok(
      answer._tag === "Failure" && answer.failure instanceof EdgeRefused
    );
  }
  assert.equal(fake.listRequests(), 2);
});

test("without Edge's list, a named voice is checked by its form before it reaches the SSML", async () => {
  const { fake, result } = await run((stand) =>
    Effect.gen(function* withoutList() {
      stand.listAnswers.push(503, 503);
      const odd = yield* Effect.result(
        call(speak, { text: "hi", voice: "x'y" })
      );
      const fine = yield* call(speak, {
        text: "hi",
        voice: "en-GB-SoniaNeural",
      });
      return { fine, odd };
    })
  );
  assert.ok(result._tag === "Success");
  const { fine, odd } = result.success;
  assert.ok(odd._tag === "Failure" && odd.failure instanceof UnknownVoice);
  assert.equal(fine.voice, "en-GB-SoniaNeural");
  assert.equal(fake.seen.length, 1);
});

test("a refused token whose answer has no Date is EdgeRefused at once: there is no clock to correct", async () => {
  const { fake, result } = await run(() => call(speak, { text: "no" }), {
    next: ["undated"],
  });
  assert.ok(result._tag === "Failure" && result.failure instanceof EdgeRefused);
  assert.equal(result.failure.reason, "token rejected (HTTP 403)");
  assert.equal(fake.seen.length, 1);
});

test("a locale written with an underscore matches like one with a dash", async () => {
  const { result } = await run(() =>
    Effect.gen(function* underscore() {
      const spoken = yield* call(speak, { language: "de_DE", text: "hallo" });
      const listed = yield* call(voices, { language: "de_DE" });
      return { listed, spoken };
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.spoken.voice, "de-DE-TanjaNeural");
  assert.deepEqual(
    result.success.listed.voices.map(({ id }) => id),
    ["de-DE-TanjaNeural"]
  );
});

test("a speak that fails still says how many connections it made", async () => {
  const { events, result } = await run(() => call(speak, { text: "no" }), {
    next: ["drop", "drop"],
    settings: { attempts: 2 },
  });
  assert.ok(result._tag === "Failure");
  assert.equal(speakField(events.at(-1), "connections"), 2);
});
