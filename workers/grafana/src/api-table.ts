// The writes grafana::api::send sends, each with what the person approving it reads: an allow list,
// so a write Grafana adds, or one whose effect nobody here has read up, does not go out. An entry
// names every field it takes, and its line shows each one given. Rights, users, teams, service
// accounts, data sources, plugins, shared dashboards and snapshots, settings and credentials are no
// entries; nor is what one line cannot show whole: a dashboard's JSON, a folder with all that is in
// it, the tree of notification policies. From Grafana's HTTP API as it describes itself
// (https://github.com/grafana/grafana/blob/main/public/api-merged.json). Data, and pure.
import { Option, Schema } from "effect";
import * as Predicate from "effect/Predicate";

import { listShown } from "./lists.ts";
import { addressSaid, quoted, whole } from "./words.ts";

type Json = typeof Schema.Json.Type;
/** The fields of a write, by name. */
export type Fields = Readonly<Record<string, Json>>;

/** What a field holds: whether a value is one, and how the person reads it. */
export interface Kind {
  readonly is: (value: Json) => boolean;
  /** How one item of its list reads, where that is not as any other list has it. */
  readonly item?: (item: Json, most: number) => string;
  readonly shown: (value: Json, most: number) => string;
  readonly takes: string;
}

const isText = Schema.is(Schema.NonEmptyString);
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
  shown: (list) => listShown(list),
  takes: "a list of texts",
};
const isAddresses = Schema.is(
  Schema.Array(
    Schema.String.check(Schema.isPattern(/^[^\s@;,]+@[^\s@;,]+$/u))
  ).check(Schema.isMinLength(1))
);
const mailAddress = (item: Json, most: number) =>
  addressSaid(plain(item), most);
const addresses: Kind = {
  is: isAddresses,
  item: mailAddress,
  shown: (list, most) => listShown(list, (item) => mailAddress(item, most)),
  takes: "a list of email addresses",
};
/** The last moment a date can hold, in epoch milliseconds. */
const LAST = 8_640_000_000_000_000;
const moment: Kind = {
  // Grafana takes 0 for none, and keeps the time there was.
  is: Schema.is(
    Schema.Int.check(Schema.isBetween({ maximum: LAST, minimum: 1 }))
  ),
  shown: (value) =>
    Predicate.isNumber(value) ? new Date(value).toISOString() : "",
  takes: "a time in epoch milliseconds, above 0",
};
const intervals: Kind = {
  is: Schema.is(
    Schema.Array(Schema.Record(Schema.String, Schema.Json)).check(
      Schema.isMinLength(1)
    )
  ),
  shown: (list) => listShown(list),
  takes: "a list of time intervals as Grafana writes them",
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
  /** For what `by` alone does not say: its name in the answer, undefined when Grafana does not tell. */
  readonly from?: (answer: Json) => string | undefined;
  /** What the person reads for `none`. */
  readonly none?: string;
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
  /** What is lost with a field of the call, said right after it. */
  readonly loses?: Readonly<Record<string, string>>;
  readonly method: "DELETE" | "PATCH" | "POST" | "PUT";
  readonly named: readonly Named[];
  readonly path: string;
  readonly required: readonly string[];
  /** Two fields that go together, and what helps when one is given alone. */
  readonly together?: readonly [string, string, string];
  /** What it does, `{now:<thing>}` and the path's own placeholders filled in. */
  readonly says: string;
}

const same = (fields: Fields): Json => fields;
const GONE = "It is gone for good, for everyone";

const folder = (id: string, thing: string): Named => ({
  by: "title",
  id,
  path: `/api/folders/{${id}}`,
  thing,
});
const NONE = "none";
const Parented = Schema.Struct({
  parentUid: Schema.optionalKey(Schema.String),
  parents: Schema.optionalKey(
    Schema.NullOr(
      Schema.Array(Schema.Struct({ title: Schema.String, uid: Schema.String }))
    )
  ),
});
const isParented = Schema.is(Parented);
/**
 * The folder a folder is in: the last of its parents, which Grafana gives from the top down. It leaves
 * one out that it cannot read, so the last has to be the one the folder names.
 */
const PARENT: Named = {
  ...folder("folder_uid", "old parent"),
  by: "parents, the last one's title, or none",
  from: (answer) => {
    if (!isParented(answer)) {
      return;
    }
    const parent = answer.parents?.at(-1);
    const uidOf = answer.parentUid ?? "";
    if (uidOf !== (parent?.uid ?? "")) {
      return;
    }
    const title = parent?.title ?? NONE;
    return parent !== undefined && title === NONE ? "none (a folder)" : title;
  },
  none: "no folder",
};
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
    brief:
      "Everyone sees it; policies and silences for its old title NO LONGER match",
    // Without a version Grafana takes a change only with overwrite. A description left out stays.
    body: (fields) => ({ ...fields, overwrite: true }),
    effect:
      "Everyone sees that. Its alerts carry the new title: notification policies and silences that match the old one NO LONGER do",
    fields: { description: text, title: name },
    // Grafana's answers leave the old one out, so it cannot be handed back either.
    loses: { description: "its old one is not kept" },
    method: "PUT",
    named: [folder("folder_uid", "folder")],
    path: "/api/folders/{folder_uid}",
    required: ["title"],
    says: "Change the folder {now:folder}",
  },
  {
    before: "/api/folders/{folder_uid}",
    body: same,
    brief:
      "Who can see and change it changes too; policies and silences for its place may not match",
    effect:
      "Who can see and change all in it changes with that, and policies or silences that match its place may not match its alerts",
    fields: { parentUid: uid },
    method: "POST",
    named: [
      folder("folder_uid", "folder"),
      PARENT,
      folder("parentUid", "new parent"),
    ],
    path: "/api/folders/{folder_uid}/move",
    required: ["parentUid"],
    says: "Move the folder {now:folder} from {now:old parent} into the folder {now:new parent}",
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
    // Grafana keeps a moment as a range from itself to itself: one end alone would make it a range.
    together: ["time", "timeEnd", "give both, the same twice for a moment"],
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
    effect: "While isPaused is true NOBODY hears this alarm",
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
    effect: "They are mailed the alarms that notification policies send to it",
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
    effect: "Anyone left out hears its alarms NO LONGER",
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
    effect:
      "Policies can then use it to hold alarms back at those times, or to send them ONLY then",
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
    effect:
      "Policies that mute by it: NOBODY hears their alarms then. Policies active by it: alarms go out ONLY then",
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
