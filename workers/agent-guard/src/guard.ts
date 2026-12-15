// The guard: the harness asks it before every function an agent calls, in every session, and it
// answers deny for a function on its list. It reads only the function's id and namespace: the
// hook is registered asking for those two fields, so a call's arguments never reach this worker.
import { Effect, Layer, Ref, Schema } from "effect";
import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  observe,
} from "iii-effect";

import { preCall, status } from "./contracts.ts";
import { firstMatch } from "./globs.ts";
import { markOfFunction } from "./marks.ts";
import { settings } from "./settings.ts";

const denied = (functionId: string, why: string) => ({
  decision: "deny" as const,
  reason: `${functionId} is not for agents on this engine (agent-guard: ${why}). Ask the person to do it, or use a function made for it.`,
});

export const preCallLive = implement(preCall, ({ call: request, session_id }) =>
  Effect.gen(function* decide() {
    const log = yield* EvlogLogger;
    const { deny, readOnlyOnly } = yield* settings.get;
    const namespace = request.namespace ?? undefined;
    const functionId = request.function_id;
    const session = session_id === undefined ? {} : { session: session_id };
    const matched = firstMatch(deny, functionId, namespace);
    if (matched !== undefined) {
      log.set({
        guard: { decision: "deny", function: functionId, matched, ...session },
      });
      return denied(functionId, matched);
    }
    // A function judged by its mark: open only when it says it reads, as the engine has it now.
    const byMark = firstMatch(readOnlyOnly, functionId, namespace);
    if (byMark === undefined) {
      log.set({
        guard: { decision: "continue", function: functionId, ...session },
      });
      return { decision: "continue" as const };
    }
    const mark = yield* markOfFunction(functionId, namespace);
    log.set({
      guard: {
        decision: mark.kind === "read-only" ? "continue" : "deny",
        function: functionId,
        mark: mark.kind,
        matched: byMark,
        ...session,
      },
    });
    return mark.kind === "read-only"
      ? { decision: "continue" as const }
      : denied(
          functionId,
          `${byMark} is open only when marked read-only, and ${mark.why}`
        );
  })
);

/** The engine's own list of observers, as `engine::functions::info` describes it on 0.27.1. */
const listObservers = defineFunction({
  description: "Observers, optionally of one function.",
  id: "engine::observers::list",
  input: Schema.Struct({ function_id: Schema.String }),
  output: Schema.Struct({
    observers: Schema.Array(
      Schema.Struct({
        state: Schema.String,
        target: Schema.Struct({ function_id: Schema.String }),
      })
    ),
  }),
});

/**
 * Whether the hook is in place, as the engine has it now: a flag set at start would still say
 * yes after the observer was disposed or refused. Reported falsy when the engine cannot say.
 */
export const statusLive = (registered: Ref.Ref<boolean>) =>
  implement(status, () =>
    Effect.gen(function* report() {
      const { deny, readOnlyOnly } = yield* settings.get;
      const observers = yield* call(listObservers, {
        function_id: "harness::hook::on-pre-call",
      }).pipe(
        Effect.map(
          ({ observers: all }) =>
            all.filter(
              (o) => o.state === "active" && o.target.function_id === preCall.id
            ).length
        ),
        Effect.orElseSucceed(() => 0)
      );
      return {
        deny: [...deny],
        hooked: observers === 1 && (yield* Ref.get(registered)),
        observers,
        readOnlyOnly: [...readOnlyOnly],
      };
    })
  );

/**
 * The hook, for every session and every function: the list is read at each call, so a change to
 * it applies to the next call. If the guard does not answer in time the harness refuses the call
 * (`fail_closed`). If the guard is not running, the harness has no hook to ask and lets calls
 * through: run it under a supervisor that restarts it, and check `agent-guard::status`.
 */
export const hook = (hooked: Ref.Ref<boolean>) =>
  Layer.effectDiscard(
    Effect.gen(function* register() {
      yield* observe(
        {
          args: {
            functions: ["*"],
            input: ["call.function_id", "call.namespace"],
            on_error: "fail_closed",
            // Before any other pre-call hook, so a deny here is not preceded by a rewrite.
            priority: -1000,
            timeout_ms: 3000,
          },
          function_id: "harness::hook::on-pre-call",
        },
        preCall,
        { id: "agent-guard-pre-call" }
      );
      yield* Ref.set(hooked, true);
    })
  );
