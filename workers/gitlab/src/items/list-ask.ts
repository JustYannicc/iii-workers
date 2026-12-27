// A list's question to the accounts it is for, side by side. No GitLab learns of another's project, and
// one that hangs costs the others nothing but its own time.
import { Clock, Effect } from "effect";
import type { Result } from "effect";
import { keeping, owing, problemOf, willPass } from "item-pages";
import type { Got, Place } from "item-pages";
import type { ItemsFailed, Problem } from "item-pages/format";

import type { ListInput } from "../contracts/items.ts";
import { signedInOn } from "./accounts.ts";
import type { Account } from "./accounts.ts";
import { listAs } from "./list-read.ts";
import type { Found } from "./list-read.ts";
import { asPage } from "./problems.ts";

/** How old a list may be: a change made here is told at once. */
const AGE = 110_000;
/** When a page would ask again, and how often its list is looked at while it observes. */
export const REFRESH = 120_000;

const lists = keeping<Found>();

/** Where a question goes on, and how much of it is asked for. */
export interface Step {
  /** As many rows as GitLab gives at once. */
  readonly isFull: boolean;
  readonly place: Place | undefined;
}

/** One question to one account, for as long as there is time. */
const listOnce = (
  who: Account,
  input: ListInput,
  { isFull, place }: Step,
  paths: readonly string[] | undefined,
  within: number
) => {
  const { cursor: _, fresh, places: __, sources: ___, ...question } = input;
  const scopes = paths?.map((path) => path.toLowerCase()).toSorted();
  const asks = JSON.stringify([question, place, scopes, isFull]);
  return lists(
    who,
    asks,
    { age: AGE, fresh, isList: true },
    listAs(who, input, place, paths, isFull).pipe(
      asPage(who, {
        // Of several projects none in particular.
        place: paths?.length === 1 ? paths[0] : undefined,
        what: `the lists of ${who.host}`,
        within,
      })
    )
  ).pipe(owing(who, asks));
};

/** The lists that were given out lately. */
export const givenLists = lists.kept;
/** The rows that lists were asked for lately. */
export const knownItems = givenLists.pipe(
  Effect.map((all) =>
    all.flatMap(({ value }) =>
      value.streams.flatMap(({ rows }) =>
        rows.flatMap(({ item }) => item ?? [])
      )
    )
  )
);

/** What came of the question: the answers, and what to say of the rest. */
interface Heard {
  readonly answers: readonly Got<Found>[];
  /** Somebody gave no answer now, and may on the next try. */
  readonly isCut: boolean;
  readonly problems: readonly Problem[];
}

/** What to say of an answer that is not all of it. */
const gapsIn = (
  { account, source }: Account,
  { isLight, isPartial, unreadable }: Found
): Problem[] => {
  const say = (code: Problem["code"], message: string): Problem => ({
    account,
    code,
    message,
    source,
  });
  const problems: Problem[] = [];
  if (isPartial) {
    problems.push(
      say(
        "unavailable",
        `GitLab failed on a part of what ${account} sees, so some of it is missing here.`
      )
    );
  }
  if (unreadable > 0) {
    problems.push(
      say(
        "unavailable",
        `${unreadable} more could not be read as GitLab gave them.`
      )
    );
  }
  if (isLight) {
    problems.push(
      say(
        "unsupported",
        "So long a list with its checks is more than this GitLab answers at once, so its rows have none."
      )
    );
  }
  return problems;
};

const heardOf = (
  who: Account,
  asked: Result.Result<Got<Found>, ItemsFailed>
): Heard =>
  asked._tag === "Failure"
    ? {
        answers: [],
        isCut: willPass(asked.failure),
        problems: [problemOf(asked.failure)],
      }
    : {
        answers: [asked.success],
        isCut: false,
        problems: gapsIn(who, asked.success.value),
      };

/** Projects that no account there was shown. */
const notShown = (
  [first, ...others]: readonly Account[],
  scopes: readonly string[]
): Problem[] =>
  first === undefined
    ? []
    : scopes.map((scope) => ({
        account: first.account,
        code: "not_found",
        message: `Not found, or ${others.length === 0 ? `the account ${first.account} can't` : "no connected account can"} see it: ${scope}.`,
        place: scope,
        source: first.source,
      }));

/**
 * The projects of one GitLab, for as long as the answer has time. "Mine" is another question for each
 * account, so all of them are asked. For everything there, the next one only for what one does not see.
 */
