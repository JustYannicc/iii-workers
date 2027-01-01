// reader::read with stand-ins for everything outside it: the workers it calls, the media worker
// and the disk. No engine, no network, no container.

import { Effect, Exit, Layer, Schema, Scope } from "effect";
import { createLogger } from "evlog";
import type { WideEvent } from "evlog";
import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import type { TestLayerOptions } from "iii-effect";
import { MediaFailed, transcript } from "media/contracts";
import type { TranscriptDone, Working } from "media/contracts";
import type { TestContext } from "vitest";

import { fetch } from "../src/contracts.ts";
import type { read } from "../src/contracts.ts";
import { fetchLive } from "../src/door.ts";
import { onReadFinishedLive } from "../src/finished.ts";
import { Host, HOST_DEFAULTS } from "../src/host.ts";
import { readLive } from "../src/read.ts";
import type { Kept } from "../src/reading.ts";
import { readingsLive } from "../src/readings.ts";
import { readingSession } from "../src/session.ts";
import { settings } from "../src/settings.ts";
import type { ReaderSettings } from "../src/settings.ts";
import { storeInMemory } from "../src/store.ts";
import { Trouble } from "../src/trouble.ts";
import { dynamicFetch, stealthyFetch } from "../src/upstream-contracts.ts";
import { Upstream, upstreamLive } from "../src/upstream.ts";
import type { Fetched } from "../src/upstream.ts";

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

/** reader::web::fetch as web calls it: any JSON payload, the reader's own answer back. */
const fromWeb = defineFunction({
  description: "reader::web::fetch, called with a payload as web sends it.",
  id: fetch.id,
  input: Schema.Record(Schema.String, Schema.Unknown),
  output: fetch.output,
});

/**
 * A stand-in for the web worker's side of the seam: it hands a payload to the reader, from
 * inside an invocation, so the engine names the caller as it would on a real one.
 */
const asWeb = defineFunction({
  description: "Stand-in for web handing a request to its page reader.",
  id: "test-web::hand-over",
  input: Schema.Record(Schema.String, Schema.Unknown),
  output: fetch.output,
});

/** A page as Chrome has it once its scripts ran, before the browser worker answers with it. */
interface Drawn {
  readonly html: string;
  readonly status: number;
  readonly url: string;
}

/** What the browser worker reads of a fetch that decides which fields it answers with. */
const Asked = Schema.Struct({
  format: Schema.optionalKey(Schema.String),
  include_html: Schema.optionalKey(Schema.Boolean),
  url: Schema.String,
});

const BROWSER_BUDGET = 65_536;
const BROWSER_MARKER =
  "[truncated; narrow with css_selector/selectors or fetch one URL]";

/** A text as the browser worker cuts it to the bytes left: marked, where the marker still fits. */
const cutTo = (text: string, left: number) => {
  const bytes = Buffer.from(text, "utf-8");
  if (bytes.length <= left) {
    return text;
  }
  const marker = left >= BROWSER_MARKER.length ? BROWSER_MARKER : "";
  // Streaming leaves out a character the cut went through.
  const kept = new TextDecoder().decode(
    bytes.subarray(0, left - marker.length),
    { stream: true }
  );
  return `${kept}${marker}`;
};

/**
 * The browser worker's answer in its default safe mode: `content` only when a `format` was asked
 * for, and one budget for both, spent on `content` before `html`.
 */
const browserAnswer = (
  { html: drawn, status, url }: Drawn,
  { format, include_html: includeHtml }: typeof Asked.Type
) => {
  const content =
    format === "markdown" || format === "text"
      ? cutTo(drawn.replaceAll(/<[^>]*>/gu, " "), BROWSER_BUDGET)
      : null;
  const plain = { cookies: {}, encoding: "utf-8", headers: {}, status, url };
  const rendered = content === null ? plain : { ...plain, content, format };
  return includeHtml === true
    ? {
        ...rendered,
        html: cutTo(drawn, BROWSER_BUDGET - Buffer.byteLength(content ?? "")),
      }
    : rendered;
};

const browserFetch = (id: string) =>
  defineFunction({
    description: "Stand-in for a fetch of iii's browser worker.",
    id,
    input: Asked,
    output: Schema.Record(Schema.String, Schema.Unknown),
  });

/** What a test sends as a web::fetch payload: the values web forwards, nulls among them. */
type Sent =
  | string
  | number
  | boolean
  | null
  | readonly string[]
  | Readonly<Record<string, string>>;

