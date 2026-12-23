// How the wait for a person in their sign-in tab ends: they press the button, iii notices that
// they are in, a newer sign-in replaces this one, the tab is closed, or the time is up.
import { Clock, Deferred, Effect } from "effect";

import type { Tab } from "./browser.ts";

/** What the button says, where the browser lets a caller name it. */
const LABEL = "I'm signed in";
/** Any shorter wait that ended without the person is the end of the sign-in. */
const LONG_MS = 60_000;

/** Whether the tab is still there to look at. */
export const isOpen = (tab: Tab) => tab.probe({}).pipe(Effect.isSuccess);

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

export const waitForEnd = <E, R>(
  tab: Tab,
  handoff: (words: string, left: number) => Effect.Effect<boolean, E, R>,
  others: Effect.Effect<"noticed" | "replaced">,
  deadline: number
) =>
  Effect.fnUntraced(function* waiting(words: string) {
    for (;;) {
      const from = yield* Clock.currentTimeMillis;
      const end = yield* handoff(words, deadline - from).pipe(
        Effect.raceFirst(others)
      );
      if (end !== false) {
        return end === true ? "pressed" : end;
      }
      if (!(yield* isOpen(tab))) {
        return "closed";
      }
      // The browser ends every wait at a limit of its own, which can be shorter than ours.
      const at = yield* Clock.currentTimeMillis;
      if (at - from < LONG_MS || at >= deadline) {
        return "over";
      }
    }
  });
