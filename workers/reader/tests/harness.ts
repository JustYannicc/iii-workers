// reader::read with stand-ins for everything outside it: the workers it calls, the media worker
// and the disk. No engine, no network, no container.
import type { TestContext } from "node:test";

import { Effect, Exit, Layer, Schema, Scope } from "effect";
import { createLogger } from "evlog";
import type { WideEvent } from "evlog";
import { EvlogLogger, implement, serve, testLayer } from "iii-effect";
import type { CallFailed } from "iii-effect";
import { MediaFailed, transcript } from "signalbox-media/contracts";
import type { TranscriptDone, Working } from "signalbox-media/contracts";

import type { read } from "../src/contracts.ts";
import { Host, HOST_DEFAULTS } from "../src/host.ts";
import { readLive } from "../src/read.ts";
import type { Kept } from "../src/reading.ts";
import { readingsLive } from "../src/readings.ts";
import { readingSession } from "../src/session.ts";
import { settings } from "../src/settings.ts";
import type { ReaderSettings } from "../src/settings.ts";
import { storeInMemory } from "../src/store.ts";
import { Trouble } from "../src/trouble.ts";
import { Upstream } from "../src/upstream.ts";
import type { Fetched, Rendered } from "../src/upstream.ts";

export const html = (body: string, head = "", title = "A page") =>
  `<!doctype html><html lang="en"><head><title>${title}</title>${head}</head><body><article><h1>${title}</h1>${body}</article></body></html>`;

/** Enough words to count as an article under the default settings. */
export const prose = (words: number) =>
  `<p>${Array.from({ length: words }, (_, at) => `word${at}`).join(" ")}.</p>`;

/** What one request answers; `url` is filled in by the stand-in with the address asked. */
export type Answer = Partial<Fetched> & { readonly body?: string };

export const page = (body: string, overrides: Answer = {}): Answer => ({
  body,
  contentType: "text/html; charset=utf-8",
  status: 200,
  ...overrides,
});

export const redirect = (location: string): Answer => ({
  location,
  status: 302,
});

/** What media::transcript answers when its job is done; tests spread over it. */
export const transcribed = (
  overrides: Partial<TranscriptDone> = {}
): TranscriptDone => ({
  cached: false,
  details: {
    author: "jawed",
    captions: { automatic: [], written: ["en"] },
    description: null,
    duration_seconds: 19,
    kind: "video",
    language: "en",
    live: "no",
    published: "2005-04-24",
    site: "YouTube",
    thumbnail: null,
    title: "Me at the zoo",
    url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
  },
  id: "media-job",
  language: "en",
  model: null,
  notes: ["The transcript is the captions written for it (en)."],
  segments: [{ end: 5, start: 1, text: "here we are" }],
  source: "captions",
  status: "done",
  steps: [{ ms: 1, note: "Me at the zoo", ok: true, step: "yt-dlp details" }],
  track: { code: "en", origin: "written" },
  warnings: [],
  ...overrides,
});

/** A failure of media::transcript. */
export const mediaFailed = (
  reason: MediaFailed["reason"],
  message: string
): MediaFailed => new MediaFailed({ message, reason, steps: [], subject: "" });

export interface World {
  /** What a plain request for an address answers; it may fail or take its time. */
  readonly fetch?: (url: string) => Effect.Effect<Answer, Trouble>;
  readonly render?: (url: string) => Effect.Effect<Rendered, Trouble>;
  /**
   * What media::transcript answers for a link; it may fail or take its time. Without it, the
   * media worker is not on the engine.
   */
  readonly media?: (
    link: string
  ) => Effect.Effect<TranscriptDone | Working, MediaFailed>;
  /** Runs around every call the reader makes, as testLayer's `intercept`. */
  readonly intercept?: (
    call: { readonly functionId: string; readonly payload: unknown },
    proceed: Effect.Effect<unknown, CallFailed>
  ) => Effect.Effect<unknown, CallFailed>;
  readonly settings?: Partial<ReaderSettings>;
  readonly host?: Partial<Host["Service"]>;
  /** Kept reads shared with another world, as a disk outlives a restart. */
  readonly kept?: Map<string, Kept>;
}

