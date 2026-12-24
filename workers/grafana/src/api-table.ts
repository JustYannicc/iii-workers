// The writes grafana::api::send sends, each with what the person approving it reads: an allow list,
// so a write Grafana adds, or one whose effect nobody here has read up, does not go out. An entry
// names every field it takes, and its line shows each one given. Rights, users, teams, service
// accounts, data sources, plugins, shared dashboards and snapshots, settings and credentials are no
// entries; nor is what one line cannot show whole: a dashboard's JSON, a folder with all that is in
// it, the tree of notification policies. From Grafana's HTTP API as it describes itself
// (https://github.com/grafana/grafana/blob/main/public/api-merged.json). Data, and pure.
import { Option, Schema } from "effect";
import * as Predicate from "effect/Predicate";

import { quoted, whole, wholeJson } from "./words.ts";

type Json = typeof Schema.Json.Type;
/** The fields of a write, by name. */
export type Fields = Readonly<Record<string, Json>>;

/** What a field holds: whether a value is one, and how the person reads it. */
export interface Kind {
  readonly is: (value: Json) => boolean;
  readonly shown: (value: Json, most: number) => string;
  readonly takes: string;
}

const isText = Schema.is(Schema.NonEmptyString);
const isFields = Schema.is(Schema.Record(Schema.String, Schema.Json));
/** A value as text: a text as it is, anything else as JSON writes it. */
export const plain = (value: Json) =>
  isText(value) ? value : JSON.stringify(value);

const text: Kind = {
  is: isText,
  shown: (value, most) => quoted(plain(value), most),
  takes: "a text",
};
const name: Kind = {
  is: isText,
  shown: (value) => whole(plain(value)),
  takes: "a name",
};
const uid: Kind = {
  // Said beside its name without quotes.
  is: Schema.is(
    Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,40}$/u))
  ),
  shown: plain,
  takes: "a uid",
};
const flag: Kind = {
  is: Schema.is(Schema.Boolean),
  shown: plain,
  takes: "true or false",
};
const count: Kind = {
  is: Schema.is(Schema.Int.check(Schema.isGreaterThan(0))),
  shown: plain,
  takes: "a whole number above 0",
};
const isNames = Schema.is(Schema.Array(Schema.NonEmptyString));
const names: Kind = {
  is: isNames,
  shown: (value) =>
    isNames(value) && value.length > 0 ? value.map(whole).join(", ") : "none",
  takes: "a list of texts",
};
const isAddresses = Schema.is(
  Schema.Array(
    Schema.String.check(Schema.isPattern(/^[^\s@;,]+@[^\s@;,]+$/u))
  ).check(Schema.isMinLength(1))
);
const addresses: Kind = {
  is: isAddresses,
  shown: (value) => (isAddresses(value) ? value.map(whole).join(", ") : ""),
  takes: "a list of email addresses",
};
/** The last moment a date can hold, in epoch milliseconds. */
const LAST = 8_640_000_000_000_000;
const moment: Kind = {
  is: Schema.is(
    Schema.Int.check(Schema.isBetween({ maximum: LAST, minimum: 0 }))
  ),
  shown: (value) =>
    Predicate.isNumber(value) ? new Date(value).toISOString() : "",
  takes: "a time in epoch milliseconds",
};
const intervals: Kind = {
  is: Schema.is(
    Schema.Array(Schema.Record(Schema.String, Schema.Json)).check(
      Schema.isMinLength(1)
    )
  ),
  shown: wholeJson,
  takes: "a list of time intervals as Grafana writes them",
};

/** JSON with the keys of every object in one order, so that what is the same reads the same. */
const inOrder = (value: Json): string => {
  if (Array.isArray(value)) {
    return `[${value.map(inOrder).join(",")}]`;
  }
  const fields = isFields(value) ? Object.entries(value) : undefined;
  return fields === undefined
    ? JSON.stringify(value)
    : `{${fields
        .toSorted(([one], [other]) => (one < other ? -1 : 1))
        .map(([key, held]) => `${JSON.stringify(key)}:${inOrder(held)}`)
        .join(",")}}`;
};
const readJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Json))
);

