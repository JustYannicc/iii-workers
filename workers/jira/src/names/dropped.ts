// What a call takes away by a new list. Jira puts the list a call gives for a field in the place of
// the one there is, so a label, a component or a person left out of it is gone from the issue, and
// the person has to read that. `update` with `add` and `remove` names the single values instead.
import { several, shownId, textsAt, valueAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Predicate, Schema } from "effect";

import { orNone } from "../before.ts";
import { service } from "../service.ts";
import { isList, isRecord } from "../shows/parts.ts";
import { API } from "../site.ts";
import { all, idAt, issueOf, known, text } from "./reads.ts";
import type { Fails, Needs, Reads, Site } from "./reads.ts";

type Value = Schema.Json | undefined;

/** Jira's own fields that hold one value: emptying one is an ordinary change. */
const SINGLE = new Set([
  "assignee",
  "description",
  "duedate",
  "environment",
  "parent",
  "priority",
  "reporter",
  "resolution",
  "security",
  "summary",
  "timetracking",
]);

/** A field whose list a call replaces, and what it holds from then on. */
interface Replaced {
  readonly field: string;
  readonly next: readonly Schema.Json[];
}

const listOf = (value: Value): readonly Schema.Json[] =>
  isList(value) ? value : [];

/** Those of `fields` given a list, or emptied and maybe holding one now. */
const inFields = (fields: Value): readonly Replaced[] =>
  Object.entries(isRecord(fields) ? fields : {}).flatMap(([field, value]) =>
    isList(value) || (value === null && !SINGLE.has(field))
      ? [{ field, next: listOf(value) }]
      : []
  );
/** The same by `update`: a `set` replaces; `add` and `remove` say themselves what they do. */
const inUpdate = (update: Value): readonly Replaced[] =>
  Object.entries(isRecord(update) ? update : {}).flatMap(([field, changes]) => {
    const each = listOf(changes);
    const isSet = each.some((change) => {
      const next = valueAt(change, "set");
      return isList(next) || (next === null && !SINGLE.has(field));
    });
    const next = each.flatMap((change) => {
      const added = valueAt(change, "add");
      return [
        ...listOf(valueAt(change, "set")),
        ...(added === undefined ? [] : [added]),
      ];
    });
    return isSet ? [{ field, next }] : [];
  });

/** Every list a call replaces on its issue, by the inputs of both kinds of function. */
const replacedIn = (given: Given): readonly Replaced[] => [
  ...inFields({
    ...(valueAt(given, "labels") !== undefined && {
      labels: valueAt(given, "labels") ?? null,
    }),
  }),
  ...inFields(valueAt(given, "fields")),
  ...inFields(valueAt(given, "body", "fields")),
  ...inUpdate(valueAt(given, "body", "update")),
];

/** The words Jira tells one value of a list by, as a call gives it and as Jira answers it. */
const WORDS = ["accountId", "name", "value", "key"] as const;
const wordsOf = (value: Schema.Json): readonly string[] =>
  Predicate.isString(value) || Predicate.isNumber(value)
    ? [String(value)]
    : WORDS.flatMap((word) => {
        const held = valueAt(value, word);
        return Predicate.isString(held) ? [held] : [];
      });

/** What the line calls one value: a person by their name and the end of their id. */
const called = (value: Schema.Json) => {
  const person = valueAt(value, "accountId");
  const name = valueAt(value, "displayName");
  if (Predicate.isString(person)) {
    return Predicate.isString(name)
      ? `${name} (id ${shownId(person)})`
      : undefined;
  }
  return wordsOf(value)[0];
};

const CUSTOM = /^customfield_(?<id>\d+)$/u;
const customNames = (at: Site, fields: readonly string[]) =>
  fields.some((field) => CUSTOM.test(field))
    ? at
        .send({ method: "GET", path: `${API}/field` })
        .pipe(service.as(Schema.Array(Schema.Struct({ id: text, name: text }))))
    : Effect.succeed([]);

