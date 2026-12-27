import { createHash } from "node:crypto";

import { Clock, Effect, Layer, Queue, Schema } from "effect";
import {
  call,
  EvlogLogger,
  implement,
  isObserved,
  observerArgs,
  raise,
  sayingChanges,
  serve,
} from "iii-effect";
// `jira::items::on-change`: told at once after a change through this worker, and when a look at Jira or a
// watch finds one. It asks Jira nothing while nobody observes it.
import { holdOf } from "item-pages";
import { ChangeArgs } from "item-pages/change";
import type { ItemsChanged } from "item-pages/change";

import { itemsChanged, lookForItemChanges } from "../contracts/items-change.ts";
import type { News } from "../contracts/items-change.ts";
import { service } from "../service.ts";
import { API } from "../site.ts";
import { at, known } from "./accounts.ts";
import { idOf, scopeOf } from "./address.ts";
import { deskOf } from "./desk.ts";
import { lookAt, watchedBy } from "./looks.ts";
import { asPage } from "./problems.ts";

/** The least between two looks. */
const EVERY = "2 minutes";
/** After this long a round asks no other account, in milliseconds; the one it is at may take 20 seconds. */
const ROUND = 80_000;
/** So a round is over before its call is given up, also when connect or Atlassian was slow with the sites. */
const OVER_WITHIN = "2 minutes";

type Change = Pick<ItemsChanged, "by" | "items" | "places">;

/** Tells the pages. One that can't be told now reads again by itself. */
const announce = ({ by, items, places }: Change) =>
  Effect.gen(function* tellPages() {
    const time = new Date(yield* Clock.currentTimeMillis).toISOString();
    const event_id = createHash("sha256")
      .update(JSON.stringify([time, by, items, places]))
      .digest("hex")
      .slice(0, 24);
    yield* raise(itemsChanged, { at: time, by, event_id, items, places });
  }).pipe(
    sayingChanges("Telling pages of a change", { say: "kind" }),
    Effect.ignore
  );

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
    // Whoever comes next begins with what is there then.
    looked.clear();
    return 0;
  }
  const observers = yield* observerArgs(itemsChanged, ChangeArgs);
  const { sources } = yield* known;
  const there = new Set(sources.map(({ source }) => source));
  for (const source of looked.keys()) {
    if (!there.has(source)) {
      looked.delete(source);
    }
  }
  const watched = watchedBy(sources, observers);
  (yield* EvlogLogger).set({ jira: { sites: watched.length } });
  const ends = (yield* Clock.currentTimeMillis) + ROUND;
  const told = yield* Effect.forEach(
    watched,
    (one) =>
      Effect.gen(function* lookOn() {
        const { items, scopes } = yield* lookAt(one, looked, ends);
        if (items.length > 0) {
          yield* announce({
            by: "service",
            items,
            places: scopes.map((scope) => ({ host: one.host, scope })),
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
    yield* announce(change);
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

const looking = Effect.gen(function* lookIfObserved() {
  if (yield* isObserved(itemsChanged)) {
    yield* run({});
  } else {
    (yield* deskOf).looked.clear();
  }
  yield* Effect.sleep(EVERY);
}).pipe(Effect.forever);

/** The event, the function that raises it, and its clock. */
export const itemChanges = Layer.mergeAll(
  Layer.effectDiscard(Effect.forkScoped(telling)),
  Layer.effectDiscard(Effect.forkScoped(looking))
).pipe(
  Layer.provideMerge(
    serve(implement(itemsChanged, Effect.succeed), lookForItemChangesLive)
  )
);
