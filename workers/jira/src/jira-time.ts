// Times as Jira gives them. An issue's are written in the person's time zone, a bulk changelog's are
// numbers, so every one is brought to UTC before two are compared or one becomes part of an event_id.
import { Clock, DateTime, Effect, Option, Schema, SchemaGetter } from "effect";

const MINUTE_MS = 60_000;
// Jira answers a bulk changelog's times in milliseconds; its documentation shows them in seconds.
// Nothing in Jira is from before 1973, which is where the two meet.
const FIRST_MS = 100_000_000_000;
const LAST_MS = 8_640_000_000_000_000;

const isoOf = (ms: number) => new Date(ms).toISOString();

/** A time of Jira's, read as UTC to the millisecond: 2026-12-20T10:00:00.000Z. */
export const UtcTime = Schema.Union([
  Schema.DateTimeUtcFromString.pipe(
    Schema.decodeTo(Schema.String, {
      decode: SchemaGetter.transform((time) => DateTime.formatIso(time)),
      encode: SchemaGetter.transform((time) => DateTime.makeUnsafe(time)),
    })
  ),
  Schema.Int.check(Schema.isBetween({ maximum: LAST_MS, minimum: 0 })).pipe(
    Schema.decodeTo(Schema.String, {
      decode: SchemaGetter.transform((time) =>
        isoOf(time < FIRST_MS ? time * 1000 : time)
      ),
      encode: SchemaGetter.transform((time) => Date.parse(time)),
    })
  ),
]);

/** A field worth reading a record without: absent when Jira leaves it out or gives it oddly. */
export const ifReadable = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(
    Schema.UndefinedOr(schema).pipe(
      Schema.catchDecoding(() => Effect.succeedSome(undefined))
    )
  );

export const earlierBy = (time: string, ms: number) =>
  isoOf(Date.parse(time) - ms);

export const later = (a: string, b: string) => (a > b ? a : b);

/** The start of a time's minute, in milliseconds since 1970. */
export const minuteOf = (time: string) =>
  Math.floor(Date.parse(time) / MINUTE_MS) * MINUTE_MS;

const dateIn = Schema.decodeUnknownOption(UtcTime);

/**
 * When Jira answered, by its own clock (the Date header, which every web server sends). This
 * machine's clock only stands in where a proxy took it off.
 */
export const answeredAt = (headers: Readonly<Record<string, string>>) =>
  Option.match(dateIn(headers.date), {
    onNone: () => Clock.currentTimeMillis.pipe(Effect.map(isoOf)),
    onSome: (date) => Effect.succeed(date),
  });
