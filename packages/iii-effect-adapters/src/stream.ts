// An Effect `Stream` across the engine, as an iii 0.27 stream in a call's payload or result: values
// encoded with their Schema, one JSON value per line (NDJSON), over the stream's bytes.
import { Effect, Schema, Stream } from "effect";
import { constUndefined } from "effect/Function";
import type { WireSchema } from "iii-effect/contract";
import { InputStream, OutputStream } from "iii-sdk";

/**
 * A contract field that holds an iii stream. It passes `iii-effect`'s JSON codec untouched, so
 * the SDK swaps it for a stream ref on the way out and back into a live `InputStream` on the way
 * in. Make one with `toIIIStream`, read one with `fromIIIStream`.
 */
export const IIIStream = Schema.declare(
  (input: unknown): input is InputStream => input instanceof InputStream,
  {
    description:
      "An iii stream (0.27): a stream ref on the wire, newline-delimited JSON values in its bytes.",
    identifier: "IIIStream",
    toCodecJson: constUndefined,
  }
);

/** The write end of an engine pipe: travels as its ref when sent on unread. */
export const IIIOutputStream = Schema.declare(
  (input: unknown): input is OutputStream => input instanceof OutputStream,
  {
    description:
      "The write end of an iii stream (0.27): a stream ref on the wire.",
    identifier: "IIIOutputStream",
    toCodecJson: constUndefined,
  }
);

/**
 * Reading an iii stream failed. `code` is iii's (`STREAM_ABORTED` when the writer failed, died or
 * left) or `invalid_value` for a line that is not a value of the schema.
 */
export class StreamFailed extends Schema.TaggedError<StreamFailed>()(
  "StreamFailed",
  { code: Schema.String, message: Schema.String }
) {}

/** How the values of a stream cross the engine. */
export interface Options<A> {
  /** Encodes each value on the writing side and decodes it on the reading side. */
  readonly schema: WireSchema<A>;
}

const codeOf = (error: unknown): string =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string"
    ? error.code
    : "STREAM_ERROR";

/**
 * `stream` as an iii stream to put in a payload or a result. Values are pulled as the engine takes
 * them, so its backpressure reaches the source, but late: a whole chunk of the source at a time
 * (4,096 values for `Stream.range`), plus what the engine's and the sockets' buffers hold (MiBs;
 * all of 100,000 small values were written before a reader that took 10 left). A reader that
 * stops early closes `stream`, so its finalizers run (with a success exit, not an interruption).
 * A failure of `stream` aborts the iii stream; the abort
 * reason does not cross the engine, so the reader sees `StreamFailed{STREAM_ABORTED}`, never the
 * typed error.
 *
 * Returned from a handler, the stream is read after the handler's invocation and wide event have
 * ended: acquire what it needs inside the stream, not in the handler. Each value is one line, so
 * values must not be huge. Uses `InputStream.from` and nothing of the SDK client.
 */
export const toIIIStream = <A, E, R>(
  stream: Stream.Stream<A, E, R>,
  options: Options<A>
): Effect.Effect<InputStream, never, R> => {
  const encode = Schema.encodeEffect(Schema.toCodecJson(options.schema));
  return stream.pipe(
    // A value that breaks its own schema is a defect of the writer, as in a handler's result.
    Stream.mapEffect((value) => Effect.orDie(encode(value))),
    Stream.map((encoded) => `${JSON.stringify(encoded)}\n`),
    Stream.toAsyncIterableEffect,
    Effect.map((lines) => InputStream.from(lines))
  );
};

/**
 * The values of an iii stream, decoded with `options.schema`. Interrupting the Effect stream
 * cancels the iii stream, which stops the writer. Fails with `StreamFailed` when the writer
 * aborts or dies (`STREAM_ABORTED`) or a line does not decode (`invalid_value`; the stream ends
 * there, nothing is skipped). An iii stream can be read once: running the result again, or a
 * retry, fails with `STREAM_IN_USE`.
 */
export const fromIIIStream = <A>(
  input: InputStream,
  options: Options<A>
): Stream.Stream<A, StreamFailed> => {
  const decode = Schema.decodeUnknownEffect(
    Schema.fromJsonString(Schema.toCodecJson(options.schema))
  );
  const failed = (cause: unknown) =>
    new StreamFailed({
      code: codeOf(cause),
      message: cause instanceof Error ? cause.message : String(cause),
    });
  // Claimed when the Effect stream runs, so a second run fails (`STREAM_IN_USE`) instead of
  // reading the spent iterator as an empty stream.
  return Stream.unwrap(
    Effect.try({ catch: failed, try: () => input.lines() }).pipe(
      Effect.map((lines) => Stream.fromAsyncIterable(lines, failed))
    )
  ).pipe(
    Stream.filter((line) => line.length > 0),
    Stream.mapEffect((line) =>
      decode(line).pipe(
        Effect.mapError(
          (issue) =>
            new StreamFailed({ code: "invalid_value", message: issue.message })
        )
      )
    )
  );
};
