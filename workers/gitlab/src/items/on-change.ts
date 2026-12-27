// `gitlab::items::on-change`: told at once after a change through this worker, and when a look at GitLab
// or a watch finds one. It asks GitLab nothing while nobody observes it.
import { createHash } from "node:crypto";

import { Clock, Effect, Layer, Queue, Schema } from "effect";
import {
  call,
  implement,
  isObserved,
  observerArgs,
  raise,
  sayingChanges,
  serve,
} from "iii-effect";
import { keeping } from "item-pages";
import type { Who } from "item-pages";
import { ChangeArgs } from "item-pages/change";
import type { ItemsChanged } from "item-pages/change";

import { itemsChanged, lookForChanges } from "../contracts/items-change.ts";
import type { News } from "../contracts/items-change.ts";
import { get, projectAt } from "../requests.ts";
import { note } from "../service.ts";
import { accounts } from "./accounts.ts";
import { idOf } from "./address.ts";
import { deskOf } from "./desk.ts";
import { lookAt, roundOf } from "./looks.ts";
import type { Watched } from "./looks.ts";
import { asPage } from "./problems.ts";

/** The least between two looks. */
const EVERY = "2 minutes";
/** After this long a round begins no other list, in milliseconds; the one it is at may take 20 seconds. */
const ROUND = 90_000;
/** So a round is always over before its call is given up, and before the next one. */
const OVER_WITHIN = "2 minutes";
const DAY = 24 * 60 * 60_000;

type Change = Pick<ItemsChanged, "by" | "items" | "places">;

/** Tells the pages. One that can't be told now reads again by itself. */
const announce = ({ by, items, places }: Change) =>
  Effect.gen(function* tellPages() {
    const at = new Date(yield* Clock.currentTimeMillis).toISOString();
    const event_id = createHash("sha256")
      .update(JSON.stringify([at, by, items, places]))
      .digest("hex")
      .slice(0, 24);
    yield* raise(itemsChanged, { at, by, event_id, items, places });
  }).pipe(
    sayingChanges("Telling pages of a change", { say: "kind" }),
    Effect.ignore
  );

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

/** The lists of one GitLab, one after another, for as long as a round may take. */
const lookOn = (host: string, lists: readonly Watched[]) =>
  Effect.gen(function* lookOnHost() {
    const { looked, turns } = yield* deskOf;
    const ends = (yield* Clock.currentTimeMillis) + ROUND;
    const silent = new Set<string>();
    let told = 0;
    for (const one of lists) {
      const now = yield* Clock.currentTimeMillis;
      if (now >= ends) {
        break;
      }
      turns.set(one.key, now);
      const { items, scopes } = yield* lookAt(one, looked, silent);
      told += items.length;
      if (items.length > 0) {
        yield* announce({
          by: "service",
          items,
          places: scopes.map((scope) => ({ host, scope })),
        });
      }
    }
    return told;
  });

/** One look at what is observed, as far as each list was read before, the GitLabs side by side. */
const lookAround = Effect.gen(function* lookAround() {
  const { looked, turns } = yield* deskOf;
  if (!(yield* isObserved(itemsChanged))) {
    // Whoever comes next begins with what is there then.
    looked.clear();
    turns.clear();
    return 0;
  }
  const { hosts, left } = roundOf(
    yield* accounts,
    yield* observerArgs(itemsChanged, ChangeArgs),
    turns
  );
  yield* note({ lists_left_for_later: left });
  const told = yield* Effect.forEach(
    hosts,
    ([host, lists]) => lookOn(host, lists),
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
    yield* announce(change);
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

const looking = Effect.gen(function* lookIfObserved() {
  if (yield* isObserved(itemsChanged)) {
    yield* run({});
  } else {
    const { looked, turns } = yield* deskOf;
    looked.clear();
    turns.clear();
  }
  yield* Effect.sleep(EVERY);
}).pipe(Effect.forever);

/** The event, the function that raises it, and its clock. */
export const itemChanges = Layer.mergeAll(
  Layer.effectDiscard(Effect.forkScoped(telling)),
  Layer.effectDiscard(Effect.forkScoped(looking))
).pipe(
  Layer.provideMerge(
    serve(implement(itemsChanged, Effect.succeed), lookForChangesLive)
  )
);
