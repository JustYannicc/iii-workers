// Confluence's times, and Confluence's clock: what is new is decided by them, never by this machine's.
import { DateTime, Effect, Option, Schema, SchemaGetter } from "effect";

const isoOf = (ms: number) => new Date(ms).toISOString();

/** A time read as UTC to the millisecond, 2026-12-20T10:00:00.000Z, so two compare as text. */
export const UtcTime = Schema.DateTimeUtcFromString.pipe(
  Schema.decodeTo(Schema.String, {
    decode: SchemaGetter.transform((time) => DateTime.formatIso(time)),
    encode: SchemaGetter.transform((time) => DateTime.makeUnsafe(time)),
  })
);

/** A field worth reading a record without: absent when Confluence leaves it out or gives it oddly. */
export const ifReadable = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(
    Schema.UndefinedOr(schema).pipe(
      Schema.catchDecoding(() => Effect.succeedSome(undefined))
    )
  );

export const earlierBy = (time: string, ms: number) =>
  isoOf(Date.parse(time) - ms);

export const later = (a: string, b: string) => (a > b ? a : b);
export const earlier = (a: string, b: string) => (a < b ? a : b);

const dateIn = Schema.decodeUnknownOption(UtcTime);

/** When Confluence answered, by its own clock (the Date header); undefined when it does not say. */
export const answeredAt = (headers: Readonly<Record<string, string>>) =>
  Option.getOrUndefined(dateIn(headers.date));
