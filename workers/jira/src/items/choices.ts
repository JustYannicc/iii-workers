import { ServiceRefused, given } from "connect/service";
import { Clock, Effect, Schema } from "effect";
import { implement } from "iii-effect";
import {
  ANSWERS_WITHIN,
  holdOf,
  keeping,
  problemOf,
  tellingOf,
  willPass,
} from "item-pages";
// People and labels to choose from. While somebody types, a question that was asked is not asked again.
import { ItemsFailed } from "item-pages/format";
import type { Item, Problem } from "item-pages/format";

import { itemChoices } from "../contracts/items.ts";
import type { Choice, ChoicesInput } from "../contracts/items.ts";
import { service } from "../service.ts";
import { API } from "../site.ts";
import { at, forPeople, known, reaching } from "./accounts.ts";
import type { Source } from "./accounts.ts";
import { addressIn, notAnId, scopeOf } from "./address.ts";
import { inProjects } from "./jql.ts";
import { knownItems, notShown, placesByHost } from "./list-ask.ts";
import { validOf } from "./not-valid.ts";
import { asPage } from "./problems.ts";
import { HIDDEN_NAME, RawPerson, personOf } from "./rows.ts";

const MOST = 50;
const AGE = 300_000;

interface Names {
  readonly all: readonly Choice[];
  /** The projects this account is not shown. */
  readonly missing: readonly string[];
  readonly more: boolean;
}
const names = keeping<Names>();

const People = Schema.Array(
  Schema.Struct({
    ...RawPerson.fields,
    active: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  })
);
const LabelPage = Schema.Struct({
  isLast: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  values: Schema.Array(Schema.String),
});

/** Labels are the site's, whatever the project. https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-labels/ */
const labelsOn = (who: Source, search: string) =>
  Effect.gen(function* listLabels() {
    const { send } = yield* at(who);
    const { isLast, values } = yield* send({
      method: "GET",
      path: `${API}/label`,
      query: { maxResults: MOST, ...(search !== "" && { query: search }) },
    }).pipe(service.as(LabelPage));
    return {
      all: values.map((name) => ({ id: name, name })),
      missing: [],
      more: isLast !== true,
    };
  });

/**
 * Of so many people Jira says which can be given an issue. It is the range it looks at and not how many come
 * back, so few or none of them says nothing of the rest: whoever is missing is found by their name.
 * https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-user-search/
 */
const LOOKED_AT = 1000;

/** By their names as Jira writes them, which is what a change is held to; whoever has none can't be named. */
const personIn = ({
  active,
  ...raw
}: (typeof People.Type)[number]): readonly Choice[] => {
  const { displayName } = raw;
  const name = displayName ?? "";
  return active === false || name.trim() === ""
    ? []
    : [{ ...personOf(raw), name }];
};

/** Whom an issue, or one in these projects, can be given to. */
type Where =
  | { readonly issue: string }
  | { readonly scopes: readonly string[] };
const peopleOn = (who: Source, search: string, where: Where) =>
  Effect.gen(function* listPeople() {
    const { send } = yield* at(who);
    const query = { maxResults: LOOKED_AT, query: search };
    const found = yield* (
      "issue" in where
        ? send({
            method: "GET",
            path: `${API}/user/assignable/search`,
            query: { ...query, issueKey: where.issue },
          })
        : send({
            method: "GET",
            path: `${API}/user/assignable/multiProjectSearch`,
            query: { ...query, projectKeys: where.scopes.join(",") },
          })
    ).pipe(service.as(People));
    return {
      all: found.flatMap(personIn),
      missing: [],
      more: true,
    };
  });

const NOT_FOUND = 404;
/** Jira answers nothing for several projects when one of them is not there for the account. */
const peopleIn = (who: Source, search: string, scopes: readonly string[]) =>
  peopleOn(who, search, { scopes }).pipe(
    Effect.map((found): Names => found),
    Effect.catchIf(
      (failure) =>
        failure instanceof ServiceRefused && failure.status === NOT_FOUND,
      (failure) =>
        Effect.gen(function* withoutUnknown() {
          const valid = yield* validOf(
            who,
            scopes.map((scope) => inProjects([scope]))
          );
          const shown = scopes.filter((_, index) => valid[index] === true);
          const missing = scopes.filter((_, index) => valid[index] !== true);
          if (missing.length === 0) {
            return yield* failure;
          }
          const found: Names =
            shown.length === 0
              ? { all: [], missing, more: false }
              : {
                  ...(yield* peopleOn(who, search, { scopes: shown })),
                  missing,
                };
          return found;
        })
    )
  );

