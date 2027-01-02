// A hand-off belongs to the tab that opened it. A person's own hold can outlast it.
import { Clock, Effect, Fiber, Option, Schema } from "effect";
import type { Scope } from "effect";
import { asUnit } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import type {
  handoff,
  handoffConfirm,
  sessionsList,
  stop,
} from "./browser-contracts.ts";
import { BrowserFailed } from "./browser.ts";

type Reply<A> = Effect.Effect<A, CallFailed>;

/** Keep the id even if the sign-in stops waiting before the browser answers. */
export const requestsFor = (
  session_id: string,
  worker: Scope.Scope,
  canResume: Effect.Effect<boolean>,
  askBrowser: (
    input: typeof handoff.input.Type
  ) => Reply<typeof handoff.output.Type>,
  press: (
    input: typeof handoffConfirm.input.Type
  ) => Reply<typeof handoffConfirm.output.Type>
) => {
  // A request on a browser without resumable waits has no id until it ends.
  let pending: { readonly id?: string } | undefined;
  let registering: Effect.Effect<void> = Effect.void;
  let legacy = false;

  const confirm = Effect.gen(function* finish() {
    yield* registering;
    const mine = pending;
    if (mine === undefined) {
      return false;
    }
    const input =
      mine.id === undefined ? { session_id } : { handoff_id: mine.id };
    const out = yield* press(input);
    if (pending === mine) {
      pending = undefined;
    }
    return out.ok;
  }).pipe(
    Effect.mapError(
      () => new BrowserFailed({ reason: "could not end the hand-off" })
    )
  );

  const wait = (instructions: string, timeoutMs: number, label?: string) =>
    Effect.gen(function* ask() {
      const until = (yield* Clock.currentTimeMillis) + timeoutMs;
      const words =
        label === undefined
          ? { instructions }
          : { instructions, confirm_label: label };
      let handoff_id = pending?.id;
      if (handoff_id === undefined && !legacy) {
        legacy = !(yield* canResume);
        if (!legacy) {
          // A zero-length wait returns the id without ending the request. Only this
          // short call outlives a cancelled wait, so release can still get its id.
          const first = yield* Effect.forkIn(
            askBrowser({ ...words, session_id, timeout_ms: 0 }).pipe(
              Effect.tap((out) =>
                Effect.sync(() => {
                  if (
                    out.via === "timeout" &&
                    !out.confirmed &&
                    out.handoff_id !== undefined
                  ) {
                    pending = { id: out.handoff_id };
                  }
                })
              )
            ),
            worker
          );
          registering = Fiber.await(first).pipe(Effect.asVoid);
          const out = yield* Fiber.join(first);
          if (out.confirmed || out.via !== "timeout") {
            return out.confirmed;
          }
          ({ handoff_id } = out);
          legacy = handoff_id === undefined;
        }
      }
      const timeout_ms = until - (yield* Clock.currentTimeMillis);
      if (timeout_ms <= 0) {
        return false;
      }
      const input =
        handoff_id === undefined
          ? { ...words, session_id, timeout_ms }
          : { handoff_id, session_id, timeout_ms };
      // An interrupted wait leaves its button in the browser. An older
      // browser removes it when the wait answers, even on timeout.
      if (legacy) {
        pending = {};
      }
      const mine = pending;
      const out = yield* askBrowser(input);
      if (
        pending === mine &&
        (legacy || out.confirmed || out.via !== "timeout")
      ) {
        pending = undefined;
      }
      return out.confirmed;
    }).pipe(
      Effect.mapError(
        () => new BrowserFailed({ reason: "could not wait for a person" })
      )
    );
  return { wait, confirm };
};

// Browser expiry waits two minutes after a hold. Allow one last check after that.
const GRACE_MS = 120_000 + 5000;

class TabStillOpen extends Schema.TaggedError<TabStillOpen>()(
  "TabStillOpen",
  {}
) {}

/** A stop may be refused or its answer lost. Only absence from the list ends the retries. */
export const closeTab = (
  session_id: string,
  end: Effect.Effect<boolean, BrowserFailed>,
  close: Reply<typeof stop.output.Type>,
  read: Reply<typeof sessionsList.output.Type>,
  expires: number
) =>
  Effect.gen(function* closing() {
    const stopTab = Effect.option(close);
    const list = Effect.option(read);
    let pause = 250;
    let until = expires;
    // The worker waits for this first, bounded call on shutdown. The
    // sign-in itself waits for none of the closing work.
    let result = yield* Effect.uninterruptible(stopTab);
    for (;;) {
      if (
        Option.isSome(result) &&
        result.value.held === true &&
        (yield* end.pipe(Effect.orElseSucceed(() => false)))
      ) {
        yield* stopTab;
      }
      const tabs = yield* list;
      if (Option.isSome(tabs)) {
        const tab = tabs.value.sessions.find(
          (row) => row.session_id === session_id
        );
        if (tab === undefined) {
          return;
        }
        if (
          tab.created_ms !== undefined &&
          tab.ttl_ms !== undefined &&
          tab.ttl_ms !== null
        ) {
          until = tab.created_ms + tab.ttl_ms;
        }
      }
      const left = until + GRACE_MS - (yield* Clock.currentTimeMillis);
      if (left <= 0) {
        // The sign-in's own event has already been emitted.
        yield* Effect.fail(new TabStillOpen()).pipe(
          asUnit("web-sessions::close-tab", {}),
          Effect.ignore
        );
        return;
      }
      yield* Effect.sleep(Math.min(left, pause));
      pause = Math.min(10_000, pause * 2);
      result = yield* stopTab;
    }
  });
