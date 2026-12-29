// A stand-in for the public services: the test engine's web::fetch answers by address and records
// every request, and the worker's functions are served on it. Answers are trimmed copies of real
// ones.
import assert from "node:assert/strict";

import { Effect, Layer, Result, Schema } from "effect";
import type { KeyValueStore } from "effect/persistence";
import type { WideEvent } from "evlog";
import { CallFailed, memoryState, serve, testLayer } from "iii-effect";
import type { IIIWorker, MemoryState } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import manifest from "../package.json" with { type: "json" };
import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";
import { makeSourcesLayer } from "../src/source.ts";
import type { Sources } from "../src/source.ts";

export interface Sent {
  /** Which of web's functions took it. */
  readonly through: string;
  readonly method: string;
  readonly url: URL;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export type Answer =
  | { readonly status?: number; readonly json: unknown }
  /** web::fetch itself refusing or failing, as `ok: false` with this error code. */
  | { readonly webError: string }
  | {
      readonly status?: number;
      readonly text: string;
      readonly latin1?: boolean;
    };

/** Picks the answer for a request; undefined is a 404. */
export type Answers = (sent: Sent) => Answer | undefined;

export const SETTINGS = {
  cache_megabytes: 8,
  client_name: "test-client",
  contact: "",
  language: "en" as const,
  most_download_megabytes: 1,
  most_rows: 3,
  requests_per_host: 2,
  watch_disruptions_minutes: 5,
  watch_warnings_minutes: 0,
};

/** What the stand-in answers with: "not here" for nothing, JSON, text, or Latin-1 bytes. */
const bytesFor = (answer: Answer | undefined): Buffer => {
  if (answer === undefined) {
    return Buffer.from("not here");
  }
  if ("json" in answer) {
    return Buffer.from(JSON.stringify(answer.json));
  }
  if ("webError" in answer) {
    return Buffer.from("");
  }
  return Buffer.from(answer.text, answer.latin1 === true ? "latin1" : "utf-8");
};

const Fetch = Schema.Struct({
  headers: Schema.Record(Schema.String, Schema.String),
  json: Schema.optionalKey(Schema.Json),
  max_bytes: Schema.Int,
  method: Schema.String,
  url: Schema.String,
});

/**
 * Serves the worker on a test engine whose web::fetch is the stand-in, and runs `effect` there.
 * `raised` holds every event the worker raised, by function id; `tried`, every one it tried to.
 */
export const run = async <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | IIIWorker
    | KeyValueStore.KeyValueStore
    | Sources
    | Effect.Services<typeof settings.get>
  >,
  answers: Answers,
  overrides: Partial<typeof SETTINGS> = {},
  options: {
    readonly state?: MemoryState;
    /** web's max_response_bytes: 5 MiB as shipped. */
    readonly webMaxBytes?: number;
    /** web::fetch refuses every method but GET, which only web::send takes then. */
    readonly webOnlyReads?: boolean;
    /** Every event the worker raises fails with this code: the engine away, or refusing it. */
    readonly failRaises?: "TIMEOUT" | "FORBIDDEN";
    /** Whether something observes the worker's events; it does unless this says no. */
    readonly observed?: boolean;
    /** Every key the worker deletes from the state worker fails, as when it does not answer. */
    readonly failStateDeletes?: boolean;
  } = {}
) => {
  const state = options.state ?? memoryState();
  const webMaxBytes = options.webMaxBytes ?? 5 * 1024 * 1024;
  const sent: Sent[] = [];
  const events: WideEvent[] = [];
  const raised: { readonly id: string; readonly payload: unknown }[] = [];
  // Every event the worker tried to raise, whether or not it got through.
  const tried: string[] = [];
  // Every delete the worker asked of the state worker, whether or not it went through.
  const stateDeletes: unknown[] = [];
  const worker = serve(...functions).pipe(
    // Every name resolves to a documentation address, except one that stands for the machine.
    Layer.provideMerge(
      // oxlint-disable-next-line require-await -- a resolver is async by type; this one answers at once.
      makeSourcesLayer(async (host) =>
        host.startsWith("loopback.") ? ["127.0.0.1"] : ["203.0.113.10"]
      )
    ),
    Layer.provideMerge(settings.of({ ...SETTINGS, ...overrides })),
    Layer.provideMerge(keyValueStore({ scope: "swiss-open-data" })),
    Layer.provideMerge(
      testLayer({
        observed: () => options.observed !== false,
        intercept: ({ dispatch, functionId, payload }, proceed) => {
          if (functionId === "state::delete") {
            stateDeletes.push(payload);
            if (options.failStateDeletes === true) {
              return Effect.fail(
                new CallFailed({
                  code: "TIMEOUT",
                  functionId,
                  message: "the state worker did not answer",
                })
              );
            }
            return proceed;
          }
          if (functionId.startsWith("swiss-open-data::on-")) {
            // A raise always goes through the engine, even to a function this worker hosts.
            assert.equal(dispatch, "remote");
            tried.push(functionId);
            if (options.failRaises !== undefined) {
              return Effect.fail(
                new CallFailed({
                  code: options.failRaises,
                  functionId,
                  message: `the engine answered ${options.failRaises}`,
                })
              );
            }
            raised.push({ id: functionId, payload });
            return proceed;
          }
          if (functionId !== "web::fetch" && functionId !== "web::send") {
            return proceed;
          }
          const request = Schema.decodeUnknownSync(Fetch)(payload);
          // Without that, a web worker has no web::send at all.
          assert.ok(
            functionId === "web::fetch" || options.webOnlyReads === true
          );
          if (
            options.webOnlyReads === true &&
            functionId === "web::fetch" &&
            request.method !== "GET"
          ) {
            return Effect.succeed({
              error: "read_only",
              message: "web::fetch only sends GET and HEAD here",
              ok: false,
            });
          }
          const each: Sent = {
            body: request.json,
            headers: request.headers,
            method: request.method,
            through: functionId,
            url: new URL(request.url),
          };
          sent.push(each);
          const answer = answers(each);
          if (answer !== undefined && "webError" in answer) {
            return Effect.succeed({
              error: answer.webError,
              message: answer.webError,
              ok: false,
            });
          }
          const bytes = bytesFor(answer);
          // Like web::fetch: the body is cut at the smaller of what was asked and its own ceiling.
          const most = Math.min(request.max_bytes, webMaxBytes);
          const truncated = bytes.byteLength > most;
          return Effect.succeed({
            body: (truncated ? bytes.subarray(0, most) : bytes).toString(
              "base64"
            ),
            bytes_truncated: truncated,
            ok: true,
            status: answer?.status ?? (answer === undefined ? 404 : 200),
          });
        },
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
        state,
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
  return { events, raised, result, sent, stateDeletes, tried };
};

/** The value of a successful result, or a failed assertion naming the failure. */
export const success = <A, E>(result: Result.Result<A, E>): A => {
  if (Result.isFailure(result)) {
    throw new Error(`expected success, got ${JSON.stringify(result.failure)}`);
  }
  return result.success;
};

/** The failure of a failed result. */
export const failure = <A, E>(result: Result.Result<A, E>): E => {
  if (Result.isSuccess(result)) {
    throw new Error(`expected failure, got ${JSON.stringify(result.success)}`);
  }
  return result.failure;
};
