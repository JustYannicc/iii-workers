/* oxlint-disable no-redeclare -- a schema and its type share a name. */
import { Effect, Predicate, Schema } from "effect";
import type { Action, Need } from "item-pages/format";

import { service } from "../service.ts";
import { API } from "../site.ts";
import type { siteOf } from "../site.ts";
import { need } from "./actions.ts";
import type { Input } from "./actions.ts";
// The transitions an issue can take now, each with the fields it demands, so that a page asks for a
// resolution before and not after Jira refused. A field that can't be asked for makes its move one to do
// in Jira, and says so.
// https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-issueidorkey-transitions-get
import type { Readers } from "./readers.ts";
import { readersOf, whyUnsaid } from "./readers.ts";

type At = Effect.Success<ReturnType<typeof siteOf>>;
type Choice = NonNullable<Action["choices"]>[number];

const left = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

const Field = Schema.Struct({
  allowedValues: left(Schema.Array(Schema.Json)),
  hasDefaultValue: left(Schema.Boolean),
  name: left(Schema.String),
  required: left(Schema.Boolean),
  schema: left(
    Schema.Struct({ custom: left(Schema.String), type: left(Schema.String) })
  ),
});
type Field = typeof Field.Type;

const Transitions = Schema.Struct({
  transitions: Schema.Array(
    Schema.Struct({
      fields: left(Schema.Record(Schema.String, Schema.NullOr(Field))),
      id: Schema.String,
      isAvailable: left(Schema.Boolean),
      name: Schema.String,
      to: left(Schema.Struct({ name: Schema.String })),
    })
  ),
});
type Transition = (typeof Transitions.Type)["transitions"][number];

const CUSTOM = /^customfield_\d+$/u;
/** Fields that hold a document, by their id or their kind. */
const DOCUMENTS = new Set(["description", "environment"]);
const isDocument = (id: string, { schema }: Field) =>
  DOCUMENTS.has(id) || schema?.custom?.endsWith(":textarea") === true;

/** The words of a list of values, by which Jira takes them too; undefined unless each has its own. */
const wordsOf = (values: readonly Schema.Json[], word: "name" | "value") => {
  const words = values.flatMap((one) =>
    Predicate.isObject(one) && Predicate.isString(one[word]) ? [one[word]] : []
  );
  return words.length === values.length && new Set(words).size === words.length
    ? words
    : undefined;
};

/** Kinds of fields whose one value is an object with a name: Jira's own lists. */
const NAMED = new Set(["priority", "resolution", "version", "component"]);

/** What a demanded field is asked for with; undefined for one a page has nothing for. */
const needOf = (id: string, field: Field): Need | undefined => {
  const { allowedValues, name, schema } = field;
  const type = schema?.type ?? "";
  const label = name ?? id;
  const at = `fields.${id}`;
  if (isDocument(id, field)) {
    return;
  }
  if (type === "option" || NAMED.has(type)) {
    const word = type === "option" ? "value" : "name";
    const values = wordsOf(allowedValues ?? [], word);
    return values === undefined || values.length === 0
      ? undefined
      : need(`${at}.${word}`, label, { values });
  }
  if (type === "comments-page") {
    return need("comment", label);
  }
  if (type === "number") {
    return need(at, label, { of: "number" });
  }
  if (type === "date") {
    return need(at, label, { of: "date" });
  }
  // Of people only this one: items::choices knows who can be given the issue, and nobody else.
  if (type === "user" && id === "assignee") {
    return need(`${at}.accountId`, label, { of: "person" });
  }
  return type === "string" ? need(at, label) : undefined;
};

const isEmpty = (value: Schema.Json | undefined) =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

/** Where a comment that goes with a move has only colleagues to read it, which Jira has to say. */
const isAmongColleagues = ({ isRequest }: Readers) => isRequest === false;

/** The fields these transitions demand and Jira does not fill by itself. */
const demandedBy = ({ fields }: Transition) =>
  Object.entries(fields ?? {}).flatMap(([id, field]) =>
    field?.required === true && field.hasDefaultValue !== true
      ? [{ field, id }]
      : []
  );

