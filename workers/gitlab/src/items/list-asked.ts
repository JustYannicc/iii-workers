// What a list is asked for, in the arguments of GitLab's GraphQL lists. Pure.
// https://docs.gitlab.com/api/graphql/reference/objects/#mergerequest and queries/#issues
import type { Schema } from "effect";

import type { Item } from "../contracts/items-format.ts";
import type { ListInput } from "../contracts/items.ts";
import type { Place } from "./cursor.ts";
import type { Part } from "./graph.ts";
import { ISSUE_FIELDS, mrFields } from "./rows.ts";

/** GitLab gives no more of a list at once. */
const MOST = 100;
const DEFAULT = 50;
const A_SECOND = 1000;

/** The lists a question can be made of. */
export type Name = "all" | "assignee" | "author" | "review";
interface Arg {
  readonly type: string;
  readonly value: Schema.Json;
}
type Args = Readonly<Record<string, Arg>>;

/** One list of the query: `name` is its alias, `field` what GitLab calls it. */
export interface Stream {
  readonly args: Args;
  readonly field: string;
  readonly name: Name;
}

export const limitOf = ({ limit }: ListInput) => limit ?? DEFAULT;
const sortOf = ({ sort }: ListInput) => sort ?? "updated";
/** The time a list goes by. */
export const timeOf = (input: ListInput, item: Item) =>
  sortOf(input) === "updated" ? item.updated_at : item.created_at;
export const isBefore = (input: ListInput, a: string, b: string) =>
  sortOf(input) === "oldest" ? a < b : a > b;

const WAYS = ["author", "assignee", "review"] as const;
type Way = (typeof WAYS)[number];
/** The filter for the person each of the account's own lists is about. */
const PERSON_OF = {
  assignee: "assignee",
  author: "author",
  review: "reviewer",
} as const satisfies Record<Way, string>;

/** Whether the question is for what concerns the account: it is, unless it names projects alone. */
const isOwn = ({ mine, places }: ListInput) =>
  mine !== undefined || places === undefined;
const waysOf = ({ kind, mine = "any" }: ListInput): readonly Way[] =>
  WAYS.filter(
    (way) =>
      (mine === "any" || mine === way) &&
      !(kind === "issue" && way === "review")
  );
/** A list of the account's own holds nothing of somebody else's: what `me` opened, bob did not. */
const isOfOther = ({ filters }: ListInput, me: string, way: Way) => {
  const person = filters?.[PERSON_OF[way]];
  return person !== undefined && person.toLowerCase() !== me.toLowerCase();
};

/**
 * The filters for a person that leave nothing to ask as `me`, by their names in the question. None while
 * one of the account's lists can still have such items.
 */
export const othersIn = (input: ListInput, me: string) => {
  const ways = waysOf(input);
  return isOwn(input) && ways.every((way) => isOfOther(input, me, way))
    ? ways.map((way) => PERSON_OF[way])
    : [];
};

/** What GitLab's lists cannot be asked for, by its name in the question. */
export const unsupportedIn = (input: ListInput) => {
  const { filters = {}, kind, mine, state, view } = input;
  const isIssue = kind === "issue";
  const asked = {
    checks: filters.checks !== undefined,
    draft: filters.draft !== undefined && isIssue,
    mine: mine === "review" && isIssue,
    review: filters.review !== undefined,
    reviewer: filters.reviewer !== undefined && isIssue,
    state: state === "merged" && isIssue,
    view: view !== undefined,
  };
  return Object.entries(asked).flatMap(([name, isAsked]) =>
    isAsked ? [name] : []
  );
};

const arg = (type: string, value: Schema.Json | undefined): Arg | undefined =>
  value === undefined ? undefined : { type, value };
const filled = <A>(list: readonly A[] | undefined) =>
  list === undefined || list.length === 0 ? undefined : list;
const argsIn = (all: Readonly<Record<string, Arg | undefined>>): Args =>
  Object.fromEntries(
    Object.entries(all).flatMap(([name, one]) =>
      one === undefined ? [] : [[name, one] as const]
    )
  );

const iso = (ms: number) => new Date(ms).toISOString();
/** From where on. A row's time is cut to the second, so all of the last one's is asked for again. */
const onwards = (input: ListInput, place: Place | undefined) => {
  if (place === undefined) {
    return {};
  }
  const at = Date.parse(place.at);
  const until = arg("Time", iso(at + A_SECOND));
  return {
    created: { createdBefore: until },
    oldest: { createdAfter: arg("Time", iso(at - A_SECOND)) },
    updated: { updatedBefore: until },
  }[sortOf(input)];
};