const askPlaces = (
  there: readonly Account[],
  input: ListInput,
  step: Step,
  scopes: readonly string[],
  ends: number
) =>
  Effect.gen(function* askHost() {
    const heard: Heard[] = [];
    // Whether everybody asked gave a whole answer: else what is missing may be there.
    let isSure = true;
    const ask = (who: Account, paths: readonly string[]) =>
      Effect.gen(function* askOne() {
        const left = ends - (yield* Clock.currentTimeMillis);
        const asked = yield* Effect.result(
          listOnce(who, input, step, paths, left)
        );
        heard.push(heardOf(who, asked));
        if (asked._tag === "Failure") {
          isSure = false;
          return paths;
        }
        const { isPartial, missing: notThere } = asked.success.value;
        isSure &&= !isPartial;
        return notThere;
      });
    let missing = scopes;
    if (input.mine === undefined) {
      for (const who of there) {
        missing = missing.length === 0 ? [] : yield* ask(who, missing);
      }
    } else {
      const each = yield* Effect.forEach(there, (who) => ask(who, scopes), {
        concurrency: "unbounded",
      });
      missing = scopes.filter((scope) =>
        each.every((left) => left.includes(scope))
      );
    }
    return {
      answers: heard.flatMap(({ answers }) => answers),
      // Where another account gave all there is, nothing is owed. Of "mine" each has a list of its own.
      isCut:
        (input.mine !== undefined || missing.length > 0) &&
        heard.some(({ isCut }) => isCut),
      problems: [
        ...heard.flatMap(({ problems }) => problems),
        ...(isSure ? notShown(there, missing) : []),
      ],
    } satisfies Heard;
  });

/** What begins like the address of a GitLab: a group may have a dot in its name, so more must follow. */
const isHost = (first: string, rest: readonly string[]) =>
  /[.:]/u.test(first) && rest.length > 1;

/**
 * Each project with the GitLab it is on, of all that are connected. One that could be on several, or is on
 * one that is not connected, is asked of none of them: it would tell one GitLab of another's project.
 */
export const placesByHost = (
  all: readonly Account[],
  places: readonly string[]
) => {
  const hosts = [...new Set(all.map(({ host }) => host))];
  const [only = "gitlab.com"] = hosts;
  const byHost = new Map<string, string[]>();
  const problems: Problem[] = [];
  for (const place of places) {
    const [first = "", ...rest] = place.split("/");
    const named = hosts.find((host) => host === first.toLowerCase());
    if (named === undefined && isHost(first, rest)) {
      problems.push({
        code: "invalid",
        message: `No GitLab account on ${first} is connected, so ${place} can't be read.`,
        place,
      });
    } else if (named === undefined && hosts.length !== 1) {
      problems.push({
        code: "invalid",
        message: `Say which GitLab ${place} is on, such as ${only}/${place}.`,
        place,
      });
    } else {
      const host = named ?? only;
      const scope = named === undefined ? place : rest.join("/");
      byHost.set(host, [...new Set([...(byHost.get(host) ?? []), scope])]);
    }
  }
  return { byHost, problems };
};

/**
 * The question to everybody it is for: `all` are the accounts there are, `chosen` those to ask. Nobody is
 * waited for after `ends`.
 */
export const askAll = (
  all: readonly Account[],
  chosen: readonly Account[],
  input: ListInput,
  step: Step,
  ends: number
) => {
  const { places } = input;
  if (places === undefined) {
    const own = { ...input, mine: input.mine ?? ("any" as const) };
    return Effect.forEach(
      chosen.filter(({ failure }) => failure === undefined),
      (who) =>
        Clock.currentTimeMillis.pipe(
          Effect.flatMap((now) =>
            listOnce(who, own, step, undefined, ends - now)
          ),
          Effect.result,
          Effect.map((asked) => heardOf(who, asked))
        ),
      { concurrency: "unbounded" }
    );
  }
  const { byHost, problems } = placesByHost(all, places);
  return Effect.forEach(
    byHost,
    ([host, scopes]) =>
      askPlaces(signedInOn(chosen, host), input, step, scopes, ends),
    { concurrency: "unbounded" }
  ).pipe(
    Effect.map((heard): Heard[] => [
      { answers: [], isCut: false, problems },
      ...heard,
    ])
  );
};
