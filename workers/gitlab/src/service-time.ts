// Times as GitLab gives them, and fields it may give oddly. An instance answers in its own time
// zone, so every time is brought to UTC before two are compared or one becomes part of an event_id.
import { Clock, DateTime, Effect, Option, Schema, SchemaGetter } from "effect";

/** How far before its last answer a look reads again, for a change that turns up late. */
export const OVERLAP_MS = 120_000;
/** Between two requests of one look. */
export const BETWEEN_REQUESTS = "500 millis";
/** Before each request about one thing alone: many of them in a row stay near 60 a minute. */
export const BEFORE_ASKING = "900 millis";

/** A time of GitLab's, read as UTC to the millisecond: 2026-12-20T10:00:00.000Z. */
export const UtcTime = Schema.DateTimeUtcFromString.pipe(
  Schema.decodeTo(Schema.String, {
    decode: SchemaGetter.transform((time) => DateTime.formatIso(time)),
    encode: SchemaGetter.transform((time) => DateTime.makeUnsafe(time)),
  })
);

/** A field an item is worth reading without: absent when GitLab leaves it out or gives it oddly. */
export const ifReadable = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(
    Schema.UndefinedOr(schema).pipe(
      Schema.catchDecoding(() => Effect.succeedSome(undefined))
    )
  );

export const earlierBy = (time: string, ms: number) =>
  new Date(Date.parse(time) - ms).toISOString();

const dateIn = Schema.decodeUnknownOption(UtcTime);

/**
 * When GitLab answered, by its own clock (the Date header, which every web server sends). This
 * machine's clock only stands in where a proxy took it off.
 */
export const answeredAt = (headers: Readonly<Record<string, string>>) =>
  Option.match(dateIn(headers.date), {
    onNone: () =>
      Clock.currentTimeMillis.pipe(
        Effect.map((now) => new Date(now).toISOString())
      ),
    onSome: (date) => Effect.succeed(date),
  });
