// provider::edge::speak: check the request, choose the voice, speak the text in turns, put the
// turns together, and lay Edge's word times onto the input's words. The text itself never goes on
// the wide event; its length does.
import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { assembleMp3, assembleOpus } from "./audio/assemble.ts";
import type { SpeakInput } from "./contracts.ts";
import {
  EdgeUnavailable,
  InvalidSpeech,
  MODEL_ID,
  speak,
} from "./contracts.ts";
import { Edge } from "./edge/client.ts";
import { OUTPUT_FORMATS, rateOf, turnsOf } from "./edge/protocol.ts";
import { settings } from "./settings.ts";
import { chooseVoice, Voices } from "./voices.ts";
import { alignWords } from "./words.ts";

/** Under router::speak's own 120 s, so the caller hears why rather than a bare timeout. */
const BUDGET_SECONDS = 110;
const MIN_SPEED = 0.5;
const MAX_SPEED = 2;

type Container = "mp3" | "opus";

/** What the request asked for and what it gets: Edge has no PCM, so wav and pcm16 get MP3. */
const containerOf = (
  format: string | null | undefined
): Container | undefined => {
  const wanted = (format ?? "mp3").trim().toLowerCase();
  if (wanted === "opus" || wanted === "ogg") {
    return "opus";
  }
  return ["mp3", "", "wav", "pcm16", "pcm"].includes(wanted)
    ? "mp3"
    : undefined;
};

const formatOf = (container: Container, mp3Bitrate: 48 | 96) => {
  if (container === "opus") {
    return OUTPUT_FORMATS.webmOpus;
  }
  return mp3Bitrate === 96 ? OUTPUT_FORMATS.mp3High : OUTPUT_FORMATS.mp3;
};

const check = (input: typeof SpeakInput.Type) => {
  const model = input.model?.trim();
  if (model !== undefined && model !== "" && model !== MODEL_ID) {
    return Effect.fail(
      new InvalidSpeech({ reason: `the model is ${MODEL_ID}, not ${model}` })
    );
  }
  if (input.text.trim() === "") {
    return Effect.fail(new InvalidSpeech({ reason: "the text is empty" }));
  }
  const speed = input.speed ?? 1;
  if (speed < MIN_SPEED || speed > MAX_SPEED) {
    return Effect.fail(
      new InvalidSpeech({
        reason: `speed ${speed} is outside what Edge does, ${MIN_SPEED} to ${MAX_SPEED}`,
      })
    );
  }
  const container = containerOf(input.format);
  if (container === undefined) {
    return Effect.fail(
      new InvalidSpeech({
        reason: `format ${input.format} is not one of mp3, opus, wav, pcm16`,
      })
    );
  }
  return Effect.succeed({ container, speed });
};

export const speakLive = implement(speak, (input) =>
  Effect.gen(function* speakHandler() {
    const log = yield* EvlogLogger;
    log.set({
      speak: {
        format: input.format ?? undefined,
        language: input.language ?? undefined,
        text_length: input.text.length,
        words: input.words ?? false,
      },
    });
    const { container, speed } = yield* check(input);
    const current = yield* settings.get;
    const voices = yield* Voices;
    const edge = yield* Edge;

    // Without the list a named voice still goes; the failure is noted.
    const rows = yield* voices.list(current.voiceListHours).pipe(
      Effect.tapError((failed) =>
        Effect.sync(() => {
          log.set({ speak: { voice_list: failed._tag } });
        })
      ),
      Effect.option
    );
    const choice = yield* chooseVoice(
      input.voice ?? undefined,
      input.language ?? undefined,
      Option.getOrUndefined(rows),
      current
    );
    log.set({
      speak: { container, voice: choice.voice, voice_from: choice.from },
    });

    const turns = turnsOf(input.text);
    if (turns.length === 0) {
      return yield* new InvalidSpeech({
        reason:
          "the text has nothing to say once control characters are taken out",
      });
    }
    const format = formatOf(container, current.mp3Bitrate);
    // One turn after another: each is its own connection, and their order is the audio's.
    const counted = { connections: 0 };
    const spoken = yield* Effect.all(
      turns.map((turn) =>
        edge.turn(turn, {
          attempts: current.attempts,
          counted,
          format,
          rate: rateOf(speed),
          silence: current.silenceSeconds,
          voice: choice.voice,
        })
      )
    ).pipe(
      // Said whether the turns answered or not: the count matters most when they did not.
      Effect.ensuring(
        Effect.sync(() => {
          log.set({
            speak: { connections: counted.connections, turns: turns.length },
          });
        })
      )
    );

    const assembled = yield* Effect.try({
      catch: (failure) =>
        new EdgeUnavailable({
          reason: `it sent audio that could not be read (${failure instanceof Error ? failure.message : "unknown"})`,
        }),
      try: () =>
        (container === "opus" ? assembleOpus : assembleMp3)(
          spoken.map((one) => one.audio)
        ),
    });
    const words =
      input.words === true
        ? alignWords(
            input.text,
            spoken.flatMap((one, index) =>
              one.boundaries.map((boundary) => ({
                end: boundary.end + (assembled.starts[index] ?? 0),
                start: boundary.start + (assembled.starts[index] ?? 0),
                text: boundary.text,
              }))
            )
          )
        : undefined;
    log.set({
      speak: {
        bytes: assembled.audio.length,
        duration_secs: assembled.durationSecs,
        mime: assembled.mime,
      },
    });
    const answer = {
      audio_base64: Buffer.from(assembled.audio).toString("base64"),
      characters_billed: 0,
      duration_secs: assembled.durationSecs,
      mime: assembled.mime,
      model: MODEL_ID,
      voice: choice.voice,
    };
    if (words === undefined) {
      return answer;
    }
    log.set({ speak: { word_count: words.length } });
    return { ...answer, words };
  }).pipe(
    // The voice list, every turn and its retries, all within one bound.
    Effect.timeoutOrElse({
      duration: `${BUDGET_SECONDS} seconds`,
      orElse: () =>
        Effect.fail(
          new EdgeUnavailable({
            reason: `it took longer than ${BUDGET_SECONDS} s`,
          })
        ),
    })
  )
);
