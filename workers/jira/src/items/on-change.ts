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
  ACCOUNTS,
  announce,
  dueOf,
  holdOf,
  isBack,
  lookedAt,
  lookSooner,
  roundsOf,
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
import { BEHIND, deskOf } from "./desk.ts";
import { lookAt, watchedBy } from "./looks.ts";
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

/** One look at what is observed, the sites side by side. */
const lookAround = Effect.gen(function* lookAround() {
  const { looked } = yield* deskOf;
  if (!(yield* isObserved(itemsChanged))) {
    return 0;
  }
  const observers = yield* observerArgs(itemsChanged, ChangeArgs);
  const { problems, sources } = yield* known;
  if (!problems.some(willPass) && (yield* isBack([ACCOUNTS.source]))) {
    yield* announce(itemsChanged, { by: "service", items: [], places: [] });
  }
  const there = new Set(sources.map(({ source }) => source));
  for (const source of looked.keys()) {
    if (!there.has(source)) {
      looked.delete(source);
    }
  }
  const { due: watched } = yield* dueOf(watchedBy(sources, observers));
  (yield* EvlogLogger).set({ jira: { sites: watched.length } });
  const ends = (yield* Clock.currentTimeMillis) + ROUND;
  const told = yield* Effect.forEach(
    watched,
    (one) =>
      Effect.gen(function* lookOn() {
        const { host, isMine, key } = one;
        const { answered, items, scopes, wait } = yield* lookAt(
          one,
          looked,
          ends
        );
        yield* lookedAt(key, wait);
        // Its pages hear, too, that the site answers again.
        if (yield* isBack(answered)) {
          yield* announce(itemsChanged, {
            by: "service",
            items: [],
            places: isMine ? [] : one.scopes.map((scope) => ({ host, scope })),
          });
        }
        if (items.length > 0) {
          yield* announce(itemsChanged, {
            by: "service",
            items,
            places: scopes.map((scope) => ({ host, scope })),
          });
        }
        return items.length;
      }),
    { concurrency: "unbounded" }
  );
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
    // The search may not know of it yet, nor a list that is read now: whoever has one is told once it does.
    yield* lookSooner(news.host.toLowerCase(), BEHIND);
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