export interface World {
  /** What a plain request for an address answers; it may fail or take its time. */
  readonly fetch?: (url: string) => Effect.Effect<Answer, Trouble>;
  /**
   * The page the browser worker draws for an address, in its plain or its stealthy tier; it may
   * fail. Without it, the browser worker is not on the engine.
   */
  readonly render?: (
    url: string,
    stealth: boolean
  ) => Effect.Effect<Drawn, Trouble>;
  /**
   * What media::transcript answers for a link; it may fail or take its time. Without it, the
   * media worker is not on the engine.
   */
  readonly media?: (
    link: string
  ) => Effect.Effect<TranscriptDone | Working, MediaFailed>;
  /** Runs around every call the reader makes, as testLayer's `intercept`. */
  readonly intercept?: TestLayerOptions["intercept"];
  readonly settings?: Partial<ReaderSettings>;
  readonly host?: Partial<Host["Service"]>;
  /** The engine's name for the worker that hands requests to the door; `web` when absent. */
  readonly callerName?: string;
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
    /** How many asks of media::transcript said strict. */
    mediaStrict: 0,
    /** How many asks of media::transcript said fresh. */
    mediaFresh: 0,
    render: 0,
  };
  const kept = world.kept ?? new Map<string, Kept>();
  // Every setting has a default: an empty stored value decodes to all of them.
  const defaults = Schema.decodeUnknownSync(
    Schema.toCodecJson(settings.schema)
  )({});
  const standIns: Omit<Upstream["Service"], "render"> = {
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
  };
  // Pages are asked of the browser by the reader's own code, from the browser worker below.
  const upstream = Layer.effect(
    Upstream,
    Upstream.pipe(Effect.map(({ render }) => ({ ...standIns, render })))
  ).pipe(Layer.provide(upstreamLive));
  const { render: draw } = world;
  const browserTier = (id: string) =>
    draw === undefined
      ? Layer.empty
      : serve(
          implement(browserFetch(id), (asked) => {
            calls.render += 1;
            return draw(asked.url, id === stealthyFetch.id).pipe(
              Effect.orDie,
              Effect.map((drawn) => browserAnswer(drawn, asked))
            );
          })
        );
  // The media worker, served on the test engine as the real one is on a real engine.
  const askMedia = world.media;
  const media =
    askMedia === undefined
      ? Layer.empty
      : serve(
          implement(transcript, (input) => {
            const link = input.link ?? input.file?.key ?? "";
            calls.media.push(link);
            calls.mediaStrict += input.strict === true ? 1 : 0;
            calls.mediaFresh += input.fresh === true ? 1 : 0;
            return askMedia(link);
          })
        );
  const layer = Layer.mergeAll(
    media,
    browserTier(dynamicFetch.id),
    browserTier(stealthyFetch.id),
    // The reader's door, served on the test engine as web reaches it on a real one.
    serve(
      fetchLive,
      onReadFinishedLive,
      implement(asWeb, (payload) => call(fromWeb, payload).pipe(Effect.orDie))
    )
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(readingsLive, storeInMemory(kept), upstream)
    ),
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
        lookUpNames: false,
        ...world.host,
      })
    ),
    Layer.provideMerge(readingSession.layer),
    // A worker without an engine: it keeps the sessions' state and hands over every wide event.
    Layer.provideMerge(
      testLayer({
        // The engine's name for this worker, and so for the caller of what it calls: the door
        // is handed requests by web.
        name: world.callerName ?? "web",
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
  test.onTestFinished(stop);
  const askEffect = (input: typeof read.input.Type) =>
    Effect.result(
      readLive
        .handler(input)
        .pipe(
          Effect.provideService(EvlogLogger, createLogger()),
          Effect.provide(context)
        )
    );
  const ask = async (input: typeof read.input.Type) =>
    await Effect.runPromise(askEffect(input));
  /**
   * What web gets back when it asks the reader: the payload as web sends it, through the engine,
   * so it is decoded, answered, encoded and logged as on a real one.
   */
  const askWeb = async (payload: Readonly<Record<string, Sent>>) =>
    await Effect.runPromise(
      Effect.result(
        call(asWeb, {
          format: "markdown",
          max_bytes: 262_144,
          method: "GET",
          timeout_ms: 300_000,
          ...payload,
        }).pipe(Effect.provide(context))
      )
    );
  /** The door's handler run outside any invocation: a request whose caller the engine names not. */
  const askDoorUnnamed = async (payload: typeof fetch.input.Type) =>
    await Effect.runPromise(
      fetchLive
        .handler(payload)
        .pipe(
          Effect.provideService(EvlogLogger, createLogger()),
          Effect.provide(context)
        )
    );
  return { ask, askDoorUnnamed, askEffect, askWeb, calls, kept, stop };
};
