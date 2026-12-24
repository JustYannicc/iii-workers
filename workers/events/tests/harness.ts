// What the tests share: wide events as the engine delivers them, a store in a temporary folder,
// and the whole worker on a test layer, the recorder in the same thread.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Duration, Effect, Layer } from "effect";
import { serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { countLive } from "../src/count.ts";
import { openForReading, openForWriting, storeFile } from "../src/db.ts";
import {
  fieldsLive,
  Recording,
  searchLive,
  statusLive,
} from "../src/handlers.ts";
import type { RecorderSettings } from "../src/intake.ts";
import { Recorder, recorder } from "../src/recorder.ts";
import { makeSearch } from "../src/search.ts";
import type { Found, Query } from "../src/search.ts";
import { sessionLive } from "../src/session.ts";
import { settings } from "../src/settings.ts";
import type { EventsSettings } from "../src/settings.ts";
import type { Store } from "../src/store.ts";
import { storeAt } from "../src/store.ts";
import { makeWriter } from "../src/writer.ts";
import type { Incoming } from "../src/writer.ts";

/** 4 December 2026, 12:00 UTC: the "now" of every test. */
export const NOON = Date.UTC(2026, 11, 4, 12);

export const DEFAULTS: EventsSettings = {
  catchUp: false,
  maxMegabytes: 2048,
  neverStore: ["*password*", "*token"],
  record: true,
  retentionDays: 30,
  searchSeconds: 2,
};

/**
 * Wait until `done` says so, looking every few milliseconds, up to `within`. A test waits for
 * what it needs to have happened, never for a time it hopes is long enough: a loaded machine
 * takes longer. Past the deadline the test fails, naming what did not happen.
 */
export const waitFor = (
  what: string,
  done: () => boolean,
  within: Duration.Input = "10 seconds"
) =>
  Effect.gen(function* waiting() {
    const limit = Duration.fromInputUnsafe(within);
    const deadline = Date.now() + Duration.toMillis(limit);
    while (!done() && Date.now() <= deadline) {
      yield* Effect.sleep("5 millis");
    }
    if (!done()) {
      return yield* Effect.die(
        new Error(`waited ${Duration.format(limit)} for ${what}`)
      );
    }
  });

/** A wide event as the recorder's writer takes it. */
export const incoming = (
  event: Record<string, unknown>,
  time: number
): Incoming => ({ event, raw: JSON.stringify(event), time });

/** A log record as `observability::on-log` delivers a wide event. */
export const logRecord = (event: Record<string, unknown>, time: number) => ({
  attributes: { "evlog.wide_event": true, outcome: event.outcome ?? "success" },
  body: JSON.stringify(event),
  service_name: "shop",
  severity_text: "INFO",
  span_id: event.spanId ?? null,
  timestamp_unix_nano: time * 1e6,
  trace_id: event.traceId ?? null,
});

/** The whole of what the engine hands the target of an observer of `observability::on-log`. */
export const delivery = (record: ReturnType<typeof logRecord>) => ({
  activation_id: "a-1",
  duration_ms: 1,
  function_id: "observability::on-log",
  input: record,
  invocation_id: "i-1",
  namespace: "default",
  observer_id: "events",
  started_at_ms: record.timestamp_unix_nano / 1e6,
  status: "success",
});

/** A fresh folder for one test, removed when the test ends. */
export const temporaryFile = (
  cleanup: (remove: () => void) => void
): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "events-"));
  cleanup(() => {
    rmSync(dir, { force: true, recursive: true });
  });
  return storeFile(dir);
};

/** A store written to directly and searched to the end, without the engine. */
export const openStore = (file: string) => {
  const writer = makeWriter(openForWriting(file));
  const db = openForReading(file);
  if (db === undefined) {
    throw new Error("the store did not open for reading");
  }
  const search = makeSearch(db, () => NOON);
  return {
    close: () => {
      db.close();
      writer.close();
    },
    db,
    /** Run a query to its end, pausing as a caller would. */
    searchAll: (query: Query, expired: () => boolean = () => false): Found => {
      const run = search.run(query, expired);
      let step = run.next();
      while (step.done !== true) {
        step = run.next();
      }
      return step.value;
    },
    writer,
  };
};

/** The worker's functions and its recorder on one test layer, storing in `file`. */
export const workerOn = (
  file: string,
  options: {
    readonly settings?: Partial<EventsSettings>;
    readonly now?: () => number;
    /** The name the worker's own events carry, when it is not the package name (Compose). */
    readonly own?: string;
  } = {}
) => {
  const current: EventsSettings = { ...DEFAULTS, ...options.settings };
  const recorderSettings: RecorderSettings = current;
  const recording = Layer.effect(
    Recording,
    Effect.gen(function* recordingOfRecorder() {
      const { counts } = yield* Recorder;
      return { counts };
    })
  );
  return serve(searchLive, countLive, fieldsLive, sessionLive, statusLive).pipe(
    Layer.provideMerge(recording),
    Layer.provideMerge(
      recorder({
        file,
        now: options.now ?? (() => NOON),
        name: "events",
        own: options.own ?? "events",
        settings: () => recorderSettings,
      })
    ),
    Layer.provideMerge(storeAt(file)),
    Layer.provideMerge(settings.of(current)),
    Layer.provideMerge(testLayer())
  );
};

/** The worker's functions over a store nobody has written: no recorder runs. */
export const workerWithoutRecorder = (file: string) =>
  serve(searchLive, countLive, fieldsLive, sessionLive, statusLive).pipe(
    Layer.provideMerge(
      Layer.succeed(Recording, { counts: Effect.succeed(undefined) })
    ),
    Layer.provideMerge(storeAt(file)),
    Layer.provideMerge(settings.of(DEFAULTS)),
    Layer.provideMerge(testLayer())
  );

/** Run `effect` against the worker of `workerOn`. */
export const runOn = async <A, E, R extends IIIWorker | Recorder | Store>(
  worker: Layer.Layer<R>,
  effect: Effect.Effect<A, E, R>
) =>
  await Effect.runPromise(Effect.result(effect).pipe(Effect.provide(worker)));
