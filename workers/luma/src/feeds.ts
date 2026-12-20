// The iCal feeds: the person's own through connect, which adds the link's secret; public ones
// (a calendar's, a city's) through iii's web worker, which guards the address and caps the size.
import { Clock, Effect, Schema } from "effect";
import { call, defineFunction, EvlogLogger, implement } from "iii-effect";

import { calendarEvents, FeedUnavailable } from "./contracts.ts";
import type { FeedEvent } from "./contracts.ts";
import { isCalendar, parseFeed, within } from "./ics.ts";
import { feed } from "./service.ts";

/** iii's web::fetch, with only the fields used here. */
export const webFetch = defineFunction({
  description: "Outbound HTTP with an address guard (iii's web worker).",
  id: "web::fetch",
  input: Schema.Struct({
    headers: Schema.Record(Schema.String, Schema.String),
    max_bytes: Schema.Int,
    response_format: Schema.Literal("text"),
    timeout_ms: Schema.Int,
    url: Schema.String,
  }),
  output: Schema.Struct({
    body: Schema.optionalKey(Schema.NullOr(Schema.String)),
    bytes_truncated: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
    error: Schema.optionalKey(Schema.NullOr(Schema.String)),
    message: Schema.optionalKey(Schema.NullOr(Schema.String)),
    ok: Schema.Boolean,
    status: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  }),
});

/** Where Luma serves the public feeds it links from calendar and city pages. */
const publicFeedUrl = (id: string) => {
  const entity = id.startsWith("discplace-") ? "discover" : "calendar";
  return `https://api.lu.ma/ics/get?entity=${entity}&id=${encodeURIComponent(id)}`;
};

/** A feed's events; a body that is not a calendar (an error page, nothing) is not "no events". */
const calendarOf = (text: string) =>
  isCalendar(text)
    ? Effect.succeed(parseFeed(text))
    : Effect.fail(
        new FeedUnavailable({ reason: "Luma's answer was not a calendar" })
      );

/** A public feed's events, or why it could not be read. */
export const readPublicFeed = (id: string) =>
  call(webFetch, {
    headers: { accept: "text/calendar" },
    max_bytes: 5_242_880,
    response_format: "text",
    timeout_ms: 30_000,
    url: publicFeedUrl(id),
  }).pipe(
    Effect.catchTag("CallFailed", ({ message }) =>
      Effect.fail(
        new FeedUnavailable({
          reason: `iii's web worker did not answer: ${message}`,
        })
      )
    ),
    Effect.flatMap((answer) => {
      if (!answer.ok) {
        return Effect.fail(
          new FeedUnavailable({
            reason: answer.message ?? answer.error ?? "no answer",
          })
        );
      }
      if ((answer.status ?? 0) < 200 || (answer.status ?? 0) >= 300) {
        return Effect.fail(
          new FeedUnavailable({
            reason: `Luma answered HTTP ${answer.status ?? "?"}`,
          })
        );
      }
      if (answer.bytes_truncated === true) {
        return Effect.fail(
          new FeedUnavailable({ reason: "the feed is larger than 5 MB" })
        );
      }
      return calendarOf(answer.body ?? "");
    })
  );

/** The person's own feed: what they host and registered for. */
export const readMyFeed = (account: string | undefined) =>
  feed
    .download({
      accept: "text/calendar",
      account,
      method: "GET",
      path: "/ics/get",
      query: { entity: "user" },
    })
    .pipe(
      Effect.flatMap(({ base64 }) =>
        calendarOf(Buffer.from(base64, "base64").toString("utf-8"))
      )
    );

/** A feed's events in the caller's window, with how many on the wide event. */
const windowed = <E, R>(
  read: Effect.Effect<FeedEvent[], E, R>,
  window: {
    readonly after?: string | undefined;
    readonly before?: string | undefined;
  }
) =>
  Effect.gen(function* note() {
    const events = within(
      yield* read,
      window,
      new Date(yield* Clock.currentTimeMillis)
    );
    (yield* EvlogLogger).set({ luma: { events: events.length } });
    return { events };
  });

export const calendarEventsLive = implement(
  calendarEvents,
  ({ calendar_id, ...window }) => windowed(readPublicFeed(calendar_id), window)
);
