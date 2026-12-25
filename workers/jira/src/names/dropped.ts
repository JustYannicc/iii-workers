// What a call takes away by a new list, or by emptying a field. Jira puts the list a call gives for
// a field in the place of the one there is, so a label, a component or a person left out of it is
// gone from the issue, and the person has to read that. `update` with `add` and `remove` names the single values instead.
import { several, shownId, textAt, textsAt, valueAt, whole } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Predicate, Schema } from "effect";

import { orNone } from "../before.ts";
import { Formatting } from "../contracts/shared.ts";
import { goneWith } from "../keep.ts";
import type { Which } from "../keep.ts";
import { service } from "../service.ts";
import { isList, isRecord } from "../shows/parts.ts";
import { API } from "../site.ts";
import { readComment } from "./comments.ts";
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

const CUSTOM = /^customfield_(?<id>\d+)$/u;
const NUMBER = /^\d+$/u;

/** A field a call gives a new value, and what it holds from then on. */
interface Replaced {
  readonly field: string;
  readonly next: readonly Schema.Json[];
  /**
   * One value in place of what is there. That is an ordinary change, unless the field holds more
   * than the value tells: a number can be a sprint, a choice can have a second step.
   */
  readonly isOne?: boolean;
  /** Nothing at all, where the field may have held one value. */
  readonly isEmptied?: boolean;
}

/** What a formatted text can have around its words and say nothing by. */
const AROUND = new Set(["doc", "paragraph"]);
/** Whether a value says nothing: Jira empties a text field by it, as it does by null. */
const isBlank = (value: Value): boolean => {
  if (isList(value)) {
    return value.every(isBlank);
  }
  if (!isRecord(value)) {
    return (
      value === undefined ||
      value === null ||
      (Predicate.isString(value) && value.trim() === "")
    );
  }
  return value.type === "text"
    ? isBlank(value.text)
    : AROUND.has(textAt(value, "type") ?? "") && isBlank(value.content);
};

const listOf = (value: Value): readonly Schema.Json[] =>
  isList(value) ? value : [];
/** Whether more than one value can go for `value`; only Jira knows what kind the field is. */
const canHideMore = (field: string, value: Value) =>
  CUSTOM.test(field) &&
  (Predicate.isNumber(value) ||
    (Predicate.isString(value) && NUMBER.test(value)) ||
    Predicate.isString(valueAt(value, "value")));

/** What giving `field` the value `value` replaces; nothing for an ordinary change. */
const replacedBy = (field: string, value: Value): readonly Replaced[] => {
  if (value === undefined) {
    return [];
  }
  if (isList(value)) {
    return [{ field, next: value }];
  }
  if (
    CUSTOM.test(field) ? isBlank(value) : value === null && !SINGLE.has(field)
  ) {
    return [{ field, isEmptied: true, next: [] }];
  }
  return canHideMore(field, value)
    ? [{ field, isOne: true, next: [value] }]
    : [];
};
const inFields = (fields: Value): readonly Replaced[] =>
  Object.entries(isRecord(fields) ? fields : {}).flatMap(([field, value]) =>
    replacedBy(field, value)
  );
/** The same by `update`: a `set` replaces; `add` and `remove` say themselves what they do. */
const inUpdate = (update: Value): readonly Replaced[] =>
  Object.entries(isRecord(update) ? update : {}).flatMap(([field, changes]) =>
    replacedBy(field, valueAt(listOf(changes)[0], "set"))
  );

/**
 * Why a call with a `set` beside other changes of one field is refused: Atlassian does not say in
 * which order Jira makes them, so nobody could tell what is there afterwards.
 */
const setBeside = (given: Given) => {
  const update = valueAt(given, "body", "update");
  const wrong = Object.entries(isRecord(update) ? update : {}).find(
    ([, changes]) =>
      listOf(changes).length > 1 &&
      listOf(changes).some((change) => valueAt(change, "set") !== undefined)
  );
  return wrong === undefined
    ? undefined
    : `body.update.${wrong[0]} can have a set only alone: Atlassian does not say in which order Jira makes several changes, and a set can take away what an add puts there. Give all of it in the set, or only add and remove`;
};

