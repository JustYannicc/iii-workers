import { getAccount, request } from "connect/contracts";
import { asSent, toolReply, toolStandIn } from "connect/testing";
import type { Sent, ToolSent, ToolReply } from "connect/testing";
import { Effect, Layer } from "effect";
import { calendarTools as published } from "google-suite/testing/tools";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker, TestLayerOptions } from "iii-effect";

import { calendarTools as tools } from "../src/tools.ts";
import { account, functions } from "./harness.ts";

export const team = "team@example.com";
export const range = { from: "2027-03-27T12:00Z", to: "2027-03-29T12:00Z" };
export const list = { ...range, account: "work", single_events: true };
export const one = { account: "work", calendar_id: team, id: "e1" };
export const event = {
  attachments: [{ fileUrl: "https://example.com/file", title: "Guide" }],
  colorId: "3",
  description: '<a href="https://example.com/room">Room</a>',
  end: { dateTime: "2027-03-28T03:30:00+02:00", timeZone: "Europe/Paris" },
  htmlLink: "https://example.com/event",
  id: "e1",
  location: "Hall",
  organizer: { email: "host@example.com" },
  recurringEventId: "parent",
  start: { dateTime: "2027-03-28T01:30:00+01:00", timeZone: "Europe/Paris" },
  summary: "Practice",
  visibility: "private",
};
const guest = {
  displayName: "Guest",
  email: "guest@example.com",
  responseStatus: "accepted",
  self: true,
};
const video = "https://example.com/video";

export const toolEvent = {
  ...event,
  attendees: [{ ...guest, optionalAttendee: true }],
  availability: "AVAILABILITY_FREE",
  conferenceData: { videoEntryPoint: { uri: video } },
  eventType: "FOCUS_TIME",
  focusTimeProperties: { autoDeclineMode: "DECLINE_NONE" },
  guestPermissions: {
    guestsCanInviteOthers: false,
    guestsCanModify: true,
    guestsCanSeeGuests: false,
  },
  label: { id: "label" },
};

export const apiEvent = {
  ...event,
  attendees: [{ ...guest, optional: true }],
  conferenceData: { entryPoints: [{ entryPointType: "video", uri: video }] },
  eventLabelId: "label",
  eventType: "focusTime",
  focusTimeProperties: { autoDeclineMode: "declineNone" },
  guestsCanInviteOthers: false,
  guestsCanModify: true,
  guestsCanSeeOtherGuests: false,
  transparency: "transparent",
};
export const calendar = {
  description: "Shared",
  id: team,
  summary: "Team",
  timeZone: "Europe/Paris",
};

const answer = ({ tool, arguments: { pageToken } }: ToolSent): ToolReply => {
  if (tool === "get_event") {
    return toolReply.answers(toolEvent);
  }
  if (tool === "list_calendars") {
    return toolReply.answers(
      pageToken === undefined
        ? { calendars: [], nextPageToken: "more" }
        : { calendars: [calendar] }
    );
  }
  return toolReply.answers({ events: [toolEvent], timeZone: "Europe/Paris" });
};

type Door = ReturnType<typeof toolStandIn>["door"];

interface Timing {
  readonly concurrency?: number;
  readonly intercept?: NonNullable<TestLayerOptions["intercept"]>;
  readonly asks?: (sent: ToolSent) => boolean;
}
const engine = (
  door: Door,
  names: readonly string[],
  mostEvents: number,
  { concurrency = 4, intercept }: Timing = {}
) => {
  const lookups: string[] = [];
  const logs: unknown[] = [];
  const accounts = serve(
    implement(getAccount, (input) =>
      Effect.sync(() => {
        const name = input.account ?? "work";
        lookups.push(name);
        return {
          ...account(name),
          ...(name !== "personal" && { agents_use: "tools" as const }),
        };
      })
    )
  );
  const layer = Layer.mergeAll(
    functions(
      names.map((name) => account(name)),
      { mostEvents, concurrency }
    ),
    accounts,
    door
  ).pipe(
    Layer.provideMerge(
      testLayer({
        ...(intercept !== undefined && { intercept }),
        onEvent: (eventLog) => {
          logs.push(eventLog);
        },
      })
    )
  );
  return {
    logs,
    lookups,
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        Effect.result(effect).pipe(Effect.provide(layer))
      ),
  };
};

export const options = {
  answer,
  published,
  tools,
  world: (door: Door) => engine(door, ["work", "second"], 250),
};

export const world = (
  reply = answer,
  mostEvents = 250,
  names: readonly string[] = ["personal", "work"],
  timing: Timing = {}
) => {
  const stand = toolStandIn({
    answer: reply,
    published,
    tools,
    ...(timing.asks !== undefined && { asks: timing.asks }),
  });
  const api: Sent[] = [];
  const requests = serve(
    implement(request, (input) =>
      Effect.sync(() => {
        const sent = asSent(input);
        api.push(sent);
        const body = sent.path.endsWith("/events")
          ? { items: [apiEvent] }
          : { items: [] };
        return { account: input.account ?? "work", body, status: 200 };
      })
    )
  );
  return {
    ...stand,
    ...engine(Layer.merge(stand.door, requests), names, mostEvents, timing),
    api,
  };
};
