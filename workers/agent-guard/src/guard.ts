// The guard: the harness asks it before every function an agent calls, in every session, and it
// answers deny for a function on its list. It reads only the function's id and namespace: the
// hook is registered asking for those two fields, so a call's arguments never reach this worker.
import { Effect, Layer, Ref } from "effect";
import { EvlogLogger, implement, observe } from "iii-effect";

import { preCall, status } from "./contracts.ts";
import { firstMatch } from "./globs.ts";
import { settings } from "./settings.ts";

export const preCallLive = implement(preCall, ({ call, session_id }) =>
  Effect.gen(function* decide() {
    const log = yield* EvlogLogger;
    const { deny } = yield* settings.get;
    const namespace = call.namespace ?? undefined;
    const matched = firstMatch(deny, call.function_id, namespace);
    log.set({
      guard: {
        decision: matched === undefined ? "continue" : "deny",
        function: call.function_id,
        ...(matched === undefined ? {} : { matched }),
        ...(session_id === undefined ? {} : { session: session_id }),
      },
    });
    return matched === undefined
      ? { decision: "continue" as const }
      : {
          decision: "deny" as const,
          reason: `${call.function_id} is not for agents on this engine (agent-guard: ${matched}). Ask the person to do it, or use a function made for it.`,
        };
  })
);

export const statusLive = (hooked: Ref.Ref<boolean>) =>
  implement(status, () =>
    Effect.gen(function* report() {
      const { deny } = yield* settings.get;
      return { deny: [...deny], hooked: yield* Ref.get(hooked) };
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
