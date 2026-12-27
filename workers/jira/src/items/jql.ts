// A list's question as JQL. Everything a caller gives stands in quotes here and nowhere else, so that a
// value is never a clause: not a name with a quote in it, and not a word that JQL has a meaning for.
// Pure. https://support.atlassian.com/jira-software-cloud/docs/use-advanced-search-with-jira-query-language-jql/
import type { Place } from "item-pages";

import type { ListInput } from "../contracts/items.ts";
import { minuteOf } from "../jira-time.ts";

const MINUTE = 60_000;

/** A value in JQL: in quotes, with those and the backslash in it escaped. */
export const quoted = (value: string) =>
  `"${value.replaceAll(/\p{Cc}+/gu, " ").replaceAll(/[\\"]/gu, String.raw`\$&`)}"`;
const oneOf = (values: readonly string[]) =>
  `(${values.map(quoted).join(", ")})`;

/** What a text search takes for a command: https://support.atlassian.com/jira-software-cloud/docs/search-for-issues-using-the-text-field/ */
const COMMANDS = /[-+&|!(){}[\]^~*?:\\/"]+/gu;
/** Words that join others when they are written in capitals. */
const JOINS = /\b(?:AND|OR|NOT)\b/gu;

/** The words of a search without what Jira would read as more than words. */
export const wordsIn = (search: string) =>
  search
    .replaceAll(COMMANDS, " ")
    .replaceAll(JOINS, (word) => word.toLowerCase())
    .replaceAll(/[\p{Cc}\s]+/gu, " ")
    .trim();

const KEY = /^[a-z][a-z0-9_]*-[1-9]\d{0,9}$/iu;
const NUMBER = /^#?(?<number>[1-9]\d{0,9})$/u;

/** The issues a search names: by its key, or by its number in the projects that were chosen. */
export const keysIn = (
  { search = "" }: ListInput,
  scopes: readonly string[] | undefined
): readonly string[] | undefined => {
  const word = search.trim();
  if (KEY.test(word)) {
    return [word.toUpperCase()];
  }
  const { number } = NUMBER.exec(word)?.groups ?? {};
  return number === undefined || scopes === undefined
    ? undefined
    : scopes.map((scope) => `${scope}-${number}`);
};

/** What Jira cannot be asked for, by its name in the question. */
export const unsupportedIn = (input: ListInput) => {
  const { filters = {}, kind, mine, search, state } = input;
  const asked = {
    checks: filters.checks !== undefined,
    draft: filters.draft !== undefined,
    kind: kind !== "issue",
    mine: mine === "review",
    review: filters.review !== undefined,
    reviewer: filters.reviewer !== undefined,
    search: search !== undefined && wordsIn(search) === "",
    state: state === "merged",
  };
  return Object.entries(asked).flatMap(([name, isAsked]) =>
    isAsked ? [name] : []
  );
};

export const inProjects = (scopes: readonly string[]) =>
  `project in ${oneOf(scopes)}`;
export const isKey = (key: string) => `key = ${quoted(key)}`;

const MINE = {
  any: "(reporter = currentUser() OR assignee = currentUser())",
  assignee: "assignee = currentUser()",
  author: "reporter = currentUser()",
  review: undefined,
};
/** What concerns the account that asks. */
export const CONCERNS_ME = MINE.any;

const STATES = {
  all: undefined,
  closed: "statusCategory = Done",
  merged: undefined,
  open: "statusCategory != Done",
};

const ORDERS = {
  created: "created DESC, key DESC",
  oldest: "created ASC, key ASC",
  updated: "updated DESC, key DESC",
};

/**
 * From where on. Jira compares by the minute, so all of the last one's is asked for again and what was
 * given of it is left out afterwards.
 */
const onwards = ({ sort = "updated" }: ListInput, place: Place | undefined) => {
  if (place === undefined) {
    return;
  }
  const from = minuteOf(place.at);
  return sort === "oldest"
    ? `created >= ${from}`
    : `${sort} < ${from + MINUTE}`;
};

/** The filters, each a clause of its own. */
const filteredBy = ({ filters = {} }: ListInput) => {
  const { assignee, author, labels = [], not_labels = [] } = filters;
  return [
    author === undefined ? undefined : `reporter = ${quoted(author)}`,
    assignee === undefined ? undefined : `assignee = ${quoted(assignee)}`,
    ...labels.map((label) => `labels = ${quoted(label)}`),
    // An issue without labels is left out by a "not in" alone.
    not_labels.length === 0
      ? undefined
      : `(labels IS EMPTY OR labels NOT IN ${oneOf(not_labels)})`,
  ];
};

/** How far a question goes: in which projects or saved filter, for which issues, from where on. */
export interface Extent {
  readonly keys: readonly string[] | undefined;
  readonly place: Place | undefined;
  readonly scopes: readonly string[] | undefined;
  /** The number of a saved filter, whose own JQL Jira runs. */
  readonly view: string | undefined;
}

export const jqlOf = (
  input: ListInput,
  { keys, place, scopes, view }: Extent
) => {
  const { mine, search, sort = "updated" } = input;
  const state = input.state ?? (view === undefined ? "open" : "all");
  const isWhole = scopes === undefined && view === undefined;
  const whose = mine ?? (isWhole && keys === undefined ? "any" : undefined);
  const words =
    keys === undefined && search !== undefined ? wordsIn(search) : "";
  const clauses = [
    view === undefined ? undefined : `filter = ${view}`,
    scopes === undefined ? undefined : inProjects(scopes),
    // A key that is looked for without more is found wherever it is, not only among what is mine.
    whose && MINE[whose],
    STATES[state],
    ...filteredBy(input),
    keys === undefined ? undefined : `key in ${oneOf(keys)}`,
    words === "" ? undefined : `text ~ ${quoted(words)}`,
    onwards(input, place),
  ].filter((clause) => clause !== undefined);
  return `${clauses.join(" AND ")} ORDER BY ${ORDERS[sort]}`;
};
