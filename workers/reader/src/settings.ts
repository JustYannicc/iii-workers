// What a person can change in iii while the worker runs. The console builds a form from this
// schema; every field has a default and a description. What belongs to the machine the reader
// runs on (its container program, its disk) is not here: see host.ts.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

const positive = Schema.Finite.check(Schema.isGreaterThan(0));
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const settings = defineSettings({
  // Serving waits for the stored settings: a call in the worker's first moments must not run on
  // defaults a person has overridden, such as putting audio into words when that is switched off.
  wait: "10 seconds",
  description:
    "How reader::read reads: how long it waits, how much it returns, when it uses a browser, how video and audio are put into words, and how long a read is kept.",
  schema: Schema.Struct({
    browserSettleSeconds: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 60, minimum: 0 })
      ).annotate({
        description:
          "How long a page gets in the browser after it loaded, for what its scripts fetch and draw.",
      }),
      3
    ),
    browserTimeoutSeconds: withDefault(
      positive.annotate({
        description: "How long a page may take to render in the browser.",
      }),
      45
    ),
    fetchTimeoutSeconds: withDefault(
      positive.annotate({
        description: "How long a site may take to answer a plain request.",
      }),
      30
    ),
    fineModelMinutes: withDefault(
      positive.annotate({
        description:
          "Audio up to this long is put into words by the better, slower speech model; longer audio by the faster one.",
      }),
      30
    ),
    keepMediaHours: withDefault(
      count.annotate({
        description:
          "How long the text of a video or audio is kept. It does not change, so long is fine. 0 keeps nothing.",
      }),
      8760
    ),
    keepPageHours: withDefault(
      count.annotate({
        description:
          "How long the text of a page, PDF or document is kept before it is read again. 0 keeps nothing.",
      }),
      24
    ),
    keepPostHours: withDefault(
      count.annotate({
        description:
          "How long a post and its thread are kept. Threads grow, so short. 0 keeps nothing.",
      }),
      1
    ),
    maxAudioMinutes: withDefault(
      positive.annotate({
        description:
          "The longest video or audio without captions that is put into words. Longer ones fail with too_large.",
      }),
      120
    ),
    maxChars: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 2_000_000, minimum: 500 })
      ).annotate({
        description:
          "Characters of text one answer returns when the caller does not say. The rest follows through next_offset.",
      }),
      60_000
    ),
    maxDownloadMb: withDefault(
      positive.annotate({
        description:
          "The largest page or file fetched, in megabytes. The web worker's own max_response_bytes also applies.",
      }),
      40
    ),
    mediaCpus: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 64, minimum: 1 })).annotate({
        description: "Processor cores one media container may use.",
      }),
      8
    ),
    mediaMemoryGb: withDefault(
      positive.annotate({ description: "Memory one media container may use." }),
      4
    ),
    mediaSites: withDefault(
      Schema.Array(Schema.String).annotate({
        description:
          "More sites whose links are video or audio, by host name, beside the built-in list.",
      }),
      []
    ),
    mediaTimeoutMinutes: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 120, minimum: 1 })
      ).annotate({
        description:
          "The longest one video or audio link may take in all, two hours at most. Its container is removed after this.",
      }),
      25
    ),
    minWords: withDefault(
      count.annotate({
        description:
          "A page with fewer words than this from a plain request is opened in the browser as well.",
      }),
      120
    ),
    stealth: withDefault(
      Schema.Boolean.annotate({
        description:
          "When a site answers the browser with a bot check, try the browser worker's stealthy tier.",
      }),
      false
    ),
    transcribe: withDefault(
      Schema.Boolean.annotate({
        description:
          "Put a video or audio without captions into words with the local speech model.",
      }),
      true
    ),
    useBrowser: withDefault(
      Schema.Boolean.annotate({
        description:
          "Open pages that a plain request cannot read in the browser worker.",
      }),
      true
    ),
    waitSeconds: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 3600, minimum: 0 })
      ).annotate({
        description:
          "How long reader::read waits before answering with status working, when the caller does not say. Keep it under the callers' call timeout (30 seconds by default in iii).",
      }),
      20
    ),
  }),
});

export type ReaderSettings = typeof settings.schema.Type;
/** The service `settings.get` needs: the worker's current settings. */
export type CurrentSettings = Effect.Services<typeof settings.get>;