/**
 * The items of a list as `now` gives it: JSON, or addresses as Grafana keeps them, in one text. Undefined
 * for a text that is neither.
 */
export const itemsIn = (said: string): readonly Json[] | undefined => {
  const list = Option.getOrUndefined(readJson(said));
  if (list !== undefined) {
    return list;
  }
  const parts = said
    .split(/[;,\n]/u)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  return parts.length > 0 && parts.every((part) => part.includes("@"))
    ? parts
    : undefined;
};

/** What of a list, as `now` gives it, is not in the one that takes its place, each as the person reads it. */
export const goneFrom = (said: string, then: Json) => {
  const stays = new Set(Array.isArray(then) ? then.map(inOrder) : []);
  return (itemsIn(said) ?? [])
    .filter((one) => !stays.has(inOrder(one)))
    .map((one) => (isText(one) ? whole(one) : wholeJson(one)));
};

/** Whether `now` says a list as Grafana has it, which writes an empty one as null too. */
export const isListed = (said: string, there: Json) => {
  const held = isText(there) ? itemsIn(there) : (there ?? []);
  return inOrder([...(itemsIn(said) ?? [said])]) === inOrder(held ?? null);
};

/** Something named only by its id: what it is called now, and where Grafana says so. */
export interface Named {
  /** The field of its answer that is the name, dotted for one inside another. */
  readonly by: string;
  /** The placeholder or field that holds its id; one left out names nothing. */
  readonly id: string;
  /** What the answer keeps it under; a list is looked through for its uid. */
  readonly in?: string;
  /** The path that answers it, in the entry's placeholders or the names of its fields. */
  readonly path: string;
  /** What `now` calls it. */
  readonly thing: string;
  /** For a list: the field whose list takes its place. It is asked for, and told, only with that. */
  readonly replacedBy?: string;
}

export interface Entry {
  /** The path that answers what is changed or deleted, handed back as `before`. */
  readonly before?: string;
  /** The request's body, from the fields given and what is there now; none when left out. */
  readonly body?: (fields: Fields, before: Fields | undefined) => Json;
  /** What follows, for the person. */
  readonly effect: string;
  /** The same in fewer words, for a line that has no room for all of it. */
  readonly brief?: string;
  readonly fields: Readonly<Record<string, Kind>>;
  readonly method: "DELETE" | "PATCH" | "POST" | "PUT";
  readonly named: readonly Named[];
  readonly path: string;
  readonly required: readonly string[];
  /** What it does, `{now:<thing>}` and the path's own placeholders filled in. */
  readonly says: string;
}

const same = (fields: Fields): Json => fields;
const GONE = "It is gone for good, for everyone";
const LOCKS = "Grafana then locks it on its pages";

const folder = (id: string, thing: string): Named => ({
  by: "title",
  id,
  path: `/api/folders/{${id}}`,
  thing,
});
const DASHBOARD: Named = {
  by: "title",
  id: "uid",
  in: "dashboard",
  path: "/api/dashboards/uid/{uid}",
  thing: "dashboard",
};
const ANNOTATION: Named = {
  by: "text",
  id: "annotation_id",
  path: "/api/annotations/{annotation_id}",
  thing: "annotation",
};
const POINTS = "/api/v1/provisioning/contact-points";
const POINT: Named = {
  by: "name",
  id: "uid",
  path: POINTS,
  thing: "contact point",
};
const RULE = "/api/v1/provisioning/alert-rules/{uid}";
const ALERT: Named = {
  by: "title",
  id: "uid",
  path: RULE,
  thing: "alert rule",
};
const TIMING = "/api/v1/provisioning/mute-timings/{name}";

const fieldsIn = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Json)
);

/**
 * A contact point that mails people: the one kind with no secret in its settings. One that is there
 * keeps all the call does not name, since Grafana takes it whole.
 */
