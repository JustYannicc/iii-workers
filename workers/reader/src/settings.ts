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
  // defaults a person has overridden, such as a page that may not open in the browser.
  wait: "10 seconds",
  description:
    "How reader::read reads: how long it waits, how much it returns, when it uses a browser, which sites are video and audio, and how long a read is kept. How video and audio are fetched and put into words is the media worker's.",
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
    keepMostMb: withDefault(
      positive.annotate({
        description:
          "The most the kept reads may take on disk, in MB. Past it, the oldest go first.",
      }),
      1024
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
    mediaSites: withDefault(
      Schema.Array(Schema.String).annotate({
        description:
          "More sites whose links are video or audio, by host name, beside the built-in list.",
      }),
      []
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
    useBrowser: withDefault(
      Schema.Boolean.annotate({
        description:
          "Open pages that a plain request cannot read in the browser worker.",
      }),
      true
    ),
    retryFailedSeconds: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 60, minimum: 0 })
      ).annotate({
        description:
          "How long a failed read of a link is answered as it is, even to a caller that asks for a fresh one: fresh tries a failure again only once it is this old. At most 60, the least time a failure is remembered.",
      }),
      30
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