const NUMBER = /^[!#]?(?<iid>[1-9]\d{0,9})$/u;
const searchedFor = ({ search }: ListInput) => {
  const iid = NUMBER.exec(search?.trim() ?? "")?.groups?.iid;
  return iid === undefined
    ? { search: arg("String", search) }
    : { iids: arg("[String!]", [iid]) };
};

const STATES = { closed: "closed", merged: "merged", open: "opened" } as const;
const SORTS = {
  created: "CREATED_DESC",
  oldest: "CREATED_ASC",
  updated: "UPDATED_DESC",
} as const;

/** What the two kinds call by another name. */
const byKind = ({ filters = {}, kind, sort, state = "open" }: ListInput) => {
  const labels = filled(filters.labels);
  const none = filled(filters.not_labels);
  const order = SORTS[sort ?? "updated"];
  const standing = state === "all" ? undefined : STATES[state];
  return kind === "issue"
    ? {
        labelName: arg("[String]", labels),
        not: arg("NegatedIssueFilterInput", none && { labelName: none }),
        sort: arg("IssueSort", order),
        state: arg("IssuableState", standing),
      }
    : {
        labels: arg("[String!]", labels),
        not: arg(
          "MergeRequestsResolverNegatedParams",
          none && { labels: none }
        ),
        sort: arg("MergeRequestSort", order),
        state: arg("MergeRequestState", standing),
      };
};

const people = (names: readonly string[] | undefined) =>
  arg("[String!]", names);

/** Which rows: the same in every list of the question. */
const rowsAsked = (
  input: ListInput,
  place: Place | undefined,
  first: number
): Args => {
  const { assignee, author, draft, reviewer } = input.filters ?? {};
  return argsIn({
    ...byKind(input),
    ...onwards(input, place),
    ...searchedFor(input),
    assigneeUsernames: people(assignee === undefined ? undefined : [assignee]),
    authorUsername: arg("String", author),
    draft: arg("Boolean", draft),
    first: arg("Int", first),
    reviewerUsername: arg("String", reviewer),
  });
};

/** How far a question goes: over which projects, from where on, and whether for all GitLab gives. */
export interface Extent {
  readonly isFull: boolean;
  readonly paths: readonly string[] | undefined;
  readonly place: Place | undefined;
}

/** How many rows of each list are asked for: of many projects fewer, since a page takes some of each. */
const firstOf = (input: ListInput, { isFull, paths, place }: Extent) => {
  if (isFull) {
    return MOST;
  }
  const limit = limitOf(input);
  const share = Math.ceil((limit * 2) / (paths?.length ?? 1));
  const each = Math.min(limit, Math.max(10, share));
  return Math.min(MOST, each + (place?.seen.length ?? 0));
};

const OWN_LISTS = {
  assignee: "assignedMergeRequests",
  author: "authoredMergeRequests",
  review: "reviewRequestedMergeRequests",
} as const;

/** The lists of a question, each with the arguments that make it one. */
export const streamsOf = (
  input: ListInput,
  me: string,
  extent: Extent
): readonly Stream[] => {
  const { paths, place } = extent;
  const args = rowsAsked(input, place, firstOf(input, extent));
  const isIssue = input.kind === "issue";
  const field = isIssue ? "issues" : "mergeRequests";
  if (!isOwn(input)) {
    return [{ args, field, name: "all" }];
  }
  const whose = {
    assignee: argsIn({ assigneeUsernames: people([me]) }),
    author: argsIn({ authorUsername: arg("String", me) }),
    review: argsIn({ reviewerUsername: arg("String", me) }),
  };
  return waysOf(input)
    .filter((name) => !isOfOther(input, me, name))
    .map((name): Stream => {
      if (paths !== undefined || isIssue) {
        return { args: { ...args, ...whose[name] }, field, name };
      }
      // These lists are the account's already, and take no filter for what they are.
      const rest = Object.entries(args).filter(
        ([key]) => !Object.hasOwn(whose[name], key)
      );
      return { args: Object.fromEntries(rest), field: OWN_LISTS[name], name };
    });
};

/** What holds the lists: the projects, the account, or for its issues the whole GitLab. */
const around = (
  lists: string,
  isIssue: boolean,
  paths: readonly string[] | undefined
) => {
  if (paths !== undefined) {
    return `projects(fullPaths: $paths, first: ${MOST}) { nodes { fullPath ${lists} } }`;
  }
  return isIssue ? lists : `currentUser { ${lists} }`;
};

/**
 * The query's text, which holds none of the caller's words, and its variables. An argument that is not
 * the same in every list is a variable for each.
 */
export const written = (
  { kind }: ListInput,
  streams: readonly Stream[],
  paths: readonly string[] | undefined,
  withJobs: boolean
) => {
  const isIssue = kind === "issue";
  const asked = new Map<string, Arg>();
  if (paths !== undefined) {
    asked.set("paths", { type: "[String!]", value: paths });
  }
  const calls = streams.map(({ args, field, name }) => {
    const given = Object.entries(args).map(([key, one]) => {
      const isShared = streams.every(
        (other) => other.args[key]?.value === one.value
      );
      const variable = isShared ? key : `${name}_${key}`;
      asked.set(variable, one);
      return `${key}: $${variable}`;
    });
    return `${name}: ${field}(${given.join(", ")}) { pageInfo { hasNextPage } nodes { ...row } }`;
  });
  const declared = [...asked].map(([name, { type }]) => `$${name}: ${type}`);
  return {
    query: (part: (one: Part) => string) =>
      `query(${declared.join(", ")}) { ${around(calls.join("\n"), isIssue, paths)} }
fragment row on ${isIssue ? "Issue" : "MergeRequest"} { ${isIssue ? ISSUE_FIELDS : mrFields(part, withJobs)} }`,
    variables: Object.fromEntries(
      [...asked].map(([name, { value }]) => [name, value] as const)
    ),
  };
};
