// `gitlab::items::on-change`: told at once after a change through this worker, and when a look at GitLab
// or a watch finds one. It asks GitLab nothing while nobody observes it.
import { Effect, Layer, Queue, Schema } from "effect";
import { call, implement, isObserved, sayingChanges, serve } from "iii-effect";
import { keeping, roundsOf } from "item-pages";
import type { Change, Who } from "item-pages";

import {
  ChangeArgs,
  itemsChanged,
  lookForChanges,
} from "../contracts/items-change.ts";
import type { News } from "../contracts/items-change.ts";
import { readItem } from "../contracts/items-read.ts";
import { get, projectAt } from "../requests.ts";
import { accounts } from "./accounts.ts";
import { idOf } from "./address.ts";
import { deskOf } from "./desk.ts";
import { MOST } from "./looks.ts";
import { openClock } from "./open.ts";
import { asPage } from "./problems.ts";
import { lookAround, tellOf } from "./round.ts";

/** So a round is always over before its call is given up, and before the next one. */
const OVER_WITHIN = "2 minutes";
const DAY = 24 * 60 * 60_000;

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
