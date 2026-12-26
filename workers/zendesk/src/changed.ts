// How a change is worded, in the line a person approves and in a macro's preview, which
// zendesk::macros::apply takes back as it is. Each wording is written once, as a form with gaps: what it
// says and the pattern of all it can say both come from that. Pure.
import { Option, Schema } from "effect";

import { whole } from "./words.ts";

const GAP = /\{(?<gap>\w+)\}/gu;

const wording = <G extends string>(
  form: string,
  gaps: Readonly<Record<G, string>>
) => ({
  pattern: form
    .replaceAll(/[()]/gu, String.raw`\$&`)
    .replaceAll(GAP, (_, gap: G) => `(?:${gaps[gap]})`),
  says: (filled: Readonly<Record<G, string>>) =>
    form.replaceAll(GAP, (_, gap: G) => filled[gap]),
});

// What a gap takes. A text stands in quotes, as `whole` writes it.
const TEXT = String.raw`"(?:[^"\\]|\\.)*"`;
const TEXTS = `${TEXT}(?:, ${TEXT})*`;
const NUMBER = String.raw`\d+`;
/** A value, or one that is no plain value as JSON. */
const VALUE = String.raw`nothing|(?:${TEXT}|e[+-]|false|null|true|[\s,:[\]{}\d.-])+`;

const listed = (texts: readonly string[]) => texts.map(whole).join(", ");

const WHAT = { texts: TEXTS, what: "tags |" };
const ADDED = wording("add {what}{texts}", WHAT);
const TAKEN = wording("take off {what}{texts}", WHAT);
const BOTH = wording("{added}, {taken}", {
  added: ADDED.pattern,
  taken: TAKEN.pattern,
});
const INSTEAD = wording("{value} in place of {texts}", {
  texts: TEXTS,
  value: VALUE,
});
const SAME = wording("as it is", {});

/** What a list taking another's place adds and takes off: `add tags "vip"`, `take off tags "new"`. */
export const moves = (
  what: "" | "tags ",
  had: readonly string[],
  then: readonly string[]
) => {
  const added = then.filter((one) => !had.includes(one));
  const gone = had.filter((one) => !then.includes(one));
  return [
    ...(added.length === 0 ? [] : [ADDED.says({ texts: listed(added), what })]),
    ...(gone.length === 0 ? [] : [TAKEN.says({ texts: listed(gone), what })]),
  ];
};

/**
 * What a field that held several values is set to: what that adds and takes off, or, for a value that is
 * no list, what goes for it.
 */
export const inPlaceOf = (
  had: readonly string[],
  then: readonly string[] | null | undefined,
  value: string
) => {
  if (then === undefined) {
    return INSTEAD.says({ texts: listed(had), value });
  }
  const [one, other] = moves("", had, then ?? []);
  if (one === undefined) {
    return SAME.says({});
  }
  return other === undefined ? one : BOTH.says({ added: one, taken: other });
};

/** What a macro can change on a ticket, as Zendesk shows the ticket after it. */
export const CHANGEABLE = [
  "assignee_id",
  "brand_id",
  "collaborator_ids",
  "custom_fields",
  "custom_status_id",
  "due_at",
  // Who the macro copies in (CCs).
  "email_cc_ids",
  // Zendesk's other name for custom_fields, which its examples of applied macros use.
  "fields",
  "follower_ids",
  "group_id",
  "priority",
  "status",
  "subject",
  "tags",
  "ticket_form_id",
  "type",
] as const;
export type Changeable = (typeof CHANGEABLE)[number];

const KINDS = ["assignee", "brand", "custom status", "form", "group"] as const;
const ROLES = ["copied in", "followers"] as const;
export type Role = (typeof ROLES)[number];
const spaced = (key: string) => key.replaceAll("_", " ");

const FIELD = wording("{title} ({id}) {told}", {
  id: NUMBER,
  title: TEXT,
  told: [ADDED, TAKEN, BOTH, INSTEAD, SAME, { pattern: VALUE }]
    .map(({ pattern }) => pattern)
    .join("|"),
});
const PEOPLE = wording("{role} {people}", {
  people: `nobody|${TEXTS}`,
  role: ROLES.join("|"),
});
const FEWER = wording("{people} and no longer {gone}", {
  gone: TEXTS,
  people: PEOPLE.pattern,
});
const NAMED = wording("{kind} {name}{id}", {
  id: String.raw` \(${NUMBER}\)|`,
  kind: KINDS.join("|"),
  name: TEXT,
});
const PLAIN = wording("{key} {value}", {
  key: CHANGEABLE.map(spaced).join("|"),
  value: VALUE,
});

export const fieldTo = (title: string, id: number, told: string) =>
  FIELD.says({ id: `${id}`, title: whole(title), told });

export const peopleTo = (
  role: Role,
  then: readonly string[],
  gone: readonly string[]
) => {
  const people = PEOPLE.says({
    people: then.length === 0 ? "nobody" : listed(then),
    role,
  });
  return gone.length === 0
    ? people
    : FEWER.says({ gone: listed(gone), people });
};

/** What is set to one that has a name, and its number where that helps to find it. */
export const namedTo = (
  kind: (typeof KINDS)[number],
  name: string,
  id?: number
) =>
  NAMED.says({
    id: id === undefined ? "" : ` (${id})`,
    kind,
    name: whole(name),
  });

export const plainTo = (key: Changeable, value: string) =>
  PLAIN.says({ key: spaced(key), value });

const ALL = new RegExp(
  `^(?:${[ADDED, TAKEN, FIELD, PEOPLE, FEWER, NAMED, PLAIN]
    .map(({ pattern }) => pattern)
    .join("|")})$`,
  "u"
);

const OF_PEOPLE = new RegExp(`^(?:assignee|${ROLES.join("|")}) `, "u");
const QUOTED = new RegExp(TEXT, "gu");
const readQuoted = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.String)
);

/** A change as the line has it: each person in it as `says` says them, all else in its own words. */
export const sayingPeople = (
  change: string,
  says: (person: string) => string
) =>
  OF_PEOPLE.test(change)
    ? change.replaceAll(QUOTED, (text) =>
        readQuoted(text).pipe(
          Option.match({ onNone: () => text, onSome: says })
        )
      )
    : change;

/** Whether a change is in the preview's own words: nobody else's stand in the line without quotes. */
export const isWorded = (change: string) => ALL.test(change);
