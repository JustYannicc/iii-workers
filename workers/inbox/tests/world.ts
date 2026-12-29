import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, CallFailed, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { memoryState } from "iii-effect/state";
import {
  delivery,
  DeliveryPending,
  DeliveryUnknown,
  Failure,
  NotificationLinkRefused,
  notify,
  NowhereToTell,
  OutboxUnavailable,
  withdraw,
} from "notify/contracts";
import { onTestFinished } from "vitest";

import { Access } from "../src/access.ts";
import { ChatNotice } from "../src/chat-notice.ts";
import { raised, refresh, settled } from "../src/contracts.ts";
import { listPending } from "../src/decide/gate.ts";
import { OpenPage } from "../src/decide/place.ts";
import { handlers } from "../src/functions.ts";
import { OpensWith } from "../src/opens.ts";
import type { Opens } from "../src/opens.ts";
import { settings } from "../src/settings.ts";
import { askList, getPending, needsYouList } from "../src/stock-contracts.ts";
import type { AskEntry } from "../src/stock-contracts.ts";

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

const DECISION_PAGE: Opens = { heldCalls: "page" };

export const world = (items: readonly unknown[] = []) => {
  const state = memoryState();
  /** Where the page keeps which call each of its links names. */
  const folder = mkdtempSync(path.join(tmpdir(), "inbox-links-"));
  onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  const events: unknown[] = [];
  const notices: string[] = [];
  /** Every wide event, as the engine would keep it. */
  const logged: unknown[] = [];
  const deliveries: (typeof notify.input.Type)[] = [];
  const calls: string[] = [];
  /** The ids notify was asked to take back, in order. */
  const withdrawn: string[] = [];
  /** The agents' questions as the harness keeps them. */
  const asks: AskEntry[] = [];
  const mode = {
    lostEvent: false,
    beforeWrite: (): Effect.Effect<void> => Effect.void,
    nowhere: false,
    /** Runs while notify has a message in hand. */
    whileNotifying: (): Effect.Effect<void> => Effect.void,
    questionMessages: true,
    /** The operator says that chats tell of their own cards. */
    chatNotice: false,
    ownClickMinutes: 3,
    /** How long the first message waits. None here, so that a test sweeps when it likes. */
    waitSeconds: 0,
    reminderMinutes: 5,
    /** The stored settings have not been read yet, so the defaults hold. */
    settingsUnread: false,
    /** The harness does not say what waits. */
    listDown: false,
    /** The gate does not answer. */
    gateDown: false,
    /** The rows of the gate's list, when it has one. */
    listed: Option.none<readonly unknown[]>(),
    /** The gate never answers when asked for its list. */
    slowList: false,
    /** There is no gate that has a list. */
    noList: false,
    /** What a tap on a message opens. */
    opens: DECISION_PAGE,
    /** No page where a held call is decided. */
    pageOff: false,
    /** Runs while someone waits for a gate that will not answer. */
    beforeGateFails: (): Effect.Effect<void> => Effect.void,
    /** What the gate says of the call instead. */
    held: {},
    /** The gate no longer holds the call. */
    settled: false,
    /** Of these calls alone. */
    over: new Set<string>(),
    unknown: false,
    /** The ids of messages a restart after they were accepted may have lost. */
    lostIds: new Set<string>(),
    outboxDown: false,
    whileWithdrawing: (): Effect.Effect<void> => Effect.void,
    tooFast: false,
    /** When the gate says the held call was asked. */
    askedAt: 1000,
    pending: false,
    linkRefused: false,
    lost: false,
    missed: false,
    /** Runs after each time the gate was asked about the call. */
    afterHeld: (): Effect.Effect<void> => Effect.void,
    after: (_id: string, _scope: string): Effect.Effect<void> => Effect.void,
  };
  const answerOf = (notice: typeof notify.input.Type) => {
    const { link, title } = notice;
    deliveries.push(notice);
    if (mode.linkRefused && link !== undefined) {
      return Effect.fail(new NotificationLinkRefused({}));
    }
    if (mode.outboxDown) {
      return Effect.fail(new OutboxUnavailable({}));
    }
    if (mode.pending) {
      return Effect.fail(new DeliveryPending({}));
    }
    if (mode.unknown) {
      return Effect.fail(new DeliveryUnknown({}));
    }
    if (mode.nowhere) {
      return Effect.fail(new NowhereToTell({ reason: "No chat" }));
    }
    if (mode.tooFast) {
      return Effect.fail(tooFast);
    }
    notices.push(title);
    return Effect.succeed({ chat: "own", message: "one" });
  };
  const standins = serve(
    implement(needsYouList, () =>
      Effect.suspend(() =>
        mode.listDown
          ? Effect.die("The harness is down")
          : Effect.succeed({ items, revision: 0 })
      )
    ),
    implement(askList, ({ state: wanted }) =>
      Effect.sync(() => ({
        entries: asks.filter((entry) => entry.state === wanted),
      }))
    ),
    implement(getPending, ({ function_call_id, session_id }) =>
      Effect.suspend(() => {
        if (mode.gateDown) {
          return mode
            .beforeGateFails()
            .pipe(Effect.andThen(Effect.die("The gate is down")));
        }
        return Effect.succeed(
          mode.settled || mode.over.has(function_call_id)
            ? null
            : {
                pending: {
                  arguments_excerpt: {},
                  depth: 0,
                  function_call_id,
                  function_id: "chat::send",
                  kind: "function" as const,
                  pending_at: mode.askedAt,
                  session_id,
                  turn_id: "t",
                  ...mode.held,
                },
              }
        ).pipe(Effect.tap(() => mode.afterHeld()));
      })
    ),
    implement(listPending, () =>
      Effect.suspend(() =>
        Option.isNone(mode.listed) || mode.gateDown
          ? Effect.die("The gate has no list")
          : Effect.succeed({ pending: mode.listed.value })
      )
    ),
    implement(delivery, ({ deliveryId }) =>
      Effect.gen(function* receiptOf() {
        if (mode.outboxDown) {
          return yield* new OutboxUnavailable({});
        }
        if (mode.lostIds.has(deliveryId)) {
          return { status: "possibly_lost" } as const;
        }
        const known = deliveries.some((each) => each.deliveryId === deliveryId);
        return { status: known ? "accepted" : "unknown_id" } as const;
      })
    ),
    implement(withdraw, ({ deliveryId }) =>
      Effect.gen(function* takeBack() {
        withdrawn.push(deliveryId);
        yield* mode.whileWithdrawing();
        if (mode.outboxDown) {
          return yield* new OutboxUnavailable({});
        }
        const known = deliveries.some((each) => each.deliveryId === deliveryId);
        return { status: known ? "withdrawn" : "unknown_id" } as const;
      })
    ),
    implement(notify, (notice) =>
      mode.whileNotifying().pipe(Effect.andThen(() => answerOf(notice)))
    )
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
            Layer.provide(Layer.succeed(ChatNotice, mode.chatNotice)),
            Layer.provide(Layer.succeed(OpensWith, mode.opens)),
            Layer.provide(
              Layer.succeed(
                OpenPage,
                mode.pageOff
                  ? Option.none()
                  : Option.some({ folder, origin: "https://page.example.org" })
              )
            ),
            Layer.provide(
              mode.settingsUnread
                ? settings.layer
                : settings.of({
                    ownClickMinutes: mode.ownClickMinutes,
                    questionMessages: mode.questionMessages,
                    reminderMinutes: mode.reminderMinutes,
                    waitSeconds: mode.waitSeconds,
                  })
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
                  if (functionId === listPending.id && mode.noList) {
                    return Effect.fail(
                      new CallFailed({
                        code: "function_not_found",
                        functionId,
                        message: "no such function",
                      })
                    );
                  }
                  if (functionId === listPending.id && mode.slowList) {
                    return Effect.never;
                  }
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
  return {
    asks,
    calls,
    deliveries,
    events,
    folder,
    logged,
    mode,
    notices,
    run,
    withdrawn,
  };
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
