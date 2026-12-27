// `gitlab::items::on-change`: told at once after a change through this worker, and when a look at GitLab
// or a watch finds one. It asks GitLab nothing while nobody observes it.
import { Clock, Effect, Layer, Queue, Schema } from "effect";
import {
  call,
  implement,
  isObserved,
  observerArgs,
  sayingChanges,
  serve,
} from "iii-effect";
import {
  ACCOUNTS,
  announce,
  changedOn,
  dueOf,
  holdOf,
  isBack,
  keeping,
  lookedAt,
  refreshAfter,
  roundsOf,
} from "item-pages";
import type { Change, Who } from "item-pages";
import { isAbout } from "item-pages/change";

import {
  ChangeArgs,
  itemsChanged,
  lookForChanges,
} from "../contracts/items-change.ts";
import type { News } from "../contracts/items-change.ts";
import { readItem } from "../contracts/items-read.ts";
import { get, projectAt } from "../requests.ts";
import { note } from "../service.ts";
import { accounts } from "./accounts.ts";
import { idOf } from "./address.ts";
import { deskOf } from "./desk.ts";
import { REFRESH } from "./list-ask.ts";
import { lookAt, MOST, watchedBy } from "./looks.ts";
import type { Watched } from "./looks.ts";
import { openClock } from "./open.ts";
import { asPage } from "./problems.ts";
import { lookAtRows, rowsBy } from "./shown.ts";
import type { Rows } from "./shown.ts";

/** After this long a round begins no other list, in milliseconds; the one it is at may take 20 seconds. */
const ROUND = 90_000;
/** So a round is always over before its call is given up, and before the next one. */
const OVER_WITHIN = "2 minutes";
const DAY = 24 * 60 * 60_000;

/** Tells the pages. How the rows they show stand now is what the next look finds, and no news by then. */
const tellOf = (change: Change) =>
  Effect.gen(function* tellPages() {
    const { shown } = yield* deskOf;
    for (const [id, row] of shown) {
      if (isAbout(id, change)) {
        shown.set(id, { ...row, standing: undefined });
      }
    }
    yield* announce(itemsChanged, change);
  });

const paths = keeping<string>();
/** A project by its path: the functions that run without asking name it by its number. */
const pathOf = (who: Who, project: string) =>
  project.includes("/")
    ? Effect.succeed(project)
    : paths(
        who,
        project,
        { age: DAY, isFixed: true },
        get(
          who.account,
          projectAt(project),
          Schema.Struct({ path_with_namespace: Schema.String })
        ).pipe(
          Effect.map(({ path_with_namespace }) => path_with_namespace),
          asPage(who, { what: `project ${project}` })
        )
      ).pipe(Effect.map(({ value }) => value));

/** What a change was about, as a page names it. Empty where that can't be found out. */
const changeOf = ({ account, by, iid, kind, project }: News) =>
  Effect.gen(function* nameIt() {
    const all = yield* accounts;
    const who = all.find(
      (one) => account === undefined || one.account === account
    );
    if (who === undefined) {
      return { by, items: [], places: [] } satisfies Change;
    }
    const scope = yield* pathOf(who, project);
    const { host } = who;
    return {
      by,
      items:
        iid === undefined || kind === undefined
          ? []
          : [idOf({ host, iid, kind, scope })],
      places: [{ host, scope }],
    } satisfies Change;
  }).pipe(
    sayingChanges("Naming what changed", { say: "kind" }),
    Effect.orElseSucceed((): Change => ({ by, items: [], places: [] }))
  );

/** One list: what was updated in it. Its pages hear, too, that GitLab answers again. */
const lookAtList = (one: Watched, silent: Set<string>) =>
  Effect.gen(function* lookOnce() {
    const { host, key, scope } = one;
    const { answered, items, scopes, wait } = yield* lookAt(
      one,
      (yield* deskOf).looked,
      silent
    );
    yield* lookedAt(key, wait);
    if (items.length > 0) {
      yield* tellOf({
        by: "service",
        items,
        places: scopes.map((each) => ({ host, scope: each })),
      });
    }
    if (yield* isBack(answered)) {
      yield* tellOf({
        by: "service",
        items: [],
        places: scope === undefined ? [] : [{ host, scope }],
      });
    }
    return items.length;
  });

