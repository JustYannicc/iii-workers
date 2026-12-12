// export.xml read from its start for one of the reads, through the same reader and caps as an
// import, until the visitor has what it wants or the file ends. One read at a time per worker
// (ExportReads), the ECG reads included: each holds a range of the object and what it collects.
import { Context, Duration, Effect, Layer, Semaphore, Stream } from "effect";

import type { Visitor, XmlCounts } from "./document.ts";
import { ExportUnreadable } from "./failures/export-unreadable.ts";
import { ExportReader } from "./reader.ts";
import type { Next } from "./reader.ts";
import { settings } from "./settings.ts";
import { openObject } from "./source.ts";

/** Elements a read's step may report: its pieces are bounded by size, not by what they report. */
const READ_TAGS = 4096;

/** Reads of the export, one at a time. */
export class ExportReads extends Context.Service<
  ExportReads,
  {
    readonly one: <A, E, R>(
      read: Effect.Effect<A, E, R>
    ) => Effect.Effect<A, E, R>;
  }
>()("apple-health/ExportReads") {}

export const exportReadsLayer = Layer.effect(
  ExportReads,
  Effect.map(Semaphore.make(1), (permit) => ({
    one: <A, E, R>(read: Effect.Effect<A, E, R>) => permit.withPermit(read),
  }))
);

interface ExportRequest {
  readonly bucket: string;
  readonly key: string;
}

/** Why a read stopped at its time bound, for the caller to read. */
const tookTooLong = (seconds: number) =>
  `The read stopped after ${seconds} seconds (read_seconds): every page is read from the start of export.xml, so a page far into a large export can take longer. Raise read_seconds, or ask for a window (from, to) or a page nearer the start.`;

/**
 * Read the export into `visitor` until it says `stop` or the file ends, within `read_seconds` and
 * `read_max_mib`. Fails with ExportUnreadable when the object cannot be opened or read, a cap or
 * the time bound is hit, or the file is not a whole export.
 */
export const scanExport = (
  request: ExportRequest,
  visitor: Visitor & { readonly stop: boolean }
) =>
  settings.get.pipe(
    Effect.flatMap((config) =>
      scanWithin(request, visitor, config).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(config.read_seconds),
          orElse: () =>
            Effect.fail(
              new ExportUnreadable({ reason: tookTooLong(config.read_seconds) })
            ),
        })
      )
    )
  );

const scanWithin = (
  request: ExportRequest,
  visitor: Visitor & { readonly stop: boolean },
  config: typeof settings.schema.Type
) =>
  Effect.gen(function* scanning() {
    const source = yield* openObject(
      request.bucket,
      request.key,
      "1 second"
    ).pipe(
      Effect.mapError(
        (refused) => new ExportUnreadable({ reason: refused.reason })
      )
    );
    const counts: XmlCounts = { xmlBytes: 0, xmlErrors: 0 };
    const reader = new ExportReader(counts, visitor, {
      bytes: config.read_max_mib * 1024 * 1024,
      setting: "read_max_mib",
    });
    const stepUntil = (until: Next) =>
      Effect.suspend(() => {
        let next: Next = "step";
        return Effect.whileLoop({
          body: () =>
            Effect.try(() => reader.step(READ_TAGS)).pipe(
              Effect.mapError(
                (failed) =>
                  new ExportUnreadable({
                    reason:
                      failed.cause instanceof Error
                        ? failed.cause.message
                        : "The export could not be read.",
                  })
              )
            ),
          step: (stepped) => {
            next = stepped;
          },
          while: () => !visitor.stop && next !== until && next !== "done",
        });
      });
    // Stops asking storage for ranges as soon as the visitor has what it wants.
    yield* source.bytes.pipe(
      Stream.mapError(
        (failed) => new ExportUnreadable({ reason: failed.reason })
      ),
      Stream.runForEachWhile((chunk) =>
        Effect.sync(() => {
          reader.push(chunk);
        }).pipe(
          Effect.andThen(stepUntil("input")),
          Effect.map(() => !visitor.stop)
        )
      )
    );
    if (!visitor.stop) {
      reader.end();
      yield* stepUntil("done");
    }
  });
