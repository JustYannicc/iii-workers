// https://developers.google.com/workspace/calendar/api/reference/mcp
import { ServiceRefused, UnexpectedAnswer } from "connect/service";
import { defineTools } from "connect/tools";
import { Effect, Predicate, Schema } from "effect";
import { CurrentInvocation } from "iii-effect";

import type { listEvents } from "./event-read-contracts.ts";
import type { GoogleEvent } from "./google.ts";
import { service, TOOL_MARKS } from "./service.ts";
import { Email } from "./shapes.ts";
import { ToolEvent, kinds } from "./tool-event.ts";
import { bound, inZone } from "./tool-times.ts";
import { PRIMARY } from "./whose.ts";

export const calendarTools = defineTools(service.service, TOOL_MARKS);

export const unsupported = (reason: string) =>
  Effect.fail(
    new ServiceRefused({ service: service.service.name, reason, status: 400 })
  );

export const unreadable = () =>
  new UnexpectedAnswer({
    service: service.service.name,
    reason:
      "Google’s Calendar tool did not give enough information to read this answer.",
  });

const isAddress = Schema.is(Email);

export const checkCalendars = (ids: readonly string[]) =>
  ids.every((id) => id === PRIMARY || isAddress(id))
    ? Effect.void
    : unsupported("Give each calendar as an address or primary.");

const calendar = (id: string) => (id === PRIMARY ? {} : { calendarId: id });

export const getByTools = (
  account: string | undefined,
  calendarId: string,
  eventId: string
) =>
  checkCalendars([calendarId]).pipe(
    Effect.andThen(
      calendarTools.callTool(
        "get_event",
        {
          account,
          arguments: { ...calendar(calendarId), eventId },
        },
        ToolEvent
      )
    ),
    Effect.filterOrFail((event) => event.id === eventId, unreadable)
  );

const PAGE = 250;

const Events = Schema.Struct({
  events: Schema.Array(ToolEvent),
  nextPageToken: Schema.optionalKey(Schema.String),
  timeZone: Schema.optionalKey(Schema.String),
});

export interface Window {
  readonly from?: string;
  readonly to?: string;
  readonly query?: string | undefined;
  readonly time_zone?: string | undefined;
  readonly event_type?: keyof typeof kinds;
}

const limits = ({ from, to, time_zone: zone }: Window) =>
  Effect.try({
    try: () => {
      if (zone !== undefined) {
        new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions();
      }
      const startTime = from === undefined ? undefined : bound(from, zone);
      const endTime = to === undefined ? undefined : bound(to, zone);
      if (
        (from !== undefined && startTime === undefined) ||
        (to !== undefined && endTime === undefined)
      ) {
        return;
      }
      return {
        ...(startTime !== undefined && { startTime }),
        ...(endTime !== undefined && { endTime }),
        ...(zone !== undefined && { timeZone: zone }),
      };
    },
    catch: () =>
      new ServiceRefused({
        service: service.service.name,
        status: 400,
        reason: "Give a known time_zone.",
      }),
  });

export const toolRange = (input: Window) =>
  Effect.gen(function* rangeOf() {
    const range = yield* limits(input);
    if (range === undefined) {
      return yield* unsupported(
        "A clock time in this range happens twice in time_zone. Use UTC instead."
      );
    }
    return range;
  });

/** The tool's default event types omit birthdays and working locations. */
export const pageByTools = (
  account: string | undefined,
  calendarId: string,
  input: Window,
  limit: number,
  pageToken: string | undefined,
  previousZone?: string
) =>
  Effect.gen(function* listPage() {
    const range = yield* toolRange(input);
    const pageSize = Math.min(PAGE, limit);
    const list = yield* calendarTools.callTool(
      "list_events",
      {
        account,
        arguments: {
          ...calendar(calendarId),
          ...range,
          eventType:
            input.event_type === undefined
              ? Object.values(kinds)
              : [kinds[input.event_type]],
          ...(input.query !== undefined && { fullText: input.query }),
          orderBy: "startTime",
          pageSize,
          ...(pageToken !== undefined && { pageToken }),
        },
      },
      Events
    );
    if (
      list.events.length > pageSize ||
      list.events.some(
        (event) =>
          (event.recurrence?.length ?? 0) > 0 || event.status === "cancelled"
      )
    ) {
      return yield* unreadable();
    }
    const zone = input.time_zone ?? list.timeZone ?? previousZone;
    if (
      input.time_zone === undefined &&
      previousZone !== undefined &&
      zone !== previousZone
    ) {
      return yield* unreadable();
    }
    const items: GoogleEvent[] = yield* Effect.try({
      try: () => {
        if (zone !== undefined) {
          new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions();
        }
        return list.events.map((event) => inZone(event, zone));
      },
      catch: unreadable,
    });
    return {
      items,
      ...(list.nextPageToken !== undefined &&
        list.nextPageToken !== "" && { nextPageToken: list.nextPageToken }),
      ...(list.timeZone !== undefined && { timeZone: list.timeZone }),
    };
  });

export const listByTools = (
  input: typeof listEvents.input.Type,
  calendarId: string
) =>
  Effect.gen(function* list() {
    const payload = (yield* CurrentInvocation)?.payload;
    if (
      input.updated_since !== undefined ||
      Predicate.hasProperty(payload, "sync_token") ||
      Predicate.hasProperty(payload, "syncToken")
    ) {
      return yield* unsupported(
        "Google’s tools cannot list changes with updated_since or a sync token."
      );
    }
    if (input.ical_uid !== undefined) {
      return yield* unsupported(
        "Google’s tools cannot filter events by ical_uid."
      );
    }
    if (input.show_deleted === true) {
      return yield* unsupported(
        "Google’s tools cannot include cancelled events with show_deleted."
      );
    }
    if (input.single_events !== true) {
      return yield* unsupported(
        "Set single_events to true. Google’s tools cannot list each repeating series just once."
      );
    }
    if (input.from === undefined || input.to === undefined) {
      return yield* unsupported(
        "Give both from and to. Google’s tools cannot list an open-ended range."
      );
    }
    if (Date.parse(input.to) <= Date.parse(input.from)) {
      return yield* unsupported("Give a to time after from.");
    }
    yield* checkCalendars([calendarId]);
    return yield* pageByTools(
      input.account,
      calendarId,
      input,
      input.limit ?? PAGE,
      input.page_token
    );
  });
