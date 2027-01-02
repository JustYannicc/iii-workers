// How the wait for a person in their sign-in tab ends: they press the button, iii notices that
// they are in, a newer sign-in replaces this one, the tab closes or becomes unreadable, or time runs out.
import { Clock, Deferred, Effect } from "effect";

import type { BrowserFailed, Tab } from "./browser.ts";
import type { SignInTab } from "./sign-in-tab.ts";

/** What the button says, where the browser lets a caller name it. */
const LABEL = "I'm signed in";
/** A wait that ended sooner than any browser's own limit is the end of the sign-in. */
const SHORT_MS = 5000;

/**
 * The button as the browser answers it, or, when it was pressed from outside the tab and the
 * browser does not answer, three seconds later: a page can keep the browser from ever showing its
 * banner, and the browser then never says that the button was pressed.
 */
export const pressable = (tab: Tab) =>
  Effect.gen(function* listening() {
    let pressed = yield* Deferred.make<boolean>();
    return {
      // A press belongs to the hand-off that waits as it is made, whichever waits by its answer.
      confirm: Effect.suspend(() => {
        const mine = pressed;
        return tab.confirm.pipe(
          Effect.tap((went) =>
            went ? Deferred.succeed(mine, true) : Effect.void
          )
        );
      }),
      handoff: (words: string, left: number) =>
        Effect.gen(function* waits() {
          if (left <= 0) {
            return false;
          }
          const mine = yield* Deferred.make<boolean>();
          pressed = mine;
          return yield* tab
            .handoff(words, left, LABEL)
            .pipe(
              Effect.raceFirst(
                Deferred.await(mine).pipe(
                  Effect.tap(() => Effect.sleep("3 seconds"))
                )
              )
            );
        }),
    };
  });

export const waitForEnd = <R>(
  tab: SignInTab,
  handoff: (
    words: string,
    left: number
  ) => Effect.Effect<boolean, BrowserFailed, R>,
  others: Effect.Effect<"interrupted" | "noticed" | "replaced">,
  deadline: number
) => {
  const handedOff = (words: string) =>
    Effect.gen(function* waiting() {
      for (;;) {
        const from = yield* Clock.currentTimeMillis;
        const end = yield* handoff(words, deadline - from).pipe(
          // A browser that did not take the hand-off is asked again while the tab is there.
          Effect.catchTag("BrowserFailed", () =>
            Effect.sleep("2 seconds").pipe(Effect.as("refused" as const))
          )
        );
        if (end === true) {
          return "pressed" as const;
        }
        // Shorter browser waits leave the same request open. Only the last
        // wait ends it, before status runs a script in the page.
        const at = yield* Clock.currentTimeMillis;
        const over = at >= deadline || (end === false && at - from < SHORT_MS);
        if (over) {
          yield* Effect.ignore(tab.confirm);
        }
        const status = yield* tab.status;
        if (status !== "open") {
          return status;
        }
        if (over) {
          return "over" as const;
        }
      }
    });
  // The others run beside all of it: iii goes on looking while the browser is asked again.
  return (words: string) => handedOff(words).pipe(Effect.raceFirst(others));
};
