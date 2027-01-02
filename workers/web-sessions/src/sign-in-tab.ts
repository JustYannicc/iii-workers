// Whether the tab a person signs in in can still be looked at. The hand-off and the looks beside it
// can end in either order, so every look in the tab, also one of the site's check, counts here.
import { Clock, Effect } from "effect";
import { constFalse, constTrue } from "effect/Function";

import type { Tab } from "./browser.ts";
import { lookedAgain } from "./turned-away.ts";

const REFUSED_MS = 10_000;
/** A refusal comes at once. A page that hangs, as behind a dialog, makes a look run out of time. */
const AT_ONCE_MS = 3000;
/** `status` takes twenty seconds at most: looks that hang are not waited for, nor is the list. */
const SETTLES = "17 seconds";
const LISTS = "3 seconds";

export interface SignInTab extends Tab {
  /** While the hand-off waits, only positive evidence of an interruption ends it. */
  readonly interrupted: Effect.Effect<boolean>;
  /** After the hand-off, wait for the page to settle or the tab to be lost. */
  readonly status: Effect.Effect<"closed" | "interrupted" | "open">;
}

/**
 * What the looks last came to. Refusals count from the first of them, without another end between: a
 * page that hangs, a script that failed, or a browser that says what stops it now is no refusal.
 */
type Looks =
  | { readonly end: "unsure" | "worked" }
  | {
      readonly end: "refused";
      readonly latest: number;
      readonly since: number;
    };

export const watchTab = (tab: Tab): SignInTab => {
  let looks: Looks = { end: "worked" };
  /** How many looks have worked, to tell whether one did while another was under way. */
  let worked = 0;
  const probe: Tab["probe"] = (...args) =>
    Effect.gen(function* look() {
      const asked = yield* Clock.currentTimeMillis;
      const before = worked;
      return yield* tab.probe(...args).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            worked += 1;
            looks = { end: "worked" };
          })
        ),
        Effect.tapError(({ refused }) =>
          Effect.gen(function* failed() {
            const now = yield* Clock.currentTimeMillis;
            looks =
              refused !== true || now - asked > AT_ONCE_MS
                ? { end: "unsure" }
                : {
                    end: "refused",
                    latest: now,
                    since: looks.end === "refused" ? looks.since : now,
                  };
          })
        ),
        // One that is given up while it hangs says nothing, and what was known before it is old.
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            if (worked === before) {
              looks = { end: "unsure" };
            }
          })
        )
      );
    });

  const isRefusedLong = () =>
    looks.end === "refused" && looks.latest - looks.since >= REFUSED_MS;
  const isRefusedShortly = () => looks.end === "refused" && !isRefusedLong();
  /** Without a list the browser is gone, and the tab with it. */
  const isThere = tab.listed.pipe(
    Effect.timeoutOrElse({
      duration: LISTS,
      orElse: () => Effect.succeed(false),
    }),
    Effect.orElseSucceed(constFalse)
  );

  const interrupted = Effect.suspend(() =>
    isRefusedLong() ? isThere : Effect.succeed(false)
  ).pipe(
    // A look can have worked while the list was read.
    Effect.map((there) => there && isRefusedLong())
  );

  /** What the looks and the list say now. A look that worked, here or beside it, outweighs the list. */
  const conclusion = Effect.gen(function* concluding() {
    const there = yield* isThere;
    if (looks.end === "worked") {
      return "open" as const;
    }
    if (!there) {
      return "closed" as const;
    }
    return isRefusedLong() ? ("interrupted" as const) : ("open" as const);
  });
  const settled = Effect.gen(function* settling() {
    if (yield* Effect.isSuccess(lookedAgain(probe({})))) {
      return "open" as const;
    }
    // A list that cannot be read now says nothing yet: a look may still work. Asked each time, since
    // the person can close the tab meanwhile.
    const mayBeThere = tab.listed.pipe(Effect.orElseSucceed(constTrue));
    while ((yield* mayBeThere) && isRefusedShortly()) {
      yield* Effect.sleep("1 second");
      yield* Effect.ignore(probe({}));
    }
    return yield* conclusion;
  });
  const status = settled.pipe(
    // The page hangs: it is the person's as long as the tab is there.
    Effect.timeoutOrElse({ duration: SETTLES, orElse: () => conclusion })
  );
  return { ...tab, interrupted, probe, status };
};