/** Every value a call replaces on its issue, by the inputs of both kinds of function. */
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

/** A text of more than this is said by its length: no line holds it. */
const SHORT = 40;
/** The words of a formatted text, without what formats them. */
const wordsIn = (value: Schema.Json): string => {
  if (isList(value)) {
    return value.map(wordsIn).join("");
  }
  return isRecord(value)
    ? `${textAt(value, "text") ?? ""}${wordsIn(value.content ?? [])}`
    : "";
};
const STATES = new Set(["active", "closed", "future"]);
/** A sprint, by what Jira answers of one: a number, a name and how far it is. */
const sprintIn = (value: Schema.Json) => {
  const id = valueAt(value, "id");
  const name = valueAt(value, "name");
  const state = valueAt(value, "state");
  return Predicate.isNumber(id) &&
    Predicate.isString(name) &&
    Predicate.isString(state) &&
    STATES.has(state)
    ? { id: String(id), name, state }
    : undefined;
};
const childOf = (value: Schema.Json) => textAt(value, "child", "value");

/**
 * What the line calls one value: a person or a sprint by the name and the id. A long text is said by
 * its length where it is all the field holds; a label, or any other of several, stands whole.
 */
const called = (value: Schema.Json, isAll: boolean) => {
  const sprint = sprintIn(value);
  if (sprint !== undefined) {
    return `${sprint.name} (id ${sprint.id})`;
  }
  const person = valueAt(value, "accountId");
  const name = valueAt(value, "displayName");
  if (Predicate.isString(person)) {
    return Predicate.isString(name)
      ? `${name} (id ${shownId(person)})`
      : undefined;
  }
  if (valueAt(value, "type") === "doc") {
    return `a formatted text of ${wordsIn(value).length} characters`;
  }
  if (isAll && Predicate.isString(value) && value.length > SHORT) {
    return `a text of ${value.length} characters`;
  }
  const child = childOf(value);
  return child === undefined
    ? wordsOf(value)[0]
    : `${textAt(value, "value") ?? ""} > ${child}`;
};

/** What a field holds, one by one. A closed sprint stays whatever a call gives: Jira edits only the one an issue is in. */
const heldIn = (held: Schema.Json): readonly Schema.Json[] =>
  (isList(held) ? held : [held]).filter(
    (value) => !isBlank(value) && sprintIn(value)?.state !== "closed"
  );
/** Whether `next`, as a call gives it, is the value a field holds. A number stands for an id. */
const isSame = (held: Schema.Json, next: Schema.Json) => {
  const isId =
    Predicate.isNumber(next) ||
    (sprintIn(held) !== undefined && Predicate.isString(next));
  if (isRecord(held) && isId) {
    return textAt(held, "id") === String(next);
  }
  const words = new Set(wordsOf(next));
  return wordsOf(held).some((word) => words.has(word));
};
/** Those of what a field holds that it no longer does. */
const gone = (held: Schema.Json, { isOne = false, next }: Replaced) => {
  if (isOne && !isList(held)) {
    // One value in place of one other; a second step the new one does not say goes with the first.
    return heldIn(held).filter((value) => childOf(value) !== undefined);
  }
  return heldIn(held).filter(
    (value) => !next.some((each) => isSame(value, each))
  );
};

const customNames = (at: Site, fields: readonly string[]) =>
  fields.some((field) => CUSTOM.test(field))
    ? at
        .send({ method: "GET", path: `${API}/field` })
        .pipe(service.as(Schema.Array(Schema.Struct({ id: text, name: text }))))
    : Effect.succeed([]);

const NONE = "an empty list when nothing goes";
const NOT_SAID = (what: string) => `names.dropped has to say ${what} ${NONE}`;

const dropped = (
  description: string,
  replaces: (given: Given) => boolean,
  read: Reads["read"]
): Reads => ({
  ...several<Site, Fails, Needs>({ description, of: [], read }),
  needs: (given) => (replaces(given) ? undefined : 0),
});