const missing = (what: string) =>
  Effect.fail(
    new Trouble({ message: `no ${what} in this test`, reason: "failed" })
  );

/** A world to read in. `calls` records what reached each stand-in. */
export const makeWorld = async (test: TestContext, world: World = {}) => {
  const calls = {
    events: [] as WideEvent[],
    fetched: [] as string[],
    media: [] as string[],
    /** How many asks of media::transcript said fresh. */
    mediaFresh: 0,
    render: 0,
  };
  const kept = world.kept ?? new Map<string, Kept>();
  // Every setting has a default: an empty stored value decodes to all of them.
  const defaults = Schema.decodeUnknownSync(
    Schema.toCodecJson(settings.schema)
  )({});
  const upstream = Layer.succeed(Upstream, {
    document: () =>
      Effect.succeed({
        pages: null,
        pagesWithoutText: [],
        text: "# A document\n\nIts text.",
      }),
    fetch: ({ url }) => {
      calls.fetched.push(url);
      return (world.fetch?.(url) ?? missing("fetch")).pipe(
        Effect.map(({ body, ...answer }): Fetched => ({
          bytes: Buffer.from(body ?? "", "utf-8"),
          contentType: "",
          location: null,
          status: 200,
          truncated: false,
          url,
          ...answer,
        }))
      );
    },
    pdf: () =>
      Effect.succeed({
        pages: 2,
        pagesWithoutText: [],
        text: "# A paper\n\nIts text.",
      }),
    render: ({ url }) => {
      calls.render += 1;
      return world.render?.(url) ?? missing("browser");
    },
  });
  // The media worker, served on the test engine as the real one is on a real engine.
  const askMedia = world.media;
  const media =
    askMedia === undefined
      ? Layer.empty
      : serve(
          implement(transcript, (input) => {
            const link = "link" in input ? input.link : input.file.key;
            calls.media.push(link);
            calls.mediaFresh += input.fresh === true ? 1 : 0;
            return askMedia(link);
          })
        );
  const layer = Layer.mergeAll(
    readingsLive,
    storeInMemory(kept),
    upstream,
    media
  ).pipe(
    Layer.provideMerge(
      settings.of({
        ...defaults,
        // A call waits for its read far longer than any read against stand-ins takes: a slow
        // machine still gets the text, not `working`. Tests about waiting say their own.
        waitSeconds: 300,
        ...world.settings,
      })
    ),
    Layer.provideMerge(
      // Names are not looked up in tests, unless a test is about just that.
      Layer.succeed(Host, {
        ...HOST_DEFAULTS,
        allowPrivateAddresses: true,
        ...world.host,
      })
    ),
    Layer.provideMerge(readingSession.layer),
    // A worker without an engine: it keeps the sessions' state and hands over every wide event.
    Layer.provideMerge(
      testLayer({
        ...(world.intercept === undefined
          ? {}
          : { intercept: world.intercept }),
        onEvent: (event) => {
          calls.events.push(event);
        },
      })
    )
  );
  // One scope for the whole test, as the worker has one for its whole life. Closing it ends
  // the reads still under way, so a failed test does not keep the process.
  const scope = Scope.makeUnsafe();
  const context = await Effect.runPromise(Layer.buildWithScope(layer, scope));
  // Stopping twice is harmless: a closed scope stays closed.
  const stop = async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  };
  test.after(stop);
  const ask = async (input: typeof read.input.Type) =>
    await Effect.runPromise(
      Effect.result(
        readLive
          .handler(input)
          .pipe(
            Effect.provideService(EvlogLogger, createLogger()),
            Effect.provide(context)
          )
      )
    );
  return { ask, calls, kept, stop };
};
