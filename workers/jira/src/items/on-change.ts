import { Clock, Effect, Layer, Queue, Schema } from "effect";
import {
  call,
  EvlogLogger,
  implement,
  isObserved,
  observerArgs,
  sayingChanges,
  serve,
} from "iii-effect";
// `jira::items::on-change`: told at once after a change through this worker, and when a look at Jira or a
// watch finds one. It asks Jira nothing while nobody observes it.
import {
  announce,
  dueOf,
  holdOf,
  lookedAt,
  roundsOf,
  tellAccounts,
  tellStanding,
  willPass,
} from "item-pages";
import type { Change } from "item-pages";

import {
  ChangeArgs,
  itemsChanged,
  lookForItemChanges,
} from "../contracts/items-change.ts";
import type { News } from "../contracts/items-change.ts";
import { readItem } from "../contracts/items-read.ts";
import { service } from "../service.ts";
import { API } from "../site.ts";
import { at, known } from "./accounts.ts";
import { idOf, scopeOf } from "./address.ts";
import { deskOf, settledOn } from "./desk.ts";
import { givenLists } from "./list-ask.ts";
import { lookAt, watchedBy } from "./looks.ts";
import type { Watched } from "./looks.ts";
import { openClock } from "./open.ts";
import { asPage } from "./problems.ts";

/** After this long a round asks no other account, in milliseconds; the one it is at may take 20 seconds. */
const ROUND = 80_000;
/** So a round is over before its call is given up, also when connect or Atlassian was slow with the sites. */
const OVER_WITHIN = "2 minutes";

const NUMBER = /^\d+$/u;
const Keyed = Schema.Struct({
  issues: Schema.Array(Schema.Struct({ key: Schema.String })),
});

/** The keys of issues that were named by their numbers. Nobody is asked while the account has to wait. */
const keysOf = ({ account, host }: News, numbers: readonly string[]) =>
  Effect.gen(function* askKeys() {
    if (numbers.length === 0) {
      return [];
    }
    const { sources } = yield* known;
    const who = sources.find(
      (one) =>
        one.host === host && (account === undefined || one.account === account)
    );
    if (who === undefined || (yield* holdOf(who.source, true)) !== undefined) {
      return [];
    }
    const { send } = yield* at(who);
    const { issues } = yield* send({
      body: { fields: ["project"], issueIdsOrKeys: numbers },
      method: "POST",
      path: `${API}/issue/bulkfetch`,
      reads: true,
    }).pipe(service.as(Keyed), asPage(who, { what: `issues on ${host}` }));
    return issues.map(({ key }) => key);
  }).pipe(
    sayingChanges("Naming what changed", { say: "kind" }),
    Effect.orElseSucceed((): string[] => [])
  );

/** What a change was about, as a page names it. */
const changeOf = (news: News) =>
  Effect.gen(function* nameIt() {
    const { by, issues, project } = news;
    const host = news.host.toLowerCase();
    const numbers = issues.filter((one) => NUMBER.test(one));
    const found = yield* keysOf({ ...news, host }, numbers);
    const keys = [...issues.filter((one) => !NUMBER.test(one)), ...found];
    // One that stayed a number may be in any project.
    const isAllNamed = found.length >= numbers.length;
    const scopes = new Set([
      ...keys.map(scopeOf),
      ...(project === undefined ? [] : [project]),
    ]);
    return {
      by,
      items: keys.map((key) => idOf({ host, key })),
      places: isAllNamed ? [...scopes].map((scope) => ({ host, scope })) : [],
    } satisfies Change;
  });

/** The sources pages were given a list of. */
const givenBy = givenLists.pipe(
  Effect.map((all) => new Set(all.map(({ source }) => source)))
);

