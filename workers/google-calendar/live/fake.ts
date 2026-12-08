// A fake Google Calendar for the stand-in (packages/google-suite/live/stand-in.ts): each account's
// calendars, events, sharing and settings in memory, answered in the shapes Google documents
// (https://developers.google.com/workspace/calendar/api/v3/reference). Made-up people only.
//
//   node packages/google-suite/live/stand-in.ts workers/google-calendar/live/fake.ts
import { Schema } from "effect";
import type { Answer } from "signalbox-connect/testing";

import type { Fake } from "../../../packages/google-suite/live/fake.ts";
import { events, freeBusy } from "./fake-events.ts";
import { calendarOf, empty, notFound, ok, state } from "./fake-state.ts";
import type { Asked, Calendar } from "./fake-state.ts";

const Fields = Schema.Record(Schema.String, Schema.Unknown);
const fieldsOf = (body: unknown) =>
  Schema.decodeUnknownSync(Fields)(body ?? {});
const text = (value: unknown) =>
  typeof value === "string" ? value : undefined;

// Google gives a new event label its id.
const Labels = Schema.Struct({
  eventLabels: Schema.optionalKey(
    Schema.Array(Schema.Record(Schema.String, Schema.Unknown))
  ),
});
const withLabelIds = (fields: Readonly<Record<string, unknown>>) => {
  if (fields.labelProperties === undefined) {
    return fields;
  }
  const labels =
    Schema.decodeUnknownSync(Labels)(fields.labelProperties).eventLabels ?? [];
  return {
    ...fields,
    labelProperties: {
      eventLabels: labels.map((each, index) => ({
        id: `label${index + 1}`,
        ...each,
      })),
    },
  };
};

const calendarList = (asked: Asked, id?: string): Answer => {
  const calendars = state[asked.account]?.calendars ?? {};
  if (id === undefined && asked.method === "POST") {
    const fields = fieldsOf(asked.body);
    const found = Object.values(calendars).find(
      (each) => each.entry.id === fields.id
    );
    return found === undefined ? notFound : ok(found.entry);
  }
  if (id === undefined) {
    return ok({
      items: Object.values(calendars)
        .map((each) => each.entry)
        .filter(
          (entry) => asked.query?.showHidden === "true" || entry.hidden !== true
        ),
      kind: "calendar#calendarList",
    });
  }
  const found = calendarOf(asked.account, id);
  if (found === undefined) {
    return notFound;
  }
  if (asked.method === "PATCH") {
    Object.assign(found.entry, fieldsOf(asked.body));
  }
  if (asked.method === "DELETE") {
    found.entry.hidden = true;
    found.entry.selected = false;
    return empty;
  }
  return ok(found.entry);
};

const calendars = (asked: Asked, id?: string, action?: string): Answer => {
  const mine = state[asked.account]?.calendars;
  if (mine === undefined) {
    return notFound;
  }
  if (id === undefined) {
    const fields = fieldsOf(asked.body);
    const newId = `c${Object.keys(mine).length + 1}@example.org`;
    const made: Calendar = {
      acl: [],
      entry: {
        accessRole: "owner",
        id: newId,
        selected: true,
        summary: text(fields.summary),
        timeZone: text(fields.timeZone) ?? "UTC",
      },
      events: [],
      info: {
        dataOwner: `${asked.account}@example.com`,
        id: newId,
        summary: text(fields.summary) ?? newId,
        timeZone: text(fields.timeZone) ?? "UTC",
      },
    };
    mine[newId] = made;
    return ok(made.info);
  }
  const found = calendarOf(asked.account, id);
  if (found === undefined) {
    return notFound;
  }
  if (action === "clear") {
    found.events = [];
    return empty;
  }
  if (action === "transferOwnership") {
    return asked.query?.useAdminAccess === "true"
      ? empty
      : {
          body: { error: { code: 403, message: "Admin access required." } },
          status: 403,
        };
  }
  if (action === "acl") {
    return acl(found, asked);
  }
  if (asked.method === "PATCH") {
    Object.assign(found.info, withLabelIds(fieldsOf(asked.body)));
  }
  if (asked.method === "DELETE") {
    if (found.entry.primary === true) {
      return {
        body: {
          error: { code: 400, message: "Cannot delete primary calendar." },
        },
        status: 400,
      };
    }
    const { [found.entry.id]: _gone, ...kept } = mine;
    state[asked.account] = {
      ...state[asked.account],
      calendars: kept,
      settings: state[asked.account]?.settings ?? [],
    };
    return empty;
  }
  return ok(found.info);
};

const acl = (calendar: Calendar, asked: Asked): Answer => {
  const parts = asked.path.split("/");
  const ruleId =
    parts[6] === undefined ? undefined : decodeURIComponent(parts[6]);
  if (ruleId === undefined && asked.method === "POST") {
    const fields = Schema.decodeUnknownSync(
      Schema.Struct({
        role: Schema.String,
        scope: Schema.Struct({
          type: Schema.String,
          value: Schema.optionalKey(Schema.String),
        }),
      })
    )(asked.body);
    const rule = {
      ...fields,
      id:
        fields.scope.value === undefined
          ? "default"
          : `${fields.scope.type}:${fields.scope.value}`,
    };
    calendar.acl.push(rule);
    return ok(rule);
  }
  if (ruleId === undefined) {
    return ok({ items: calendar.acl, kind: "calendar#acl" });
  }
  const rule = calendar.acl.find((each) => each.id === ruleId);
  if (rule === undefined) {
    return notFound;
  }
  if (asked.method === "PATCH") {
    rule.role = text(fieldsOf(asked.body).role) ?? rule.role;
  }
  if (asked.method === "DELETE") {
    calendar.acl = calendar.acl.filter((each) => each !== rule);
    return empty;
  }
  return ok(rule);
};

// https://developers.google.com/workspace/calendar/api/v3/reference/colors#resource
const colors = ok({
  calendar: {
    "1": { background: "#ac725e", foreground: "#1d1d1d" },
    "2": { background: "#d06b64", foreground: "#1d1d1d" },
  },
  event: { "1": { background: "#a4bdfc", foreground: "#1d1d1d" } },
  kind: "calendar#colors",
  updated: "2012-02-14T00:00:00.000Z",
});

const settings = (asked: Asked, id?: string): Answer => {
  const all = state[asked.account]?.settings ?? [];
  if (id === undefined) {
    return ok({
      items: all.map((each) => ({ ...each, kind: "calendar#setting" })),
      kind: "calendar#settings",
    });
  }
  const found = all.find((each) => each.id === id);
  return found === undefined
    ? notFound
    : ok({ ...found, kind: "calendar#setting" });
};

const route = (asked: Asked): Answer => {
  // /calendar/v3/<where>/<a>/<b>/<c>/<d>
  const parts = asked.path.split("/").map((part) => decodeURIComponent(part));
  const [where, a, b, c, d] = parts.slice(3);
  if (where === "users" && b === "calendarList") {
    return calendarList(asked, c);
  }
  if (where === "users" && b === "settings") {
    return settings(asked, c);
  }
  if (where === "colors") {
    return colors;
  }
  if (where === "freeBusy") {
    return freeBusy(asked);
  }
  if (where === "calendars" && b === "events" && a !== undefined) {
    return events(asked, a, parts.slice(6));
  }
  if (where === "calendars") {
    return calendars(asked, a, b ?? d);
  }
  return {
    body: {
      error: {
        code: 404,
        message: `The fake has no route for ${asked.method} ${asked.path}.`,
      },
    },
    status: 404,
  };
};

const fake: Fake = { answer: route, service: "google-calendar" };

export default fake;
