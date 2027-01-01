/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// An issue as a page's row. What Jira does not say, or gives oddly, is left out.
import { given } from "connect/service";
import { flow, Option, Schema } from "effect";
import type { Item, Person } from "item-pages/format";
import { titleLine } from "linked-items";

import { ifReadable, UtcTime } from "../jira-time.ts";
import type { Source } from "./accounts.ts";
import { named } from "./address.ts";

const left = <S extends Schema.Top>(schema: S) =>
  ifReadable(Schema.NullOr(schema));

/** A person as Jira gives one: the name is missing where they hid it. */
export const RawPerson = Schema.Struct({
  accountId: Schema.String,
  avatarUrls: left(
    Schema.Struct({ "48x48": Schema.optionalKey(Schema.String) })
  ),
  displayName: left(Schema.String),
});

const Named = left(Schema.Struct({ name: Schema.String }));
export const Status = Schema.Struct({
  name: Schema.String,
  statusCategory: left(Schema.Struct({ key: Schema.String })),
});
export type Status = typeof Status.Type;

export const RowFields = Schema.Struct({
  assignee: left(RawPerson),
  created: UtcTime,
  duedate: left(Schema.String),
  issuetype: Named,
  labels: left(Schema.Array(Schema.String)),
  priority: Named,
  reporter: left(RawPerson),
  security: Named,
  status: Status,
  summary: left(Schema.String),
  updated: UtcTime,
});
export const ROW_FIELDS = Object.keys(RowFields.fields);

const RowIssue = Schema.Struct({
  fields: RowFields,
  id: Schema.String,
  key: Schema.String,
});
export type RowIssue = typeof RowIssue.Type;
export const rowIssueIn = Schema.decodeUnknownOption(RowIssue);

/** What is left to go by of an issue that can't be shown. */
export const tracesIn = Schema.decodeUnknownOption(
  Schema.Struct({
    fields: Schema.Struct({ created: UtcTime, updated: UtcTime }),
    id: Schema.String,
  })
);

export const HIDDEN_NAME = "Hidden name";

export const personOf = (raw: typeof RawPerson.Type): Person => {
  const picture = raw.avatarUrls?.["48x48"] ?? "";
  const name = raw.displayName?.trim() ?? "";
  return {
    ...given({
      avatar_url: picture.startsWith("https://") ? picture : undefined,
    }),
    id: raw.accountId,
    name: name === "" ? HIDDEN_NAME : name,
  };
};
/** One person as a list; undefined where Jira does not say whether there is one. */
const people = (raw: typeof RawPerson.Type | null | undefined) => {
  if (raw === undefined) {
    return;
  }
  return raw === null ? [] : [personOf(raw)];
};

export const isDone = ({ statusCategory }: Status) =>
  statusCategory?.key === "done";
export const stateOf = (status: Status): Item["state"] => ({
  category: isDone(status) ? "closed" : "open",
  name: status.name,
});

/** A title as one line; an issue whose summary Jira does not give is called by its key. */
export const titleOf = (key: string, summary: string | null | undefined) => {
  const title = titleLine(summary ?? "");
  return title === "" ? key : title;
};

/** Where a person opens it. */
export const browse = (host: string, key: string) =>
  `https://${host}/browse/${encodeURIComponent(key)}`;

export const rowOf = (
  { account, host }: Pick<Source, "account" | "host">,
  { fields, id, key }: RowIssue
): Item => {
  const more = [
    { name: "Type", value: fields.issuetype?.name },
    { name: "Priority", value: fields.priority?.name },
    { name: "Due", value: fields.duedate ?? undefined },
    // Who may see the issue at all, where that is not everybody in its project.
    { name: "Security level", value: fields.security?.name },
  ].flatMap(({ name, value }) =>
    value === undefined ? [] : [{ name, value }]
  );
  return {
    ...named({ host, key }),
    ...given({
      assignees: people(fields.assignee),
      author: people(fields.reporter)?.[0],
      fields: more.length === 0 ? undefined : more,
      labels: fields.labels?.map((name) => ({ name })),
    }),
    account,
    created_at: fields.created,
    ref: id,
    state: stateOf(fields.status),
    title: titleOf(key, fields.summary),
    updated_at: fields.updated,
    url: browse(host, key),
    waits_for: null,
  };
};

/** The issue Jira gave, or nothing where it can't be read. */
export const issueIn = flow(rowIssueIn, Option.getOrUndefined);
