// One look at what somebody observes on GitLab: the lists that are due, the GitLabs side by side, and what
// their pages are told of it.
import { Clock, Effect } from "effect";
import { isObserved, observerArgs, sayingChanges } from "iii-effect";
import {
  announce,
  changedOn,
  dueOf,
  holdOf,
  lookedAt,
  refreshAfter,
  sourcesOf,
  tellingAccounts,
  tellStanding,
  willPass,
} from "item-pages";
import type { Change, Listed, Looked } from "item-pages";
import { isAbout } from "item-pages/change";

import { ChangeArgs, itemsChanged } from "../contracts/items-change.ts";
import { note } from "../service.ts";
import { accounts } from "./accounts.ts";
import { deskOf } from "./desk.ts";
import { givenLists, REFRESH } from "./list-ask.ts";
import { AGAIN, lookAt, MOST, placeOf, watchedBy } from "./looks.ts";
import type { Watched } from "./looks.ts";
import { lookAtRows, rowsBy } from "./shown.ts";
import type { Rows } from "./shown.ts";

/** After this long a round begins no other list, in milliseconds; the one it is at may take 20 seconds. */
const ROUND = 90_000;

/** Tells the pages. How the rows they show stand now is what the next look finds, and no news by then. */
export const tellOf = (change: Change) =>
  Effect.gen(function* tellPages() {
    const { shown } = yield* deskOf;
    for (const [id, row] of shown) {
      if (isAbout(id, change)) {
        shown.set(id, { ...row, showsUnsettled: false, standing: undefined });
      }
    }
    yield* announce(itemsChanged, change);
  });

const placesOf = ({
  host,
  scope,
}: Pick<Watched, "host" | "scope">): Listed["places"] =>
  scope === undefined ? undefined : [{ host, scope }];

/** What came of a look, and how many items it told of. */
interface Told {
  readonly looked: Looked;
  readonly told: number;
}

/** One list: what was updated in it. */
const lookAtList = (one: Watched, silent: Set<string>) =>
  Effect.gen(function* lookOnce() {
    const { host, key } = one;
    const { answered, failed, items, scopes, wait } = yield* lookAt(
      one,
      (yield* deskOf).looked,
      silent
    );
    // One nobody may see is asked for at its pace: that is no outage.
    yield* lookedAt(key, wait, answered.size > 0 || failed.size === 0);
    if (items.length > 0) {
      yield* tellOf({
        by: "service",
        items,
        places: scopes.map((scope) => ({ host, scope })),
      });
    }
    const looked = {
      answered,
      failed,
      key,
      places: placesOf(one),
      there: one.there.map(({ source }) => source),
    };
    return { looked, told: items.length } satisfies Told;
  });

/** The rows on the lists of one account: what a look by the time of the last change misses. */
const lookAtShown = (rows: Rows, silent: Set<string>) =>
  Effect.gen(function* lookOnce() {
    const { host, key, scopes, who } = rows;
    const isHeld = (yield* holdOf(who.source, true)) !== undefined;
    const found =
      isHeld || silent.has(who.source)
        ? undefined
        : yield* lookAtRows(rows).pipe(
            sayingChanges("Looking at the rows of lists", { say: "kind" }),
            Effect.result
          );
    const isSeen = found?._tag === "Success";
    const isStopped =
      found === undefined ||
      (found._tag === "Failure" && willPass(found.failure));
    // They are asked again the next time.
    const changed = isSeen ? found.success : [];
    const wait = isStopped ? AGAIN : REFRESH;
    yield* lookedAt(key, yield* refreshAfter([who], wait, true), !isStopped);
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
    const source = new Set([who.source]);
    const none = new Set<string>();
    const looked = {
      answered: isSeen ? source : none,
      failed: isStopped ? source : none,
      isExtra: true,
      key,
      places: scopes.map((scope) => ({ host, scope })),
      there: [],
    };
    return { looked, told: changed.length } satisfies Told;
  });

const givenBy = sourcesOf(givenLists);

/**
 * The lists of one GitLab that are due, one after another, for as long as a round may take. `watched` are
 * all that are observed there.
 */
const lookOn = (
  host: string,
  due: readonly (Rows | Watched)[],
  watched: readonly Watched[]
) =>
  Effect.gen(function* lookOnHost() {
    const ends = (yield* Clock.currentTimeMillis) + ROUND;
    const silent = new Set<string>();
    const looks: Told[] = [];
    for (const one of due) {
      if ((yield* Clock.currentTimeMillis) >= ends) {
        break;
      }
      looks.push(
        yield* "who" in one ? lookAtShown(one, silent) : lookAtList(one, silent)
      );
    }
    yield* tellStanding(
      itemsChanged,
      host,
      looks.map(({ looked }) => looked),
      {
        given: yield* givenBy,
        lists: watched.map((one) => ({
          places: placesOf(one),
          sources: one.there.map(({ source }) => source),
        })),
      }
    );
    return looks.reduce((sum, { told }) => sum + told, 0);
  });

/** One look at what is observed and due, as far as each list was read before, the GitLabs side by side. */
export const lookAround = Effect.gen(function* lookAround() {
  if (!(yield* isObserved(itemsChanged))) {
    return 0;
  }
  const all = yield* accounts.pipe(
    tellingAccounts(itemsChanged, givenBy, (found) =>
      found.flatMap(({ failure, source }) =>
        failure === undefined ? [source] : []
      )
    )
  );
  const observers = yield* observerArgs(itemsChanged, ChangeArgs);
  const { looked, shown } = yield* deskOf;
  const watched = watchedBy(all, observers);
  // Whoever comes back to a list begins with what is there then.
  const kept = new Set(
    watched.flatMap((one) => one.there.map((who) => placeOf(one, who)))
  );
  for (const key of looked.keys()) {
    if (!kept.has(key)) {
      looked.delete(key);
    }
  }
  const { due, left } = yield* dueOf<Rows | Watched>(
    [...watched, ...rowsBy(all, observers, shown)],
    MOST
  );
  yield* note({ lists_left_for_later: left });
  const told = yield* Effect.forEach(
    Map.groupBy(due, ({ host }) => host),
    ([host, lists]) =>
      lookOn(
        host,
        lists,
        watched.filter((one) => one.host === host)
      ),
    { concurrency: "unbounded" }
  );
  return told.reduce((sum, one) => sum + one, 0);
});
