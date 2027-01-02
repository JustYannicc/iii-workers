// provider::sherpa::transcribe_live, behind router::transcribe_live: two iii streams, the sound to
// read and the text so far to write, around growing.ts.
import { Duration, Effect, Queue, Ref, Schema, Stream } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { withCodes } from "./codes.ts";
import { follow, SherpaFailed } from "./contracts.ts";
import { Engine } from "./engine.ts";
import { growing, Reading } from "./growing.ts";
import { listener, withTerms } from "./listening.ts";
import { settings } from "./settings.ts";

/** The router gives up on a call after 30 minutes; before that, the caller hears why it ended. */
const LONGEST = Duration.minutes(29);
/** What router::transcribe_live means when it names no rate. */
const USUAL_RATE = 16_000;
const RATES = { highest: 48_000, lowest: 8000 };

type Partials = (typeof follow.input.Type)["partials"];

/**
 * Writes the text so far on a fiber of its own: a reader that is slow or gone never holds the
 * sound back, and a slow one gets the latest text.
 */
const telling = (partials: Partials) =>
  Effect.gen(function* tellPartials() {
    const news = yield* Queue.sliding<string>(1);
    yield* Queue.take(news).pipe(
      Effect.flatMap((text) =>
        Effect.tryPromise(async () => {
          await partials.send({ text });
        })
      ),
      Effect.forever,
      // Nobody reads any more: the answer still goes to the caller.
      Effect.ignore,
      Effect.forkScoped
    );
    return (text: string) => Queue.offer(news, text);
  });

/** What was settled before a failure: its text goes last to `partials`, its end into the message. */
interface Settled {
  readonly text: string;
  readonly until: number;
}

/** After the fiber that tells has ended, so nothing older comes behind it. */
const tellSettled = (partials: Partials, { text }: Settled) =>
  Effect.tryPromise(async () => {
    await partials.send({ text });
  }).pipe(Effect.timeout("1 second"), Effect.ignore);

/** Whoever reads the text so far gets its end, also when the call is refused. */
const closing = (partials: Partials) =>
  Effect.tryPromise(async () => {
    await partials.close();
  }).pipe(Effect.timeout("1 second"), Effect.ignore);

const followed = (
  input: typeof follow.input.Type,
  settled: Ref.Ref<Settled | undefined>
) =>
  Effect.gen(function* followSpeech() {
    const log = yield* EvlogLogger;
    const installed = yield* listener(input.model);
    const model = installed.entry.id;
    const rate = input.sample_rate ?? USUAL_RATE;
    log.set({ sherpa: { model, sample_rate: rate } });
    // Checked here and not by the contract: a call its contract refuses never closes `partials`.
    if (rate < RATES.lowest || rate > RATES.highest) {
      return yield* new SherpaFailed({
        message: `sample_rate is ${RATES.lowest} to ${RATES.highest}`,
        model,
        reason: "invalid_audio",
      });
    }
    const { liveSeconds, threads } = yield* settings.get;
    const engine = yield* Engine;
    const sound = Stream.fromAsyncIterable(
      input.audio,
      () =>
        new SherpaFailed({
          message: "The sound was given up before it ended",
          model,
          reason: "audio_stopped",
        })
    );
    const heard = yield* growing(sound, {
      rate,
      read: (pcm) =>
        engine
          .run(
            "follow",
            withTerms(
              {
                files: installed.layoutFor().files,
                key: `${model}|${threads}`,
                pcm16: pcm.toString("base64"),
                rate,
                threads,
              },
              input.terms
            ),
            model
          )
          .pipe(
            Effect.flatMap((answer) =>
              Schema.decodeUnknownEffect(Reading)(answer).pipe(
                Effect.mapError(
                  () =>
                    new SherpaFailed({
                      message: "sherpa-onnx answered without a transcript",
                      model,
                      reason: "transcription_failed",
                    })
                )
              )
            )
          ),
      seconds: liveSeconds,
      settle: (text, until) => Ref.set(settled, { text, until }),
      tell: yield* telling(input.partials),
    });
    log.set({
      sherpa: {
        characters: heard.text.length,
        duration_secs: heard.seconds,
        readings: heard.readings,
        transcription_ms: heard.transcriptionMs,
      },
    });
    return { duration_secs: heard.seconds, model, text: heard.text };
  }).pipe(Effect.scoped);

/** The handler, for speech of up to `longest`. */
export const followFor = (longest: Duration.Duration) =>
  implement(follow, (input) =>
    Effect.gen(function* followHandler() {
      const settled = yield* Ref.make<Settled | undefined>(undefined);
      return yield* followed(input, settled).pipe(
        Effect.timeoutOrElse({
          duration: longest,
          orElse: () =>
            Effect.fail(
              new SherpaFailed({
                message: `The sound went on for more than ${Duration.format(longest)}`,
                model: input.model ?? null,
                reason: "transcription_failed",
              })
            ),
        }),
        Effect.catchTag("SherpaFailed", (failure) =>
          Effect.gen(function* sayWhatIsSettled() {
            const before = yield* Ref.get(settled);
            if (before === undefined) {
              return yield* failure;
            }
            yield* tellSettled(input.partials, before);
            return yield* new SherpaFailed({
              message: `${failure.message}; the last partial is the text of the first ${before.until.toFixed(1)} seconds`,
              model: failure.model,
              reason: failure.reason,
            });
          })
        )
      );
    }).pipe(withCodes, Effect.ensuring(closing(input.partials)))
  );

export const followLive = followFor(LONGEST);
