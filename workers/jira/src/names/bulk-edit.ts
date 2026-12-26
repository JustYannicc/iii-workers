// What the issues, fields and values of a bulk edit are called at Jira now, and what the issues had: all
// of them in one request, since a call can name a hundred.
import { one, several, shownId } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Option, Schema } from "effect";

import {
  choicesIn,
  customsIn,
  EDITED,
  fieldsIn,
  ISSUES,
  issuesIn,
  labelsIn,
  placesIn,
  replacedIn,
} from "../bulk-edit.ts";
import type { Edit } from "../bulk-edit.ts";
import { service } from "../service.ts";
import { API } from "../site.ts";
import { fieldsCalled } from "./issues.ts";
import { all, has, idAt, known, Named, text } from "./reads.ts";
import type { Fails, Needs, Site } from "./reads.ts";

const Read = Schema.Struct({
  issues: Schema.Array(
    Schema.Struct({
      fields: Schema.Record(Schema.String, Schema.Json),
      id: Schema.String,
      key: Schema.String,
    })
  ),
});
type Issue = (typeof Read.Type)["issues"][number];
/** Those fields of each issue Jira finds, by the key it has now. */
const issuesAt = (given: Given, at: Site, fields: readonly string[]) =>
  at
    .send({
      body: { fields, issueIdsOrKeys: issuesIn(given) },
      method: "POST",
      path: `${API}/issue/bulkfetch`,
      reads: true,
    })
    .pipe(
      service.as(Read),
      Effect.map(
        ({ issues }): ReadonlyMap<string, Issue> =>
          new Map(issues.map((issue) => [issue.key, issue]))
      )
    );

const readText = Schema.decodeUnknownOption(Schema.String);
const readPerson = Schema.decodeUnknownOption(
  Schema.Struct({ accountId: Schema.String, displayName: Schema.String })
);
const readName = Schema.decodeUnknownOption(
  Schema.Struct({ name: Schema.String })
);
/** One with a second step has more to it than its value says, and is changed on its own. */
const readChoice = Schema.decodeUnknownOption(
  Schema.Struct({
    child: Schema.optionalKey(Schema.Null),
    value: Schema.String,
  })
);
/** What stands in such a field, in words; undefined where Jira does not say it as Atlassian has it. */
const VALUES: Readonly<
  Record<
    Exclude<Edit["kind"], "labels">,
    (value: Schema.Json) => Option.Option<string>
  >
> = {
  assignee: (value) =>
    Option.map(
      readPerson(value),
      ({ accountId, displayName }) =>
        `${displayName} (id ${shownId(accountId)})`
    ),
  choice: (value) => Option.map(readChoice(value), (choice) => choice.value),
  date: readText,
  priority: (value) => Option.map(readName(value), ({ name }) => name),
};
/** What a field without a value reads. */
const NOTHING = "none";
const hadIn = (issue: Issue | undefined, { field, kind }: Edit) => {
  const { [field]: value } = issue?.fields ?? {};
  if (value === undefined || kind === "labels") {
    return;
  }
  const said =
    value === null ? NOTHING : Option.getOrUndefined(VALUES[kind](value));
  return said === undefined ? undefined : `${issue?.key} ${field}: ${said}`;
};
/** Each issue of a call with each field it replaces, in one order. */
const replacedOf = (given: Given) =>
  issuesIn(given).flatMap((key) =>
    replacedIn(given).map((edit) => ({ edit, key }))
  );

/** An issue is held under the key it was asked by, and one that moved has another. */
const READ_AGAIN =
  "read the issues with jira::api::bulk-fetch-issues; one that was moved has another key now, and one that was deleted has none";