const lookFor = (
  who: Source,
  field: ChoicesInput["field"],
  search: string,
  where: Where,
  ends: number
) =>
  Effect.gen(function* lookOnce() {
    const within = ends - (yield* Clock.currentTimeMillis);
    if (field === "label") {
      return yield* names(
        who,
        JSON.stringify(["label", search]),
        { age: AGE, isList: true },
        labelsOn(who, search).pipe(
          asPage(who, { what: `the labels on ${who.host}`, within })
        )
      ).pipe(Effect.map(({ value }) => value));
    }
    const asking = forPeople(who);
    return yield* names(
      asking,
      JSON.stringify([where, search]),
      { age: AGE, isList: true },
      Effect.gen(function* askPeople() {
        // What holds everything of the account holds this too.
        const hold = yield* holdOf(who.source, true);
        if (hold !== undefined) {
          return yield* hold.failure;
        }
        return yield* "issue" in where
          ? peopleOn(who, search, where)
          : peopleIn(who, search, where.scopes);
      }).pipe(asPage(asking, { what: `the people on ${who.host}`, within }))
    ).pipe(
      Effect.map(({ value }) => value),
      Effect.mapError(
        (failure) =>
          new ItemsFailed({
            ...problemOf(failure),
            said: failure.said,
            source: who.source,
          })
      )
    );
  });

/**
 * The names for these projects of one site, or for one issue in one of them. The next account is asked for what
 * one is not shown, and also where one gives no answer; with no time left nobody is.
 */
const lookIn = (
  there: readonly Source[],
  field: ChoicesInput["field"],
  search: string,
  scopes: readonly string[],
  ends: number,
  issue?: string
) =>
  Effect.gen(function* inTurn() {
    const all: Choice[] = [];
    let missing = scopes;
    let isMore = false;
    const failures: ItemsFailed[] = [];
    for (const who of there) {
      const found = yield* Effect.result(
        lookFor(
          who,
          field,
          search,
          issue === undefined ? { scopes: missing } : { issue },
          ends
        )
      );
      if (found._tag === "Failure") {
        failures.push(found.failure);
        continue;
      }
      all.push(...found.success.all);
      isMore ||= found.success.more;
      ({ missing } = found.success);
      if (missing.length === 0) {
        break;
      }
    }
    const failure = tellingOf(failures);
    if (missing.length === 0 || failure === undefined || !willPass(failure)) {
      return { all, more: isMore, problems: notShown(there, missing) };
    }
    return { all, more: isMore, problems: [problemOf(failure)] };
  });

/** What the issues that were listed had in them. */
const seenIn = (items: readonly Item[], field: ChoicesInput["field"]) =>
  items
    .flatMap((item): readonly Choice[] => {
      if (field === "label") {
        return (item.labels ?? []).map(({ name }) => ({ id: name, name }));
      }
      return field === "author"
        ? [item.author].flatMap((one) => one ?? [])
        : (item.assignees ?? []);
    })
    .filter(({ name }) => name !== HIDDEN_NAME);

const once = (all: readonly Choice[]) =>
  [...new Map(all.map((one) => [one.id, one])).values()].toSorted((a, b) =>
    a.name.localeCompare(b.name)
  );
const fits = (search: string) => {
  const word = search.toLowerCase();
  return ({ name }: Choice) => name.toLowerCase().includes(word);
};

const answer = (
  all: readonly Choice[],
  isMore: boolean,
  problems: readonly Problem[]
) => ({
  ...given({ more: isMore || all.length > MOST ? true : undefined }),
  choices: all.slice(0, MOST),
  problems,
});

export const itemChoicesLive = implement(itemChoices, (input) =>
  Effect.gen(function* choose() {
    const { field, id, kind, places } = input;
    // One limit for all of the answer, however many accounts are asked in turn.
    const ends = (yield* Clock.currentTimeMillis) + ANSWERS_WITHIN;
    const search = input.search?.trim() ?? "";
    if (kind !== "issue" || field === "milestone" || field === "reviewer") {
      return answer([], false, [
        { code: "unsupported", message: "Jira has none of these." },
      ]);
    }
    if (id !== undefined) {
      const address = addressIn(id);
      if (address === undefined) {
        return yield* notAnId;
      }
      const there = yield* Effect.result(reaching(address));
      if (there._tag === "Failure") {
        return answer([], false, [problemOf(there.failure)]);
      }
      const { all, more, problems } = yield* lookIn(
        there.success,
        field,
        search,
        [scopeOf(address.key)],
        ends,
        address.key
      );
      return answer(once(all), more, problems);
    }
    if (places === undefined) {
      const seen = seenIn(yield* knownItems, field).filter(fits(search));
      return answer(once(seen), true, []);
    }
    const found = yield* Effect.result(known);
    if (found._tag === "Failure") {
      return answer([], false, [problemOf(found.failure)]);
    }
    const { sources } = found.success;
    const { byHost, problems } = placesByHost(found.success, places);
    const each = yield* Effect.forEach(
      byHost,
      ([host, scopes]) =>
        lookIn(
          sources.filter((one) => one.host === host),
          field,
          search,
          scopes,
          ends
        ),
      { concurrency: "unbounded" }
    );
    return answer(
      once(each.flatMap(({ all }) => all)),
      // Whoever reported something need not be somebody it can be given to.
      field === "author" || each.some(({ more }) => more),
      [
        ...found.success.problems,
        ...problems,
        ...each.flatMap((one) => one.problems),
      ]
    );
  })
);
