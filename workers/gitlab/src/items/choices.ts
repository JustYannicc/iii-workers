// Names to choose from, for the filters of a list and for what can be set on an item. While somebody
// types, most letters cost nothing: a project that has few names was read whole.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { keeping, problemOf } from "item-pages";
import type { Item, Problem } from "item-pages/format";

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
/** Projects asked at once. */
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

const namesIn = (who: Account, scope: string, sort: Sort, search: string) => {
  const { path, query, words } = LISTS[sort];
  return names(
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
      asPage(who, { place: scope, what: scope })
    )
  ).pipe(Effect.map(({ value }) => value));
};

const fits = (search: string) => {
  const word = search.toLowerCase();
  return ({ id, name }: Choice) =>
    id.toLowerCase().includes(word) || name.toLowerCase().includes(word);
};

/** The names of one project: from all of them where they were few, else by GitLab's own search. */
const lookFor = (who: Account, scope: string, sort: Sort, search: string) =>
  Effect.gen(function* lookIn() {
    const whole = yield* namesIn(who, scope, sort, "");
    return !whole.more || search === ""
      ? { all: whole.all.filter(fits(search)), more: whole.more }
      : yield* namesIn(who, scope, sort, search);
  });

/** The first account on a GitLab that sees the project. */
const lookAs = (
  there: readonly Account[],
  scope: string,
  sort: Sort,
  search: string
) =>
  Effect.gen(function* inTurn() {
    const problems: Problem[] = [];
    for (const who of there) {
      const found = yield* Effect.result(lookFor(who, scope, sort, search));
      if (found._tag === "Success") {
        return { ...found.success, problems: [] };
      }
      problems.push(problemOf(found.failure));
      // Only one who is not shown it says nothing of the next. Another wait would outlast the call.
      const { code } = found.failure;
      if (code !== "not_found" && code !== "forbidden") {
        break;
      }
    }
    return { all: [], more: false, problems: problems.slice(-1) };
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
    const found = yield* Effect.forEach(
      [...byHost].flatMap(([host, scopes]) =>
        scopes.map((scope) => ({
          scope,
          there: signedInOn(known.success, host),
        }))
      ),
      ({ scope, there }) => lookAs(there, scope, sortOf(input), search),
      { concurrency: AT_ONCE }
    );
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
