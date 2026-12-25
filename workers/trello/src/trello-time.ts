// Trello's times, and Trello's clock: what is new is decided by them, never by this machine's.
import { Clock, DateTime, Effect, Option, Schema, SchemaGetter } from "effect";

const SECOND_MS = 1000;

const isoOf = (ms: number) => new Date(ms).toISOString();

/** A time read as UTC to the millisecond, 2026-12-20T10:00:00.000Z, so two compare as text. */
export const UtcTime = Schema.DateTimeUtcFromString.pipe(
  Schema.decodeTo(Schema.String, {
    decode: SchemaGetter.transform((time) => DateTime.formatIso(time)),
    encode: SchemaGetter.transform((time) => DateTime.makeUnsafe(time)),
  })
);

export const earlierBy = (time: string, ms: number) =>
  isoOf(Date.parse(time) - ms);

export const later = (a: string, b: string) => (a > b ? a : b);

/** The start of a time's second. */
export const secondOf = (time: string) =>
  isoOf(Math.floor(Date.parse(time) / SECOND_MS) * SECOND_MS);

/** The start of the second after a time's. */
export const secondAfter = (time: string) =>
  isoOf(Date.parse(secondOf(time)) + SECOND_MS);

/** A whole second as `since` and `before` are documented to take one: 2026-12-20T10:00:00Z. */
export const toSecond = (time: string) => secondOf(time).replace(".000Z", "Z");

const dateIn = Schema.decodeUnknownOption(UtcTime);

/**
 * When Trello answered, by its own clock (the Date header, which every web server sends). This
 * machine's clock only stands in where a proxy took it off.
 */
export const answeredAt = (headers: Readonly<Record<string, string>>) =>
  Option.match(dateIn(headers.date), {
    onNone: () => Clock.currentTimeMillis.pipe(Effect.map(isoOf)),
    onSome: (date) => Effect.succeed(date),
  });
