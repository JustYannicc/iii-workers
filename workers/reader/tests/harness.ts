// reader::read with stand-ins for everything outside it: the workers it calls, the media tools
// and the disk. No engine, no network, no container.
import type { TestContext } from "node:test";

import { Effect, Exit, Layer, Schema, Scope } from "effect";
import { createLogger } from "evlog";
import type { WideEvent } from "evlog";
import { EvlogLogger, testLayer } from "iii-effect";

import type { read } from "../src/contracts.ts";
import { Host, HOST_DEFAULTS } from "../src/host.ts";
import { readLive } from "../src/read.ts";
import type { Kept } from "../src/reading.ts";
import { readingsLive } from "../src/readings.ts";
import { readingSession } from "../src/session.ts";
import { settings } from "../src/settings.ts";
import type { ReaderSettings } from "../src/settings.ts";
import { storeInMemory } from "../src/store.ts";
import { Tools } from "../src/tools.ts";
import type { Ran, Session } from "../src/tools.ts";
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

export const ran = (stdout = "", ok = true, says = ""): Ran => ({
  code: ok ? 0 : 1,
  ms: 1,
  ok,
  says,
  stdout,
  timedOut: false,
});

export interface World {
  /** What a plain request for an address answers; it may fail or take its time. */
  readonly fetch?: (url: string) => Effect.Effect<Answer, Trouble>;
  readonly render?: (url: string) => Effect.Effect<Rendered, Trouble>;
  /** What a program in the media container prints, by program and arguments. */
  readonly program?: (program: string, args: readonly string[]) => Ran;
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
    programs: [] as string[],
    render: 0,
    sessions: 0,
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
  const tools = Layer.succeed(Tools, {
    check: Effect.succeed({ note: "stand-in", ready: true }),
    session: Effect.sync(() => {
      calls.sessions += 1;
      const session: Session = {
        run: (program, args) =>
          Effect.sync(() => {
            calls.programs.push(`${program} ${args.join(" ")}`);
            return (
              world.program?.(program, args) ??
              ran("", false, "no such program in this test")
            );
          }),
      };
      return session;
    }),
  });
  const layer = Layer.mergeAll(
    readingsLive,
    storeInMemory(kept),
    upstream,
    tools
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