/** Those of these fields the issue holds nothing in: one that is filled already is not asked for. */
const emptyOf = (at: At, issue: string, ids: readonly string[]) =>
  ids.length === 0
    ? Effect.succeed(new Set<string>())
    : at
        .send({
          method: "GET",
          ...at.issue(issue),
          query: { fields: ids.join(",") },
        })
        .pipe(
          service.as(
            Schema.Struct({
              fields: Schema.Record(Schema.String, Schema.Json),
            })
          ),
          Effect.map(
            ({ fields }) => new Set(ids.filter((id) => isEmpty(fields[id])))
          )
        );

interface Of {
  readonly readers: Readers;
  readonly title: string;
}

const choiceOf = (
  transition: Transition,
  empty: ReadonlySet<string>,
  { readers: known, title }: Of
): Choice => {
  const readers = readersOf(known);
  const { id, name } = transition;
  const status = transition.to?.name ?? name;
  const demanded = demandedBy(transition).filter((one) => empty.has(one.id));
  const asked = demanded.map((one) => ({
    ...one,
    need: needOf(one.id, one.field),
  }));
  // A move can't say whether a comment is a note or a reply, so on a request it takes none.
  const needs = asked.flatMap((one) =>
    one.need === undefined ||
    (one.need.field === "comment" && !isAmongColleagues(known))
      ? []
      : [one.need]
  );
  const unasked = asked
    .filter((one) => one.need === undefined)
    .map((one) => one.field.name ?? one.id);
  const custom = asked.filter((one) => CUSTOM.test(one.id));
  const hasComment = asked.some((one) => one.need?.field === "comment");
  const names: Input = {
    issue: title,
    status,
    transition: name,
    ...(custom.length > 0 && {
      // Nothing goes: each was empty.
      dropped: [],
      fields: custom.map((one) => one.field.name ?? one.id),
    }),
    ...(hasComment &&
      isAmongColleagues(known) &&
      readers !== undefined && { seenBy: readers }),
  };
  const why =
    unasked.length > 0
      ? `Jira asks for ${unasked.join(" and ")} with it, which can't be filled in here. Move it in Jira.`
      : undefined;
  const silent =
    hasComment && !isAmongColleagues(known)
      ? `Jira asks for a comment with it. ${
          known.isRequest === true
            ? "On a service desk's request the customer would read it, and a move can't say that they should not. Move it in Jira."
            : whyUnsaid(known, "Move it in Jira.")
        }`
      : undefined;
  const blocked = why ?? silent;
  return {
    id,
    // Two can lead to one status, and one can have a name of its own.
    name:
      name.toLowerCase() === status.toLowerCase()
        ? name
        : `${name} → ${status}`,
    input: { names, to: id },
    ...(blocked !== undefined && { blocked: { why: blocked } }),
    ...(needs.length > 0 && { needs }),
  };
};

/** What Jira offers now, and which of the fields that are demanded are empty. */
interface Offered {
  readonly empty: ReadonlySet<string>;
  readonly possible: readonly Transition[];
}

/**
 * What a move takes: the fields this very transition demands, the issue holds nothing in and a page can
 * ask for, by their ids, `comment` among them. Undefined for one that is not offered now.
 */
export const takenBy = ({ empty, possible }: Offered, to: string) => {
  const transition = possible.find(({ id }) => id === to);
  return transition === undefined
    ? undefined
    : demandedBy(transition).flatMap(({ field, id }) =>
        empty.has(id) && needOf(id, field) !== undefined ? [id] : []
      );
};

/** Every move that is possible now, as the page gets it. */
export const movesIn = ({ empty, possible }: Offered, of: Of) =>
  possible.map((one) => choiceOf(one, empty, of));

/** The moves of the issue with this number: none for an account that may not move it. */
export const offeredFor = (at: At, issue: string) =>
  Effect.gen(function* readMoves() {
    const { transitions } = yield* at
      .send({
        method: "GET",
        params: { issue },
        path: `${API}/issue/{issue}/transitions`,
        query: { expand: "transitions.fields" },
      })
      .pipe(service.as(Transitions));
    const possible = transitions.filter(
      ({ isAvailable }) => isAvailable !== false
    );
    const ids = new Set(possible.flatMap(demandedBy).map((one) => one.id));
    // A comment is never one that is there already.
    const isComment = ids.delete("comment");
    const empty = yield* emptyOf(at, issue, [...ids]);
    if (isComment) {
      empty.add("comment");
    }
    return { empty, possible } satisfies Offered;
  });
