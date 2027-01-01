// The worker on a test layer named as it is, with stand-ins for health::ingest and for iii's
// storage worker: objects in memory, answered by `storage::headObject` and by ranged
// `storage::getObject`, as storage answers them.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import type { Types } from "effect";
import type { WideEvent } from "evlog";
import { ingest, RecordsRefused } from "health/contracts";
import type { HealthRecord } from "health/contracts";
import {
  CallFailed,
  call,
  CurrentInvocation,
  implement,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import type { IIIWorker, MemoryState, TestLayerOptions } from "iii-effect";
import { getObject, headObject } from "iii-effect-adapters/storage";

import manifest from "../package.json" with { type: "json" };
import { getImport, importExport } from "../src/contracts.ts";
import type { ImportProgress } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { importSession, importsLayer } from "../src/imports.ts";
import { exportReadsLayer } from "../src/scan.ts";
import { settings } from "../src/settings.ts";

export const BUCKET = "bucket-7f3a";
process.env.APPLE_HEALTH_BUCKET = BUCKET;

export interface Stored {
  readonly bytes: Uint8Array;
  etag: string;
}

type Intercept = NonNullable<Parameters<typeof testLayer>[0]>["intercept"];

export interface Setup {
  /** What health::ingest answers for each batch, after the stand-in kept it. */
  readonly answer?: (
    batch: readonly HealthRecord[],
    index: number
  ) => "refuse" | "ok";
  readonly settings?: Partial<typeof settings.schema.Type>;
  readonly state?: MemoryState;
  /** Runs around every call, outside the storage stand-in. */
  readonly intercept?: Intercept;
  /** The bucket's objects by key. */
  readonly objects: ReadonlyMap<string, Stored>;
}

/** A ranged read storage answered. */
export interface Range {
  readonly offset: number;
  readonly length: number;
}

const decodeRequest = Schema.decodeUnknownSync(
  Schema.Struct({
    bucket: Schema.String,
    key: Schema.String,
    length: Schema.optionalKey(Schema.Int),
    offset: Schema.optionalKey(Schema.Int),
  })
);

/** A failure as iii's storage worker sends it: its error as JSON in a handler error's message. */
export const storageFailure = (
  functionId: string,
  error: Readonly<Record<string, string | number>> & { readonly code: string }
) =>
  new CallFailed({
    code: "invocation_failed",
    functionId,
    message: `handler error: ${JSON.stringify(error)}`,
  });

/** iii's storage worker for one bucket, as the intercept answers it. */
const storage =
  (
    objects: ReadonlyMap<string, Stored>,
    ranges: Range[]
  ): NonNullable<Intercept> =>
  ({ functionId, payload }, proceed) => {
    if (functionId !== headObject.id && functionId !== getObject.id) {
      return proceed;
    }
    const request = decodeRequest(payload);
    const { bucket: name, key } = request;
    if (name !== BUCKET) {
      return Effect.fail(
        storageFailure(functionId, { bucket: name, code: "UNKNOWN_BUCKET" })
      );
    }
    const stored = objects.get(key);
    if (stored === undefined) {
      return Effect.fail(
        storageFailure(functionId, {
          bucket: name,
          code: "OBJECT_NOT_FOUND",
          key,
        })
      );
    }
    const size = stored.bytes.byteLength;
    if (functionId === headObject.id) {
      return Effect.succeed({
        content_type: "application/zip",
        etag: stored.etag,
        last_modified: "2026-12-01T00:00:00Z",
        size,
      });
    }
    const offset = request.offset ?? 0;
    if (offset > size) {
      return Effect.fail(
        storageFailure(functionId, { code: "INVALID_RANGE", offset, size })
      );
    }
    const body = stored.bytes.subarray(
      offset,
      Math.min(size, offset + (request.length ?? size))
    );
    const cap = 10 * 1024 * 1024;
    if (body.byteLength > cap) {
      return Effect.fail(
        storageFailure(functionId, {
          cap,
          code: "OBJECT_TOO_LARGE",
          size: body.byteLength,
        })
      );
    }
    ranges.push({ length: body.byteLength, offset });
    return Effect.succeed({
      body_base64: Buffer.from(body).toString("base64"),
      content_type: "application/zip",
      etag: stored.etag,
      last_modified: "2026-12-01T00:00:00Z",
      length: body.byteLength,
      offset,
      size,
    });
  };

export const run = async <A, E>(
  effect: (context: {
    kept: HealthRecord[][];
  }) => Effect.Effect<A, E, IIIWorker>,
  setup: Setup
) => {
  const events: WideEvent[] = [];
  const kept: HealthRecord[][] = [];
  const providers: (string | undefined)[] = [];
  const ranges: Range[] = [];
  const seenKeys = new Set<string>();
  const ingestStandIn = implement(ingest, ({ records }) =>
    Effect.gen(function* ingesting() {
      providers.push((yield* CurrentInvocation)?.caller?.worker);
      const index = kept.length;
      kept.push([...records]);
      if (setup.answer?.(records, index) === "refuse") {
        return yield* new RecordsRefused({
          reason: "The store refused this batch.",
        });
      }
      let changed = 0;
      for (const record of records) {
        const key =
          "key" in record ? record.key : `${record.kind}/${record.date}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          changed += 1;
        }
      }
      return {
        changed,
        cursor: seenKeys.size,
        received: records.length,
        refused: [{ index: 0, reason: "A refusal the layer gave." }],
      };
    })
  );
  const answerStorage = storage(setup.objects, ranges);
  const outer = setup.intercept;
  const engine: Types.Mutable<TestLayerOptions> = {
    intercept: (request, proceed) =>
      outer === undefined
        ? answerStorage(request, proceed)
        : outer(request, answerStorage(request, proceed)),
    name: manifest.name,
    onEvent: (event) => {
      events.push(event);
    },
  };
  if (setup.state !== undefined) {
    engine.state = setup.state;
  }
  const worker = serve(...functions, ingestStandIn).pipe(
    Layer.provide(importsLayer({ retryBase: "1 millis" })),
    Layer.provide(exportReadsLayer),
    Layer.provide(importSession.layer),
    Layer.provide(
      settings.of({
        batch_size: 2000,
        max_records: 20_000_000,
        max_xml_mib: 10_240,
        read_max_mib: 2048,
        read_seconds: 900,
        skip_types: [],
        sleep_gap_minutes: 120,
        time_zone: "",
        ...setup.settings,
      })
    ),
    Layer.provideMerge(testLayer(engine))
  );
  const result = await Effect.runPromise(
    Effect.result(effect({ kept })).pipe(Effect.provide(worker))
  );
  return {
    events,
    kept,
    providers,
    ranges,
    records: kept.flat(),
    result,
  };
};

/** Start an import and wait until it is no longer running. */
export const importAndWait = (key: string) =>
  Effect.gen(function* importing() {
    const started = yield* call(importExport, { bucket: BUCKET, key });
    const context = yield* Effect.context<IIIWorker>();
    let progress: ImportProgress | undefined;
    yield* waitFor(
      "the import to end",
      call(getImport, { import: started.import }).pipe(
        Effect.map((now) => {
          progress = now;
          return now.status !== "running";
        }),
        Effect.orElseSucceed(() => false),
        Effect.provide(context)
      ),
      { seen: () => progress }
    );
    assert.ok(progress !== undefined, "the import was seen");
    return progress;
  });

/** Objects by key, each with its own version. */
export const bucket = (
  entries: Readonly<Record<string, Uint8Array>>
): Map<string, Stored> =>
  new Map(
    Object.entries(entries).map(([key, bytes], index) => [
      key,
      { bytes, etag: `"etag-${index}"` },
    ])
  );
