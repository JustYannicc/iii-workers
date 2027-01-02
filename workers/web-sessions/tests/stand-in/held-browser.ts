// The browser keeps a request open when the caller stops waiting for its answer.
import { Clock, Deferred, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { implement, serve, testLayer } from "iii-effect";

import {
  act,
  cookiesSet,
  execute,
  functionsInfo,
  handoff,
  handoffConfirm,
  navigate,
  sessionsList,
  start,
  stop,
} from "../../src/browser-contracts.ts";
import { stockBrowser } from "../../src/browser-stock.ts";
import { Browser } from "../../src/browser.ts";
import type { Tab } from "../../src/browser.ts";
import { watchTab } from "../../src/sign-in-tab.ts";
import { pressable, waitForEnd } from "../../src/sign-in-wait.ts";

export const ttlMs = 60_000;
const session_id = "opened";
const id = "our-request";
const held = { detail: "page in use", held: true, ok: false };

export const browser = (older = false) => {
  const calls: string[] = [];
  const stops: number[] = [];
  const warnings: WideEvent[] = [];
  const releaseStop = Deferred.makeUnsafe<undefined>();
  const waiting = Deferred.makeUnsafe<"replaced">();
  const again = Deferred.makeUnsafe<undefined>();
  const answered = Deferred.makeUnsafe<boolean>();
  const olderRequests: Deferred.Deferred<boolean>[] = [];
  const state = {
    open: true,
    asked: false,
    taken: false,
    refused: false,
    stays: false,
    slow: false,
    delayId: false,
    yieldStop: false,
  };
  const busy = () => state.taken || state.asked;
  const worker = serve(
    implement(start, () => Effect.succeed({ session_id })),
    implement(functionsInfo, () =>
      Effect.succeed({
        functions: [
          { request_format: { properties: older ? {} : { handoff_id: {} } } },
        ],
      })
    ),
    implement(handoff, (input) =>
      Effect.gen(function* ask() {
        state.asked = true;
        if (
          (input.handoff_id !== undefined && input.handoff_id !== id) ||
          (older &&
            (input.instructions === undefined || input.timeout_ms === 0))
        ) {
          return yield* Effect.die("wrong request");
        }
        if (state.delayId && input.timeout_ms === 0) {
          yield* Deferred.succeed(waiting, "replaced");
          yield* Effect.sleep(200);
        }
        if (input.timeout_ms > 0) {
          const button = older ? yield* Deferred.make<boolean>() : answered;
          if (older) {
            olderRequests.push(button);
          }
          if (!(yield* Deferred.succeed(waiting, "replaced"))) {
            yield* Deferred.succeed(again, undefined);
          }
          const done = yield* Deferred.await(button).pipe(
            Effect.timeoutOption(input.timeout_ms)
          );
          if (done._tag === "Some") {
            return {
              confirmed: done.value,
              handoff_id: id,
              url: "",
              via: done.value ? "confirm_call" : "cancelled",
            };
          }
          if (older) {
            olderRequests.splice(olderRequests.indexOf(button), 1);
            state.asked = olderRequests.length > 0;
          }
        }
        return { confirmed: false, handoff_id: id, url: "", via: "timeout" };
      })
    ),
    implement(handoffConfirm, (input) => {
      const request = "handoff_id" in input ? input.handoff_id : "by tab";
      calls.push(`confirm ${request}`);
      if (older && "session_id" in input && input.session_id === session_id) {
        const first = olderRequests.shift();
        state.asked = olderRequests.length > 0;
        return first === undefined
          ? Effect.succeed({ ok: false })
          : Deferred.succeed(first, true).pipe(Effect.as({ ok: true }));
      }
      const ok = request === id && state.asked;
      if (ok) {
        state.asked = false;
        return Deferred.succeed(answered, true).pipe(Effect.as({ ok }));
      }
      return Effect.succeed({ ok });
    }),
    implement(stop, (input) =>
      Effect.gen(function* close() {
        calls.push(`stop ${input.session_id}`);
        stops.push(yield* Clock.currentTimeMillis);
        if (state.slow) {
          yield* Deferred.await(releaseStop);
        }
        if (!older && busy()) {
          return held;
        }
        if (state.refused) {
          state.refused = false;
          return { ok: false };
        }
        state.open = state.stays;
        if (!state.open) {
          yield* Deferred.succeed(answered, false);
          for (const request of olderRequests) {
            yield* Deferred.succeed(request, false);
          }
        }
        return { ok: true };
      })
    ),
    implement(sessionsList, () => {
      calls.push("list");
      const other = { handoff_id: "other", instructions: "Sign in" };
      const sessions = [{ session_id: "other-tab", handoffs: [other] }];
      if (state.open) {
        sessions.push({ session_id, handoffs: [other] });
      }
      return Effect.succeed({ sessions });
    }),
    implement(execute, () => {
      calls.push(!older && busy() ? "held" : "look");
      return Effect.succeed(!older && busy() ? held : { ok: true });
    }),
    implement(navigate, () => Effect.succeed({ ...held, url: "" })),
    implement(act, () => Effect.succeed(held)),
    implement(cookiesSet, () => Effect.succeed({ ...held, count: 0 }))
  ).pipe(
    Layer.provideMerge(
      testLayer({
        name: "web-sessions",
        intercept: (request, proceed) =>
          state.yieldStop && request.functionId === stop.id
            ? Effect.andThen(Effect.yieldNow, proceed)
            : proceed,
        onEvent: (event) => {
          if (event.action === "web-sessions::close-tab") {
            warnings.push(event);
          }
        },
      })
    )
  );
  const run = async <A, E>(effect: Effect.Effect<A, E, Browser>) =>
    await Effect.runPromise(
      effect.pipe(
        Effect.provide(
          stockBrowser.pipe(
            Layer.provide(worker),
            Layer.provideMerge(TestClock.layer())
          )
        )
      )
    );
  const open = Effect.gen(function* openTab() {
    return yield* (yield* Browser).open({ visible: true, ttlMs });
  });
  const wait = (tab: Tab, replaced: boolean) =>
    Effect.gen(function* signIn() {
      const button = yield* pressable(tab);
      return yield* waitForEnd(
        watchTab(tab),
        button.handoff,
        replaced ? Deferred.await(waiting) : Effect.never,
        10_000
      )("Sign in");
    });
  const replace = open.pipe(
    Effect.flatMap((tab) => wait(tab, true)),
    Effect.scoped
  );
  return {
    calls,
    open,
    replace,
    run,
    state,
    stops,
    wait,
    warnings,
    noticed: Deferred.await(waiting).pipe(Effect.as("noticed" as const)),
    asked: Deferred.await(waiting),
    askedAgain: Deferred.await(again),
    releaseStop: Deferred.succeed(releaseStop, undefined),
  };
};
