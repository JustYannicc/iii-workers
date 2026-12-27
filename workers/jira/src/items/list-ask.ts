import { Clock, Effect } from "effect";
import type { Result } from "effect";
import { keeping, owing, problemOf, willPass } from "item-pages";
import type { Got, Place } from "item-pages";
import type { ItemsFailed, Problem } from "item-pages/format";

import type { ListInput } from "../contracts/items.ts";
import type { Known, Source } from "./accounts.ts";
// A list's question to the sites it is for, side by side. No site learns of another's project, and one
// that hangs costs the others nothing.
import { deskOf, settledOn } from "./desk.ts";
import { listAs } from "./list-read.ts";
import type { Found } from "./list-read.ts";
import { asPage } from "./problems.ts";

/** How old a list may be: a change made here is told at once. */
const AGE = 110_000;
/** When a page would ask again, and how often its list is looked at while it observes. */
export const REFRESH = 120_000;

const A_MOMENT = 5000;

const lists = keeping<Found>();

/** The lists that were given out lately. */
export const givenLists = lists.kept;
/** The rows that lists were asked for lately. */
export const knownItems = givenLists.pipe(
  Effect.map((all) =>
    all.flatMap(({ value }) => value.rows.flatMap(({ item }) => item ?? []))
  )
);

/** What came of the question: the answers, and what to say of the rest. */
export interface Heard {
  readonly answers: readonly Got<Found>[];
  /** Somebody gave no answer now, and may on the next try. */
  readonly isCut: boolean;
  readonly problems: readonly Problem[];
}

/** A question: where it goes on, and until when an answer is waited for. */
export interface Question {
  readonly ends: number;
  readonly input: ListInput;
  readonly place: Place | undefined;
  /** The number of a saved filter. */
  readonly view: string | undefined;
}

/** One question to one site as one account, for as long as there is time. */
const listOnce = (
  who: Source,
  { ends, input, place, view }: Question,
  scopes: readonly string[] | undefined
) =>
  Effect.gen(function* askOnce() {
    const { cursor: _, fresh, places: __, sources: ___, ...question } = input;
    const now = yield* Clock.currentTimeMillis;
    // An answer Jira may not have known all of is good for a moment: for all the windows that ask at once.
    const keepFrom = Math.min(yield* settledOn(who.host), now - A_MOMENT);
    const asks = JSON.stringify([question, place, scopes?.toSorted()]);
    const got = yield* lists(
      who,
      asks,
      { age: AGE, fresh, isList: true, keepFrom },
      listAs(who, input, place, scopes, view).pipe(
        asPage(who, {
          // Of several projects none in particular.
          place: scopes?.length === 1 ? scopes[0] : undefined,
          what: `the issues on ${who.host}`,
          within: ends - now,
        })
      )
    ).pipe(owing(who, asks));
    const settled = yield* settledOn(who.host);
    const { unsettled } = yield* deskOf;
    // Its page is told once the search is taken to know (on-change.ts). An older answer is owed already.
    if (
      got.late === undefined &&
      got.at < settled &&
      !unsettled.has(who.host)
    ) {
      unsettled.set(who.host, settled);
    }
    return got;
  });

/** What to say of an answer that is not all of it. */
const gapsIn = (
  { account, source }: Source,
  { isStuck, unreadable }: Found
): Problem[] => {
  const say = (code: Problem["code"], message: string): Problem => ({
    account,
    code,
    message,
    source,
  });
  return [
    ...(unreadable > 0
      ? [
          say(
            "unavailable",
            `${unreadable} more could not be read as Jira gave them.`
          ),
        ]
      : []),
    ...(isStuck
      ? [
          say(
            "unsupported",
            "Too many of these have the time of the same minute, and Jira gives no way past them. A filter or a word brings what comes after."
          ),
        ]
      : []),
  ];
};

const heardOf = (
  who: Source,
  answer: Result.Result<Got<Found>, ItemsFailed>
): Heard =>
  answer._tag === "Failure"
    ? {
        answers: [],
        isCut: willPass(answer.failure),
        problems: [problemOf(answer.failure)],
      }
    : {
        answers: [answer.success],
        isCut: false,
        problems: gapsIn(who, answer.success.value),
      };