/** The new text a call gives for `field`, plain or as a document. */
const textGiven = (given: Given, field: Which) =>
  valueAt(given, `${field}_adf`) ?? valueAt(given, field);
/** What `names.dropped` says goes of a formatted text, when the call puts another in its place. */
const formattingSaid = (given: Given, field: Which) =>
  textGiven(given, field) === undefined
    ? []
    : textsAt(given, "names", "dropped").filter((said) =>
        said.startsWith(`${field}: `)
      );
/** Those of `said` that do go. What goes unsaid fails later, by its name (WouldLoseFormatting). */
const stillGoes = (given: Given, field: Which, document: Value) => {
  const said = new Set(formattingSaid(given, field));
  return goneWith(field, document, textGiven(given, field) ?? "").filter(
    (each) => said.has(each)
  );
};
/** What names.dropped takes for a formatted text, for the functions that replace one. */
const FORMATTING = (field: string) =>
  `Of a formatted ${field} each kind of formatting that the new one loses and WouldLoseFormatting names, as in: ${field}: tables`;

/** The values an issue has now in a field whose list the call replaces, and no longer has then. */
export const valuesDropped = dropped(
  `Each value the issue has now, in a field the call gives a new list or empties (null, or for a custom field an empty text), that is gone then: the field, then the value, as in: labels: roof, or for a custom field: Colour (id 10023): Red, or for a person: Reviewers (id 10040): Ada Lovelace (id …7d4ef5), with the last six characters of the account id (jira::api::get-issue). A second step stands behind the first, as in: Region (id 10060): Germany > Bavaria; a sprint has its id, as in: Sprint (id 10020): Sprint 5 (id 5), and a closed one is not named, since Jira edits only the active or future one; a project has its name, not its key. A text that is all the field holds is said by its length when it has more than ${SHORT} characters, as in: Note (id 10050): a text of 840 characters, or: a formatted text of 840 characters, whatever its length. Characters are counted as JavaScript does (UTF-16 units: an emoji is mostly two), and of a formatted text only what its text nodes hold, no line breaks, mentions or emoji nodes. A label, or any one of several values, stands whole. A custom field given a number or one { value } needs it too: name the sprint an issue leaves, or the choice whose second step goes; one value in place of another is no loss. ${NONE}; left out when the call replaces nothing. jira::api::edit-issue and jira::api::do-transition need none for body.update with add and remove, which change single values.`,
  (given) =>
    replacedIn(given).length > 0 ||
    formattingSaid(given, "description").length > 0,
  (given, at) =>
    Effect.gen(function* readsDropped() {
      const replaced = replacedIn(given);
      const isText = formattingSaid(given, "description").length > 0;
      const fields = [
        ...replaced.map(({ field }) => field),
        ...(isText ? ["description"] : []),
      ];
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
      return all([
        ...(isText ? stillGoes(given, "description", now.description) : []),
        ...replaced.flatMap((each) => {
          const { field } = each;
          const { [field]: held } = now;
          if (held === undefined) {
            // Jira says nothing of it: what would go is not known.
            return [undefined];
          }
          const { id } = CUSTOM.exec(field)?.groups ?? {};
          const name = known(names.find((one) => one.id === field)?.name);
          const custom =
            name === undefined || id === undefined
              ? undefined
              : `${name} (id ${id})`;
          const label = id === undefined ? field : custom;
          return gone(held, each).map((value) => {
            const said = called(value, !isList(held));
            return label === undefined || said === undefined
              ? undefined
              : `${label}: ${said}`;
          });
        }),
      ]);
    })
);
/** The same for a change that can put another text in the place of a formatted description. */
export const valuesOrFormattingDropped: Reads = {
  ...valuesDropped,
  description: `${valuesDropped.description} ${FORMATTING("description")}.`,
};
/** The same for a comment's text, where nothing else can go. */
export const commentFormattingDropped = dropped(
  `${FORMATTING("text")}; left out when nothing goes.`,
  (given) => formattingSaid(given, "text").length > 0,
  (given, at) =>
    readComment(given, at).pipe(
      Effect.map(({ body }) => stillGoes(given, "text", body))
    )
);
/** How an entry of names.dropped begins for `field`: `labels: `, `Colour (id 10023): `. */
const beginsWith = (said: string, field: string) => {
  const { id } = CUSTOM.exec(field)?.groups ?? {};
  return id === undefined
    ? said.startsWith(`${field}: `)
    : said.includes(` (id ${id}): `);
};
const example = (field: string) =>
  CUSTOM.test(field)
    ? `Colour (${field.replace("customfield_", "id ")}): Red`
    : `${field}: wet`;