/** The rows on the lists of one account: what a look by the time of the last change misses. */
const lookAtShown = (rows: Rows, silent: Set<string>) =>
  Effect.gen(function* lookOnce() {
    const { host, key, who } = rows;
    const isHeld = (yield* holdOf(who.source, true)) !== undefined;
    const changed =
      isHeld || silent.has(who.source)
        ? []
        : yield* lookAtRows(rows).pipe(
            sayingChanges("Looking at the rows of lists", { say: "kind" }),
            // They are asked again the next time.
            Effect.orElseSucceed(() => [])
          );
    yield* lookedAt(key, yield* refreshAfter([who], REFRESH, true));
    if (changed.length > 0) {
      yield* changedOn(host);
      yield* announce(itemsChanged, {
        by: "service",
        items: changed.map(({ id }) => id),
        places: [...new Set(changed.map(({ scope }) => scope))].map(
          (scope) => ({ host, scope })
        ),
      });
    }
    return changed.length;
  });

/** The lists of one GitLab, one after another, for as long as a round may take. */
const lookOn = (lists: readonly (Rows | Watched)[]) =>
  Effect.gen(function* lookOnHost() {
    const ends = (yield* Clock.currentTimeMillis) + ROUND;
    const silent = new Set<string>();
    let told = 0;
    for (const one of lists) {
      if ((yield* Clock.currentTimeMillis) >= ends) {
        break;
      }
      told += yield* "who" in one
        ? lookAtShown(one, silent)
        : lookAtList(one, silent);
    }
    return told;
  });

/** One look at what is observed and due, as far as each list was read before, the GitLabs side by side. */
const lookAround = Effect.gen(function* lookAround() {
  if (!(yield* isObserved(itemsChanged))) {
    return 0;
  }
  const all = yield* accounts;
  if (yield* isBack([ACCOUNTS.source])) {
    yield* tellOf({ by: "service", items: [], places: [] });
  }
  const observers = yield* observerArgs(itemsChanged, ChangeArgs);
  const { shown } = yield* deskOf;
  const { due, left } = yield* dueOf<Rows | Watched>(
    [...watchedBy(all, observers), ...rowsBy(all, observers, shown)],
    MOST
  );
  yield* note({ lists_left_for_later: left });
  const told = yield* Effect.forEach(
    Map.groupBy(due, ({ host }) => host).values(),
    lookOn,
    { concurrency: "unbounded" }
  );
  return told.reduce((sum, one) => sum + one, 0);
});

export const lookForChangesLive = implement(lookForChanges, ({ news }) =>
  Effect.gen(function* look() {
    if (news === undefined) {
      // Without the accounts there is nothing to look at: the next look asks again.
      const told = yield* lookAround.pipe(
        sayingChanges("Looking for changed items", { say: "kind" }),
        Effect.orElseSucceed(() => 0)
      );
      return { told };
    }
    if (!(yield* isObserved(itemsChanged))) {
      return { told: 0 };
    }
    const change = yield* changeOf(news);
    yield* tellOf(change);
    return { told: change.items.length };
  })
);

/** Each run is an invocation of its own, with its wide event. */
const run = (input: typeof lookForChanges.input.Type) =>
  call(lookForChanges, input, { timeout: OVER_WITHIN }).pipe(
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
  most: MOST,
  round: run({}),
});

/** The event, the function that raises it, and its clocks: for the lists, and for what somebody has open. */
export const itemChanges = Layer.mergeAll(
  Layer.effectDiscard(Effect.forkScoped(telling)),
  Layer.effectDiscard(Effect.forkScoped(looking)),
  Layer.effectDiscard(Effect.forkScoped(openClock(readItem, (asked) => asked)))
).pipe(
  Layer.provideMerge(
    serve(implement(itemsChanged, Effect.succeed), lookForChangesLive)
  )
);