const PRIORITY = `${EDITED}.priority.priorityId`;
export const bulkNames = {
  choices: several<Site, Fails, Needs>({
    count: (given) => choicesIn(given).length,
    description:
      "What each option in singleSelectFields is called, in the order of the call, but for -1; left out when there is none.",
    of: [],
    read: (given, at) =>
      Effect.forEach(choicesIn(given), (option) =>
        at
          .send({
            method: "GET",
            params: { option },
            path: `${API}/customFieldOption/{option}`,
          })
          .pipe(
            service.as(Schema.Struct({ value: text })),
            Effect.map(({ value }) => known(value))
          )
      ).pipe(Effect.map(all)),
  }),
  fields: several<Site, Fails, Needs>({
    count: (given) => customsIn(given).length,
    description:
      'What each custom field of the call is called, behind its id: "customfield_10023: Colour". First those of singleSelectFields, then those of datePickerFields, each in the order of the call; left out when there is none.',
    of: [],
    places: customsIn,
    read: (given, at) =>
      fieldsCalled(customsIn(given), at).pipe(
        Effect.map((names) =>
          customsIn(given).map((id, place) =>
            names[place] === undefined ? undefined : `${id}: ${names[place]}`
          )
        )
      ),
  }),
  had: several<Site, Fails, Needs>({
    count: (given) => replacedOf(given).length,
    description:
      'What each issue has now in each field that gets another value, issue by issue in the order of the call and in each the fields in the order priority, assignee, singleSelectFields, datePickerFields: "PROJ-1 priority: Medium", "PROJ-1 assignee: Ada Lovelace (id …7d4ef5)" with the last six characters of the account id, "PROJ-1 customfield_10040: Berlin", "PROJ-1 duedate: 2027-01-05", each with none where it has nothing. jira::api::bulk-fetch-issues reads them. Left out when only labels change.',
    instead: READ_AGAIN,
    of: [],
    places: placesIn,
    read: (given, at) =>
      issuesAt(
        given,
        at,
        replacedIn(given).map(({ field }) => field)
      ).pipe(
        Effect.map((found) =>
          replacedOf(given).map(({ edit, key }) => hadIn(found.get(key), edit))
        )
      ),
  }),
  issues: several<Site, Fails, Needs>({
    count: (given) => issuesIn(given).length,
    description: "The issues' titles, in the order of the call.",
    instead: READ_AGAIN,
    of: [ISSUES],
    places: issuesIn,
    read: (given, at) =>
      issuesAt(given, at, ["summary"]).pipe(
        Effect.map((found) =>
          issuesIn(given).map((key) =>
            Option.getOrUndefined(readText(found.get(key)?.fields.summary))
          )
        )
      ),
  }),
  priority: one<Site, Fails, Needs>({
    description: "What the priority is called; left out when there is none.",
    of: [PRIORITY],
    read: (given, at) =>
      at
        .send({
          method: "GET",
          params: { priority: idAt(given, PRIORITY) },
          path: `${API}/priority/{priority}`,
        })
        .pipe(
          service.as(Named),
          Effect.map(({ name }) => known(name))
        ),
    when: has(PRIORITY),
  }),
};

const readLabels = Schema.Array(Schema.String);
/**
 * What each issue has in the fields the call changes, by its key, with the id by which the task speaks of
 * it. `already` are the labels the call adds that it had, and those it takes off that it had not.
 */
export const beforeBulkEdit = (given: Given, at: Site) =>
  Effect.gen(function* readsBefore() {
    const fields = fieldsIn(given);
    const found = yield* issuesAt(given, at, fields);
    const each = yield* Effect.forEach(issuesIn(given), (key) =>
      Effect.gen(function* readsOne() {
        const issue = found.get(key);
        const values = yield* Effect.succeed(issue?.fields).pipe(
          service.as(
            Schema.Struct(
              Object.fromEntries(fields.map((field) => [field, Schema.Json]))
            )
          )
        );
        if (!fields.includes("labels")) {
          return [key, { fields: values, id: issue?.id ?? null }] as const;
        }
        const labels = yield* Effect.succeed(values.labels).pipe(
          service.as(readLabels)
        );
        const already = [
          ...labelsIn(given, true).filter((label) => labels.includes(label)),
          ...labelsIn(given, false).filter((label) => !labels.includes(label)),
        ];
        return [
          key,
          { already, fields: values, id: issue?.id ?? null },
        ] as const;
      })
    );
    return Object.fromEntries(each) satisfies Schema.JsonObject;
  });