const NONE = "an empty list when nothing goes";
const NOT_SAID = (what: string) => `names.dropped has to say ${what}: ${NONE}`;

const dropped = (
  description: string,
  replaces: (given: Given) => boolean,
  read: Reads["read"]
): Reads => ({
  ...several<Site, Fails, Needs>({ description, of: [], read }),
  needs: (given) => (replaces(given) ? undefined : 0),
});

/** The values an issue has now in a field whose list the call replaces, and no longer has then. */
export const valuesDropped = dropped(
  `Each value the issue has now, in a field the call gives a new list or empties, that the new one leaves out: the field, then the value, as in: labels: roof, or for a custom field: Colour (id 10023): Red, or for a person: Reviewers (id 10040): Ada Lovelace (id …7d4ef5), with the last six characters of the account id (jira::api::get-issue). ${NONE}; left out when the call replaces no list. jira::api::edit-issue and jira::api::do-transition need none for body.update with add and remove, which change single values.`,
  (given) => replacedIn(given).length > 0,
  (given, at) =>
    Effect.gen(function* readsDropped() {
      const replaced = replacedIn(given);
      const fields = replaced.map(({ field }) => field);
      const names = yield* customNames(at, fields);
      const { fields: now } = yield* at
        .send({
          method: "GET",
          params: { issue: issueOf(given) },
          path: `${API}/issue/{issue}`,
          query: { fields: [...new Set(fields)].join(",") },
        })
        .pipe(
          service.as(
            Schema.Struct({ fields: Schema.Record(Schema.String, Schema.Json) })
          )
        );
      return all(
        replaced.flatMap(({ field, next }) => {
          const { [field]: held } = now;
          if (held === undefined) {
            // Jira says nothing of it: what would go is not known.
            return [undefined];
          }
          const { id } = CUSTOM.exec(field)?.groups ?? {};
          const name = known(names.find((each) => each.id === field)?.name);
          const custom =
            name === undefined || id === undefined
              ? undefined
              : `${name} (id ${id})`;
          const label = id === undefined ? field : custom;
          const kept = new Set(next.flatMap(wordsOf));
          return listOf(held)
            .filter((value) => !wordsOf(value).some((word) => kept.has(word)))
            .map((value) => {
              const said = called(value);
              return label === undefined || said === undefined
                ? undefined
                : `${label}: ${said}`;
            });
        })
      );
    })
);
/** Refuses, before anyone is asked, a call that replaces a list and does not say what goes. */
export const unsaidValues = (given: Given) => {
  const [first] = replacedIn(given);
  return first === undefined || valueAt(given, "names", "dropped") !== undefined
    ? undefined
    : `${NOT_SAID(`which values of ${first.field} go, since the new list replaces what the issue has`)}. jira::api::edit-issue adds or removes single ones by body.update`;
};

const Column = Schema.Struct({ label: text, value: text });
/** The columns a filter shows now and no longer shows then; one that had none of its own loses none. */
export const columnsDropped = dropped(
  `Each column the filter shows now that the new list leaves out, by its label (jira::api::get-columns), a custom one with its id, as in: Points (id 10024). ${NONE}.`,
  () => true,
  (given, at) =>
    orNone(
      at
        .send({
          method: "GET",
          params: { filter: idAt(given, "id") },
          path: `${API}/filter/{filter}/columns`,
        })
        .pipe(service.as(Schema.Array(Column)))
    ).pipe(
      Effect.map((now) => {
        const next = textsAt(given, "body", "columns");
        return all(
          (now ?? [])
            .filter(({ value }) => !next.includes(value ?? ""))
            .map(({ label, value }) => {
              const { id } = CUSTOM.exec(value ?? "")?.groups ?? {};
              const said = known(label);
              return id === undefined || said === undefined
                ? said
                : `${said} (id ${id})`;
            })
        );
      })
    )
);
export const unsaidColumns = (given: Given) =>
  valueAt(given, "names", "dropped") === undefined
    ? NOT_SAID("which columns go, since the new list replaces them all")
    : undefined;
