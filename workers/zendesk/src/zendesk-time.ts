// Zendesk's times, and Zendesk's clock: what is new is decided by them, never by this machine's.
import { DateTime, Option, Schema, SchemaGetter } from "effect";

/** A time read as UTC to the millisecond, 2026-12-20T10:00:00.000Z, so two compare as text. */
export const UtcTime = Schema.DateTimeUtcFromString.pipe(
  Schema.decodeTo(Schema.String, {
    decode: SchemaGetter.transform((time) => DateTime.formatIso(time)),
    encode: SchemaGetter.transform((time) => DateTime.makeUnsafe(time)),
  })
);

export const earlierBy = (time: string, ms: number) =>
  new Date(Date.parse(time) - ms).toISOString();

/** The second after a time: Zendesk's are whole ones. */
export const secondAfter = (time: string) => earlierBy(time, -1000);

export const later = (a: string, b: string) => (a > b ? a : b);
export const earlier = (a: string, b: string) => (a < b ? a : b);

/** Whether two times are no further apart than this. */
export const isWithin = (a: string, b: string, ms: number) =>
  Math.abs(Date.parse(a) - Date.parse(b)) <= ms;

const dateIn = Schema.decodeUnknownOption(UtcTime);

/** When Zendesk answered, by its own clock (the Date header); undefined when a proxy took it off. */
export const answeredAt = (headers: Readonly<Record<string, string>>) =>
  Option.getOrUndefined(dateIn(headers.date));