const SINGLE_ONES =
  "jira::api::edit-issue adds or removes single ones by body.update";

/** Why a call that does not say what goes is refused, by what it does to the field. */
const notSaid = ({ field, isEmptied, isOne }: Replaced) => {
  if (isEmptied === true) {
    return `names.dropped has to say what ${field} holds now, since the call empties it, as in: ${example(field)}, or an empty list when it holds nothing`;
  }
  return isOne === true
    ? `names.dropped has to say what else goes of ${field}, the sprint an issue leaves or a choice's second step, as in: Sprint (${field.replace("customfield_", "id ")}): Sprint 5 (id 5), or ${NONE}. jira::agile::move-issues-to-sprint-and-rank moves issues to a sprint by its id, and its line has the sprint's name`
    : `${NOT_SAID(`which values of ${field} go, since the new list replaces what the issue has, as in: ${example(field)}, or`)}. ${SINGLE_ONES}`;
};

const KINDS = new Set<string>(Formatting.literals);
/** Refuses a names.dropped that names no kind of formatting, or has anything else beside them. */
export const unsaidFormatting = (given: Given, field: Which) => {
  const said = formattingSaid(given, field);
  const strange = said.find((each) => !KINDS.has(each.slice(field.length + 2)));
  if (strange !== undefined) {
    return `${whole(strange)} in names.dropped is no kind of formatting. There is: ${Formatting.literals.join(", ")}`;
  }
  return said.length === 0 ||
    said.length === textsAt(given, "names", "dropped").length
    ? undefined
    : `each of names.dropped has to begin with a field the call replaces, as in: ${field}: tables`;
};

/** Refuses a call that replaces a value and does not say what goes, or not in a way Jira could be asked. */
export const unsaidValues = (given: Given) => {
  const beside = setBeside(given);
  const replaced = replacedIn(given);
  const [first] = replaced;
  if (beside !== undefined || first === undefined) {
    return beside ?? unsaidFormatting(given, "description");
  }
  if (valueAt(given, "names", "dropped") === undefined) {
    return notSaid(first);
  }
  const { field } = first;
  const formatting = new Set(
    formattingSaid(given, "description").filter((each) =>
      KINDS.has(each.slice("description: ".length))
    )
  );
  return textsAt(given, "names", "dropped").every(
    (said) =>
      formatting.has(said) ||
      replaced.some((each) => beginsWith(said, each.field))
  )
    ? undefined
    : `each of names.dropped has to begin with a field the call replaces, as in: ${example(field)}`;
};
/** What does it where a new text is too much for one line: a document that keeps more, or the person. */
export const byDocument = (field: Which) => (given: Given) => {
  if (textGiven(given, field) === undefined) {
    return;
  }
  return valueAt(given, `${field}_adf`) === undefined &&
    formattingSaid(given, field).length > 0
    ? `keep the formatting: send the document that is there, only its words changed, as ${field}_adf`
    : `the person changes the ${field} in Jira`;
};
/** The same for an issue, where the values of a list can go too. */
export const oneByOne = (given: Given) =>
  textsAt(given, "names", "dropped").length ===
  formattingSaid(given, "description").length
    ? byDocument("description")(given)
    : "take single values away by remove in body.update of jira::api::edit-issue";
/** What to do about a call no line can hold: less at once, or what does it in smaller steps. */
export const orInSteps =
  (steps: (given: Given) => string | undefined) => (given: Given) => {
    const instead = steps(given);
    return instead === undefined ? undefined : `do less at once, or ${instead}`;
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
    ? NOT_SAID("which columns go, since the new list replaces them all:")
    : undefined;