const mails = (
  { addresses: to, ...rest }: Fields,
  before: Fields = {}
): Json => ({
  ...before,
  ...rest,
  settings: {
    ...Option.getOrElse(fieldsIn(before.settings), () => ({})),
    addresses: isAddresses(to) ? to.join(";") : "",
  },
  type: "email",
});

export const TABLE: readonly Entry[] = [
  {
    body: same,
    effect: "Everyone who sees where it goes sees it",
    fields: { description: text, parentUid: uid, title: name },
    method: "POST",
    named: [folder("parentUid", "parent folder")],
    path: "/api/folders",
    required: ["title"],
    says: "Add a folder",
  },
  {
    before: "/api/folders/{folder_uid}",
    // Without a version Grafana takes a change only with overwrite. A description left out stays.
    body: (fields) => ({ ...fields, overwrite: true }),
    effect:
      "Everyone sees that. Its alerts carry the new title: notification policies and silences that match the old one NO LONGER do",
    fields: { description: text, title: name },
    method: "PUT",
    named: [folder("folder_uid", "folder")],
    path: "/api/folders/{folder_uid}",
    required: ["title"],
    says: "Change the folder {now:folder}",
  },
  {
    body: same,
    effect:
      "Who can see and change all in it changes with that, and policies or silences that match its place may not match its alerts",
    fields: { parentUid: uid },
    method: "POST",
    named: [folder("folder_uid", "folder"), folder("parentUid", "new parent")],
    path: "/api/folders/{folder_uid}/move",
    required: ["parentUid"],
    says: "Move the folder {now:folder} into the folder {now:new parent}",
  },
  {
    before: "/api/dashboards/uid/{uid}",
    effect:
      "Everyone loses it, with its versions, notes and permissions; this Grafana may not be able to bring it back",
    fields: {},
    method: "DELETE",
    named: [DASHBOARD],
    path: "/api/dashboards/uid/{uid}",
    required: [],
    says: "Delete the dashboard {now:dashboard}",
  },
  {
    before: "/api/dashboards/uid/{uid}",
    body: same,
    effect: "It changes for everyone who sees it",
    fields: { version: count },
    method: "POST",
    named: [DASHBOARD],
    path: "/api/dashboards/uid/{uid}/restore",
    required: ["version"],
    says: "Take the dashboard {now:dashboard} back to an older version, over every change since",
  },
  {
    before: "/api/annotations/{annotation_id}",
    body: same,
    effect: "Everyone who sees the graphs reads it",
    fields: { tags: names, text, time: moment, timeEnd: moment },
    method: "PATCH",
    named: [
      ANNOTATION,
      { ...ANNOTATION, by: "tags", replacedBy: "tags", thing: "its tags" },
    ],
    path: "/api/annotations/{annotation_id}",
    required: [],
    says: "Change the annotation {now:annotation}",
  },
  {
    before: "/api/annotations/{annotation_id}",
    effect: GONE,
    fields: {},
    method: "DELETE",
    named: [ANNOTATION],
    path: "/api/annotations/{annotation_id}",
    required: [],
    says: "Delete the annotation {now:annotation}",
  },
  {
    before: "/api/library-elements/{uid}",
    effect: GONE,
    fields: {},
    method: "DELETE",
    named: [
      {
        by: "name",
        id: "uid",
        in: "result",
        path: "/api/library-elements/{uid}",
        thing: "library panel",
      },
    ],
    path: "/api/library-elements/{uid}",
    required: [],
    says: "Delete the library panel {now:library panel}",
  },
  {
    before: "/api/playlists/{uid}",
    effect: GONE,
    fields: {},
    method: "DELETE",
    named: [
      {
        by: "name",
        id: "uid",
        path: "/api/playlists/{uid}",
        thing: "playlist",
      },
    ],
    path: "/api/playlists/{uid}",
    required: [],
    says: "Delete the playlist {now:playlist}",
  },
  {
    before: "/api/org/preferences",
    body: same,
    effect:
      "It changes for everyone in the organisation who chose nothing else",
    fields: { theme: name, timezone: name, weekStart: name },
    method: "PATCH",
    named: [],
    path: "/api/org/preferences",
    required: [],
    says: "Change the organisation's preferences",
  },
  {
    before: RULE,
    // Grafana takes the whole rule: all of it goes back as it is, but for this.
    body: (fields, before) => ({ ...before, ...fields }),
    effect: `While isPaused is true NOBODY hears this alarm. ${LOCKS}`,
    fields: { isPaused: flag },
    method: "PUT",
    named: [ALERT],
    path: RULE,
    required: ["isPaused"],
    says: "Pause the alert rule {now:alert rule}, or let it run",
  },
  {
    before: RULE,
    effect: "NOBODY hears this alarm any more. It is gone for good",
    fields: {},
    method: "DELETE",
    named: [ALERT],
    path: RULE,
    required: [],
    says: "Delete the alert rule {now:alert rule}",
  },
  {
    body: mails,
    effect: `They are mailed the alarms that notification policies send to it. ${LOCKS}`,
    fields: { addresses, disableResolveMessage: flag, name },
    method: "POST",
    named: [],
    path: POINTS,
    required: ["addresses", "name"],
    says: "Add a contact point that mails",
  },
  {
    before: POINTS,
    body: mails,
    brief: "Only its new addresses hear its alarms from now on",
    effect: `Anyone left out hears its alarms NO LONGER. ${LOCKS}`,
    // Not its name: another contact point's would move this one into it.
    fields: { addresses, disableResolveMessage: flag },
    method: "PUT",
    named: [
      POINT,
      {
        ...POINT,
        by: "settings.addresses",
        replacedBy: "addresses",
        thing: "its addresses",
      },
    ],
    path: `${POINTS}/{uid}`,
    required: ["addresses"],
    says: "Change the contact point {now:contact point} that mails",
  },
  {
    before: POINTS,
    effect:
      "Whoever hears alarms through it hears them NO LONGER. It is gone for good",
    fields: {},
    method: "DELETE",
    named: [POINT],
    path: `${POINTS}/{uid}`,
    required: [],
    says: "Delete the contact point {now:contact point}",
  },
  {
    body: same,
    effect: `Policies can then use it to hold alarms back at those times, or to send them ONLY then. ${LOCKS}`,
    fields: { name, time_intervals: intervals },
    method: "POST",
    named: [],
    path: "/api/v1/provisioning/mute-timings",
    required: ["name", "time_intervals"],
    says: "Add a mute timing",
  },
  {
    before: TIMING,
    body: (fields, before) => ({ ...before, ...fields }),
    brief: "Policies hold alarms back then, or send them ONLY then",
    effect: `Policies that mute by it: NOBODY hears their alarms then. Policies active by it: alarms go out ONLY then. ${LOCKS}`,
    fields: { time_intervals: intervals },
    method: "PUT",
    named: [
      {
        by: "time_intervals",
        id: "name",
        path: TIMING,
        replacedBy: "time_intervals",
        thing: "its time intervals",
      },
    ],
    path: TIMING,
    required: ["time_intervals"],
    says: "Replace the mute timing {name}",
  },
  {
    before: TIMING,
    effect:
      "Alarms it held back are sent, and what was sent only then may go out at any time. It is gone for good",
    fields: {},
    method: "DELETE",
    named: [],
    path: TIMING,
    required: [],
    says: "Delete the mute timing {name}",
  },
];

/** What another function of the worker does, by the path. */
export const ELSEWHERE: readonly (readonly [RegExp, string])[] = [
  [/^\/api\/annotations$/u, "grafana::annotations::create"],
  [
    /^\/api\/alertmanager\/grafana\/api\/v2\/silences?(?:\/|$)/u,
    "grafana::silences::create or ::expire",
  ],
  [/^\/api\/ds\/query$/u, "grafana::datasources::run"],
  [/^\/api\/org\/invites(?:\/|$)/u, "grafana::invites::create"],
  [
    /^\/api\/serviceaccounts\/[^/]+\/tokens$/u,
    "grafana::service-accounts::tokens::create, which waits for its route",
  ],
];