/** One site: what changed there. Its pages hear, too, when it stops answering, and when it answers again. */
const lookOn = (one: Watched, ends: number) =>
  Effect.gen(function* lookOnce() {
    const { looked, unsettled } = yield* deskOf;
    const { host, isMine, key, there } = one;
    const began = yield* Clock.currentTimeMillis;
    const { answered, failed, items, scopes, wait } = yield* lookAt(
      one,
      looked,
      ends
    );
    const isSeen = answered.size > 0;
    const left = (yield* settledOn(host)) - (yield* Clock.currentTimeMillis);
    // Not later than its search is taken to know what changed meanwhile.
    yield* lookedAt(
      key,
      isSeen && left > 0 ? Math.min(wait, left) : wait,
      isSeen
    );
    if (items.length > 0) {
      yield* announce(itemsChanged, {
        by: "service",
        items,
        places: scopes.map((scope) => ({ host, scope })),
      });
    }
    // A look finds no issue that left a list, as one that was deleted from here.
    const isSettled =
      isSeen && failed.size === 0 && began >= (yield* settledOn(host));
    const places = isMine
      ? undefined
      : one.scopes.map((scope) => ({ host, scope }));
    yield* tellStanding(
      itemsChanged,
      host,
      [
        {
          answered,
          failed,
          isSettled: isSettled && unsettled.delete(host),
          key,
          places,
        },
      ],
      {
        given: yield* givenBy,
        lists: [{ places, sources: there.map(({ source }) => source) }],
      }
    );
    return items.length;
  });

/** One look at what is observed, the sites side by side. */
const lookAround = Effect.gen(function* lookAround() {
  const { looked } = yield* deskOf;
  if (!(yield* isObserved(itemsChanged))) {
    return 0;
  }
  const observers = yield* observerArgs(itemsChanged, ChangeArgs);
  const { problems, sources } = yield* known.pipe(
    Effect.tapError(() =>
      givenBy.pipe(
        Effect.flatMap((given) => tellAccounts(itemsChanged, undefined, given))
      )
    )
  );
  const there = new Set(sources.map(({ source }) => source));
  // While one can't say which sites it reaches, nobody knows whether they are others.
  if (!problems.some(willPass)) {
    yield* tellAccounts(itemsChanged, [...there], yield* givenBy);
  }
  for (const source of looked.keys()) {
    if (!there.has(source)) {
      looked.delete(source);
    }
  }
  const { due: watched } = yield* dueOf(watchedBy(sources, observers));
  (yield* EvlogLogger).set({ jira: { sites: watched.length } });
  const ends = (yield* Clock.currentTimeMillis) + ROUND;
  const told = yield* Effect.forEach(watched, (one) => lookOn(one, ends), {
    concurrency: "unbounded",
  });
  return told.reduce((sum, one) => sum + one, 0);
});

const lookForItemChangesLive = implement(lookForItemChanges, ({ news }) =>
  Effect.gen(function* look() {
    if (news === undefined) {
      // Without the accounts there is nothing to look at: the next look asks again.
      const told = yield* lookAround.pipe(
        sayingChanges("Looking for changed issues", { say: "kind" }),
        Effect.orElseSucceed(() => 0)
      );
      return { told };
    }
    if (!(yield* isObserved(itemsChanged))) {
      return { told: 0 };
    }
    const change = yield* changeOf(news);
    yield* announce(itemsChanged, change);
    return { told: change.items.length };
  })
);

/** Each run is an invocation of its own, with its wide event. */
const run = (input: typeof lookForItemChanges.input.Type) =>
  call(lookForItemChanges, input, { timeout: OVER_WITHIN }).pipe(
    sayingChanges("Telling pages what changed", { say: "kind" }),
    Effect.ignore
  );

const telling = Effect.gen(function* tellNews() {
  const { news } = yield* deskOf;
  yield* run({ news: yield* Queue.take(news) });
}).pipe(Effect.forever);

const looking = roundsOf(itemsChanged, ChangeArgs, {
  // Whoever comes next begins with what is there then.
  idle: deskOf.pipe(
    Effect.andThen(({ looked }) =>
      Effect.sync(() => {
        looked.clear();
      })
    )
  ),
  round: run({}),
});

/** The event, the function that raises it, and its clocks: for the lists, and for what somebody has open. */
export const itemChanges = Layer.mergeAll(
  Layer.effectDiscard(Effect.forkScoped(telling)),
  Layer.effectDiscard(Effect.forkScoped(looking)),
  Layer.effectDiscard(Effect.forkScoped(openClock(readItem, (asked) => asked)))
).pipe(
  Layer.provideMerge(
    serve(implement(itemsChanged, Effect.succeed), lookForItemChangesLive)
  )
);