/** Projects that no account there was shown. */
export const notShown = (
  [first, ...others]: readonly Source[],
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
 * The projects of one site. "Mine" is another question for each account, so all of them are asked. For
 * everything there, the next one only for what one does not see.
 */
const askPlaces = (
  there: readonly Source[],
  question: Question,
  scopes: readonly string[]
) =>
  Effect.gen(function* askHost() {
    const heard: Heard[] = [];
    // Whether everybody asked gave an answer: else what is missing may be there.
    let isSure = true;
    const ask = (who: Source, wanted: readonly string[]) =>
      Effect.gen(function* askOne() {
        const answer = yield* Effect.result(listOnce(who, question, wanted));
        heard.push(heardOf(who, answer));
        if (answer._tag === "Failure") {
          isSure = false;
          return wanted;
        }
        return answer.success.value.missing;
      });
    let missing = scopes;
    if (question.input.mine === undefined) {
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
        (question.input.mine !== undefined || missing.length > 0) &&
        heard.some(({ isCut }) => isCut),
      problems: [
        ...heard.flatMap(({ problems }) => problems),
        ...(isSure ? notShown(there, missing) : []),
      ],
    } satisfies Heard;
  });

const PROJECT = /^[a-z][a-z0-9_]{0,63}$/iu;

/**
 * Each project with the site it is on, of all that are connected. One that could be on several, or is on
 * one that is not connected, is asked of none of them: it would tell one site of another's project.
 */
export const placesByHost = (
  { problems: unknown, sources }: Known,
  places: readonly string[]
) => {
  const hosts = [...new Set(sources.map(({ host }) => host))];
  // An account whose sites are not known now may reach another one.
  const isOnly = hosts.length === 1 && unknown.length === 0;
  const [only = "example.atlassian.net"] = hosts;
  const byHost = new Map<string, readonly string[]>();
  const problems: Problem[] = [];
  const refuse = (place: string, message: string) => {
    problems.push({ code: "invalid", message, place });
  };
  for (const place of places) {
    const parts = place.split("/");
    const scope = parts.at(-1) ?? "";
    const given = parts.length === 1 ? undefined : parts[0]?.toLowerCase();
    if (parts.length > 2 || !PROJECT.test(scope)) {
      refuse(
        place,
        `${place} names no Jira project: one is SHOP, or ${only}/SHOP.`
      );
    } else if (given !== undefined && !hosts.includes(given)) {
      refuse(
        place,
        `No connected Jira account is known to reach ${given}, so ${place} can't be read.`
      );
    } else if (given === undefined && !isOnly) {
      refuse(
        place,
        `Say which Jira site ${place} is on, such as ${only}/${place}.`
      );
    } else {
      const host = given ?? only;
      byHost.set(host, [
        ...new Set([...(byHost.get(host) ?? []), scope.toUpperCase()]),
      ]);
    }
  }
  return { byHost, problems };
};

/** Projects on a site that is not asked: no rows, and said why. A saved filter is on its own site alone. */
const outside = (
  host: string,
  scopes: readonly string[],
  isView: boolean
): Heard => ({
  answers: [],
  isCut: false,
  problems: scopes.map((scope) => ({
    code: "invalid",
    message: isView
      ? `This view is of another site than ${host}/${scope}, so nothing of that project is in it.`
      : `${host}/${scope} is on none of the sources that were chosen.`,
    place: scope,
  })),
});

/** The question to everybody it is for: `all` is what there is, `chosen` the sources to ask. */
export const askAll = (
  all: Known,
  chosen: readonly Source[],
  question: Question
) => {
  const { places } = question.input;
  if (places === undefined) {
    return Effect.forEach(
      chosen,
      (who) =>
        listOnce(who, question, undefined).pipe(
          Effect.result,
          Effect.map((answer) => heardOf(who, answer))
        ),
      { concurrency: "unbounded" }
    );
  }
  const { byHost, problems } = placesByHost(all, places);
  return Effect.forEach(
    byHost,
    ([host, scopes]) => {
      const there = chosen.filter((each) => each.host === host);
      return there.length === 0
        ? Effect.succeed(outside(host, scopes, question.view !== undefined))
        : askPlaces(there, question, scopes);
    },
    { concurrency: "unbounded" }
  ).pipe(
    Effect.map((heard): Heard[] => [
      { answers: [], isCut: false, problems },
      ...heard,
    ])
  );
};
