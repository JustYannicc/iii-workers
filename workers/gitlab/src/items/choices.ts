// Names to choose from, for the filters of a list and for what can be set on an item. While somebody
// types, most letters cost nothing: a project that has few names was read whole.
import { given } from "connect/service";
import { Clock, Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { ANSWERS_WITHIN, keeping, problemOf, tellingOf } from "item-pages";
import type { Item, ItemsFailed } from "item-pages/format";

import { maybe } from "../contracts.ts";
import { itemChoices } from "../contracts/items-files.ts";
import type { Choice, ChoicesInput } from "../contracts/items-files.ts";
import { below, getPage, projectAt } from "../requests.ts";
import type { Account } from "./accounts.ts";
import { accounts, signedInOn } from "./accounts.ts";
import { addressIn, notAnId } from "./address.ts";
import { knownItems, placesByHost } from "./list-ask.ts";
import { asPage } from "./problems.ts";
import { pictureAt } from "./rows.ts";

const MOST = 50;
const PAGE = 100;
const AGE = 300_000;
/** Projects of one GitLab asked at once. */
const AT_ONCE = 4;

type Sort = "label" | "milestone" | "person";
const sortOf = ({ field }: ChoicesInput): Sort =>
  field === "label" || field === "milestone" ? field : "person";

const Named = Schema.Struct({
  avatar_url: maybe(Schema.String),
  color: maybe(Schema.String),
  name: maybe(Schema.String),
  title: maybe(Schema.String),
  username: maybe(Schema.String),
});

/** A label and a milestone go by their name, a person by their username. */
const choiceOf = ({
  avatar_url,
  color,
  name,
  title,
  username,
}: typeof Named.Type): Choice[] => {
  const id = username ?? title ?? name ?? undefined;
  return id === undefined
    ? []
    : [
        {
          ...given({
            avatar_url: pictureAt(avatar_url),
            color: color ?? undefined,
          }),
          id,
          name: name ?? id,
        },
      ];
};

const LISTS = {
  label: { path: "/labels", query: {}, words: "search" },
  milestone: {
    path: "/milestones",
    query: { include_ancestors: true, state: "active" },
    words: "search",
  },
  person: { path: "/members/all", query: {}, words: "query" },
} as const;

interface Names {
  readonly all: readonly Choice[];
  readonly more: boolean;
}
const names = keeping<Names>();

const namesIn = (
  who: Account,
  scope: string,
  sort: Sort,
  search: string,
  ends: number
) =>
  Effect.gen(function* askNames() {
    const { path, query, words } = LISTS[sort];
    const within = ends - (yield* Clock.currentTimeMillis);
    const { value } = yield* names(
      who,
      JSON.stringify([scope.toLowerCase(), sort, search]),
      { age: AGE, isList: true },
      getPage(who.account, below(projectAt(scope), path), Named, {
        ...query,
        per_page: PAGE,
        ...(search !== "" && { [words]: search }),
      }).pipe(
        Effect.map(({ items, next_page }) => ({
          all: items.flatMap(choiceOf),
          more: next_page !== null,
        })),
        asPage(who, { place: scope, what: scope, within })
      )
    );
    return value;
  });

const fits = (search: string) => {
  const word = search.toLowerCase();
  return ({ id, name }: Choice) =>
    id.toLowerCase().includes(word) || name.toLowerCase().includes(word);
};

/** The names of one project: from all of them where they were few, else by GitLab's own search. */
const lookFor = (
  who: Account,
  scope: string,
  sort: Sort,
  search: string,
  ends: number
) =>
  Effect.gen(function* lookIn() {
    const whole = yield* namesIn(who, scope, sort, "", ends);
    return !whole.more || search === ""
      ? { all: whole.all.filter(fits(search)), more: whole.more }
      : yield* namesIn(who, scope, sort, search, ends);
  });

/** The first account on a GitLab that gives the names. With no time left the next one is not asked. */
const lookAs = (
  there: readonly Account[],
  scope: string,
  sort: Sort,
  search: string,
  ends: number
) =>
  Effect.gen(function* inTurn() {
    const failures: ItemsFailed[] = [];
    for (const who of there) {
      const found = yield* Effect.result(
        lookFor(who, scope, sort, search, ends)
      );
      if (found._tag === "Success") {
        return { ...found.success, problems: [] };
      }
      failures.push(found.failure);
    }
    const failure = tellingOf(failures);
    const problems = failure === undefined ? [] : [problemOf(failure)];
    return { all: [], more: false, problems };
  });

/** What the rows that were read had in them. */
const seenIn = (items: readonly Item[], { field, kind }: ChoicesInput) =>
  items
    .filter((item) => item.kind === kind)
    .flatMap((item): readonly Choice[] => {
      if (field === "label") {
        return (item.labels ?? []).map(({ color, name }) => ({
          ...given({ color }),
          id: name,
          name,
        }));
      }
      if (field === "milestone") {
        return (item.fields ?? []).flatMap(({ name, value }) =>
          name === "Milestone" ? [{ id: value, name: value }] : []
        );
      }
      return field === "author"
        ? [item.author].flatMap((one) => one ?? [])
        : (item.assignees ?? []);
    });

const once = (all: readonly Choice[]) =>
  [...new Map(all.map((one) => [one.id, one])).values()].toSorted((a, b) =>
    a.name.localeCompare(b.name)
  );

export const itemChoicesLive = implement(itemChoices, (input) =>
  Effect.gen(function* choose() {
    const { id, places, search = "" } = input;
    // One limit for all of the answer, however many projects and accounts are asked.
    const ends = (yield* Clock.currentTimeMillis) + ANSWERS_WITHIN;
    const known = yield* Effect.result(accounts);
    if (known._tag === "Failure") {
      return { choices: [], problems: [problemOf(known.failure)] };
    }
    if (id === undefined && places === undefined) {
      const seen = once(seenIn(yield* knownItems, input)).filter(fits(search));
      return { choices: seen.slice(0, MOST), more: true, problems: [] };
    }
    const address = id === undefined ? undefined : addressIn(id);
    if (id !== undefined && address === undefined) {
      return yield* notAnId;
    }
    const { byHost, problems } =
      address === undefined
        ? placesByHost(known.success, places ?? [])
        : {
            byHost: new Map([[address.host, [address.scope]]]),
            problems: [],
          };
    // Each GitLab by itself: one that hangs keeps none of the others from being asked.
    const byGitLab = yield* Effect.forEach(
      byHost,
      ([host, scopes]) =>
        Effect.forEach(
          scopes,
          (scope) =>
            lookAs(
              signedInOn(known.success, host),
              scope,
              sortOf(input),
              search,
              ends
            ),
          { concurrency: AT_ONCE }
        ),
      { concurrency: "unbounded" }
    );
    const found = byGitLab.flat();
    const all = once(found.flatMap((one) => one.all));
    return {
      ...given({
        more:
          // Whoever wrote something need not be a member, and GitLab lists only those.
          input.field === "author" ||
          all.length > MOST ||
          found.some(({ more }) => more)
            ? true
            : undefined,
      }),
      choices: all.slice(0, MOST),
      problems: [...problems, ...found.flatMap((one) => one.problems)],
    };
  })
);
