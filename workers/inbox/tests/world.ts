import { Effect, Layer, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, CallFailed, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { memoryState } from "iii-effect/state";
import { Failure, notify, NowhereToTell } from "notify/contracts";

import { Access } from "../src/access.ts";
import { raised, refresh, settled } from "../src/contracts.ts";
import { handlers } from "../src/functions.ts";
import { settings } from "../src/settings.ts";
import { needsYouList } from "../src/stock-contracts.ts";

const scopeOf = Schema.decodeUnknownOption(
  Schema.Struct({ scope: Schema.String })
);
const swapped = Schema.decodeUnknownSync(
  Schema.Struct({ swapped: Schema.Boolean })
);
export const request = {
  requestId: "draft",
  title: "Which draft should I keep?",
  choices: ["First", "Last"],
};
export const reply = (id: string, choice = "First") => ({
  id,
  replies: [{ choices: [choice] }],
});
export const reconcile = call(
  refresh,
  {},
  { metadata: { __test_observer: "inbox-needs-you" } }
);
export const browser = "browser:console";
/** As messages answers it, through notify. */
const tooFast = Schema.decodeUnknownSync(Failure)({
  _tag: "TooFast",
  account: "own",
  network: "example",
  retry_after_seconds: 9,
});

export const world = (items: readonly unknown[] = []) => {
  const state = memoryState();
  const events: unknown[] = [];
  const notices: string[] = [];
  /** Every wide event, as the engine would keep it. */
  const logged: unknown[] = [];
  const calls: string[] = [];
  const mode = {
    lostEvent: false,
    beforeWrite: (): Effect.Effect<void> => Effect.void,
    nowhere: false,
    questionMessages: true,
    /** The stored settings have not been read yet, so the defaults hold. */
    settingsUnread: false,
    tooFast: false,
    lost: false,
    missed: false,
    after: (_id: string, _scope: string): Effect.Effect<void> => Effect.void,
  };
  const standins = serve(
    implement(needsYouList, () => Effect.succeed({ items, revision: 0 })),
    implement(notify, ({ title }) => {
      if (mode.nowhere) {
        return Effect.fail(new NowhereToTell({ reason: "No chat" }));
      }
      if (mode.tooFast) {
        return Effect.fail(tooFast);
      }
      notices.push(title);
      return Effect.succeed({ chat: "own", message: "one" });
    })
  );
  const run = async <A, E>(
    worker: string,
    program: Effect.Effect<A, E, IIIWorker>,
    grants = true
  ) =>
    await Effect.runPromise(
      program.pipe(
        Effect.provide(
          Layer.merge(handlers, standins).pipe(
            Layer.provide(
              grants
                ? Layer.succeed(Access)({
                    owners: ["drafts", "other", browser],
                    readers: [browser, "browser:reader"],
                    answerers: [browser],
                  })
                : Layer.empty
            ),
            Layer.provide(
              mode.settingsUnread
                ? settings.layer
                : settings.of({ questionMessages: mode.questionMessages })
            ),
            Layer.provideMerge(
              testLayer({
                name: "inbox",
                onEvent: (event) => {
                  logged.push(event);
                },
                caller: { worker },
                state: (id, payload) => {
                  const result = state(
                    id.replace(/^inbox::state::/u, "state::"),
                    payload
                  );
                  if (
                    id === "inbox::state::compare-and-set" &&
                    result !== undefined
                  ) {
                    return {
                      value: { ...swapped(result.value), durable: true },
                    };
                  }
                  return result;
                },
                intercept: ({ functionId, payload, dispatch }, proceed) => {
                  calls.push(functionId);
                  if (functionId === raised.id || functionId === settled.id) {
                    if (mode.missed) {
                      return Effect.fail(
                        new CallFailed({
                          functionId,
                          code: "function_not_found",
                          message: "Disconnected",
                        })
                      );
                    }
                    events.push({ functionId, payload, dispatch });
                  }
                  if (
                    functionId === "inbox::state::compare-and-set" &&
                    Schema.is(
                      Schema.Struct({
                        value: Schema.Struct({
                          status: Schema.Literal("answered"),
                        }),
                      })
                    )(payload)
                  ) {
                    return mode.beforeWrite().pipe(Effect.andThen(proceed));
                  }
                  if (
                    (functionId === notify.id && mode.lost) ||
                    (functionId === settled.id && mode.lostEvent)
                  ) {
                    return proceed.pipe(
                      Effect.andThen(
                        Effect.fail(
                          new CallFailed({
                            functionId,
                            code: "TIMEOUT",
                            message: "Lost",
                          })
                        )
                      )
                    );
                  }
                  return proceed.pipe(
                    Effect.tap(() =>
                      mode.after(
                        functionId,
                        Option.match(scopeOf(payload), {
                          onNone: () => "",
                          onSome: (value) => value.scope,
                        })
                      )
                    )
                  );
                },
              })
            ),
            Layer.provideMerge(TestClock.layer())
          )
        )
      )
    );
  return { events, logged, mode, notices, run, calls };
};

// Make both writers use the same snapshot, even if one would normally finish first.
export const barrier = (id: string, scope: string) => {
  const both = Promise.withResolvers<boolean>();
  let reads = 0;
  return (functionId: string, actual: string) => {
    if (functionId !== id || actual !== scope) {
      return Effect.void;
    }
    return Effect.promise(async () => {
      reads += 1;
      if (reads === 2) {
        both.resolve(true);
      }
      await both.promise;
    });
  };
};
