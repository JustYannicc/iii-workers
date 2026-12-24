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
        title: "Extra time in the browser (seconds)",
        description:
          "How long to wait after a page has loaded in the browser, so that its scripts can finish drawing it.",
      }),
      3
    ),
    browserTimeoutSeconds: withDefault(
      positive.annotate({
        title: "Browser timeout (seconds)",
        description:
          "How long to wait for a page to load in the browser before giving up on the browser.",
      }),
      45
    ),
    fetchTimeoutSeconds: withDefault(
      positive.annotate({
        title: "Site timeout (seconds)",
        description:
          "How long to wait for a site before giving up on a request.",
      }),
      30
    ),
    keepMostMb: withDefault(
      positive.annotate({
        title: "Space for kept text (MiB)",
        description:
          "The largest amount of disk space kept text may use before the oldest is deleted.",
      }),
      1024
    ),
    keepMediaHours: withDefault(
      count.annotate({
        title: "Video and audio text kept for (hours)",
        description:
          "How long the text of a video or audio is kept before it is read again, with 0 keeping none.",
      }),
      8760
    ),
    keepPageHours: withDefault(
      count.annotate({
        title: "Pages and documents kept for (hours)",
        description:
          "How long the text of a page, PDF or other document is kept before it is read again, with 0 keeping none.",
      }),
      24
    ),
    keepPostHours: withDefault(
      count.annotate({
        title: "Posts kept for (hours)",
        description:
          "How long a post on X and its thread are kept before they are read again, with 0 keeping none.",
      }),
      1
    ),
    maxChars: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 2_000_000, minimum: 500 })
      ).annotate({
        title: "Text per answer (characters)",
        description:
          "How much text one answer holds when a call does not say, leaving the rest for the next call.",
      }),
      60_000
    ),
    maxDownloadMb: withDefault(
      positive.annotate({
        title: "Largest page or file (MiB)",
        description:
          "The largest page or file to fetch, with bigger documents refused and longer pages cut off.",
      }),
      40
    ),
    mediaSites: withDefault(
      Schema.Array(Schema.String).annotate({
        title: "More video and audio sites",
        description:
          "More sites whose links are read as video or audio, each by its host name, such as example.com.",
      }),
      []
    ),
    minWords: withDefault(
      count.annotate({
        title: "Shortest page without the browser (words)",
        description:
          "How many words a page must have, or it is also opened in the browser to look for more text.",
      }),
      120
    ),
    stealth: withDefault(
      Schema.Boolean.annotate({
        title: "Hide that the browser is automated",
        description:
          "Try a page once more in a browser that hides that it is automated, when the normal browser is refused or finds too little text.",
      }),
      false
    ),
    useBrowser: withDefault(
      Schema.Boolean.annotate({
        title: "Use the browser",
        description:
          "Open a page in the browser when a plain request is refused or finds too little text.",
      }),
      true
    ),
    retryFailedSeconds: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 60, minimum: 0 })
      ).annotate({
        title: "Wait before retrying a failure (seconds)",
        description:
          "How long a failed read is answered from memory before a call that asks for a fresh read can try the link again.",
      }),
      30
    ),
    waitSeconds: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 3600, minimum: 0 })
      ).annotate({
        title: "Longest wait for a result (seconds)",
        description:
          "How long a call waits for a link to be read before answering that it is still being worked on.",
      }),
      20
    ),
  }),
});

export type ReaderSettings = typeof settings.schema.Type;
/** The service `settings.get` needs: the worker's current settings. */
export type CurrentSettings = Effect.Services<typeof settings.get>;
