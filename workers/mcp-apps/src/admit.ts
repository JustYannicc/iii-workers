// What every tool call through the door passes before it runs. Nobody at the door is proven: an
// MCP host forwards a view's call as it forwards the model's, so the door treats each one as an
// agent's call and asks what the agent harness asks, in the same order, each failing closed:
// agent-guard's pre-call hook, then approval-gate's `approval::gate`.
import { randomUUID } from "node:crypto";

import { preCall } from "agent-guard/contracts";
import { Config, Deferred, Duration, Effect, Exit, Option } from "effect";
import type { Schema } from "effect";
import { call, CallFailed, EvlogLogger } from "iii-effect";

import { approvalGate, approvalResolve } from "./engine.ts";
import { expect, forget } from "./held.ts";
import type { Resolution } from "./held.ts";
import type { Offered } from "./offer.ts";

/** Where the door's calls run: its own namespace, as the SDK routes a call that names none. */
const ownNamespace = Config.String("III_NAMESPACE").pipe(
  Config.withDefault(""),
  Effect.map((named) => (named.trim() === "" ? "default" : named.trim())),
  Effect.orElseSucceed(() => "default")
);

const codeOf = (cause: unknown) =>
  cause instanceof CallFailed ? cause.code : "failed";

const failureOf = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit)
    ? Option.getOrUndefined(Exit.findErrorOption(exit))
    : undefined;

export interface Timeouts {
  /** How long each hook may take to answer. */
  readonly hook: Duration.Duration;
  /** How long a held call waits for a person; also the call's own limit. */
  readonly call: Duration.Duration;
}

/** One HTTP request's calls: the door's own session id for the hooks, and its limits. */
export interface Turn {
  readonly session: string;
  readonly timeouts: Timeouts;
}

/**
 * Take a held call off the person's list: the door will never run it now. A failure leaves the
 * record to approval-gate's own cleanup.
 */
const withdraw = (session: string, callId: string, timeouts: Timeouts) =>
  call(
    approvalResolve,
    {
      decision: "deny",
      function_call_id: callId,
      reason:
        "not approved in time: the MCP host's call through mcp-apps stopped waiting",
      session_id: session,
    },
    { timeout: timeouts.hook }
  ).pipe(Effect.ignore);

/**
 * Whether `tool` may run with `args`, in the door's session (one per HTTP request): `undefined`
 * when it may, else why not, in words for the MCP host.
 */
export const admit = (tool: Offered, args: Schema.Json, turn: Turn) =>
  Effect.gen(function* admitCall() {
    const { session, timeouts } = turn;
    const log = yield* EvlogLogger;
    const namespace = yield* ownNamespace;
    const callId = randomUUID();
    log.set({ door: { call: callId, session } });

    // 1. agent-guard: a deny refuses; no answer, or no guard running, refuses too.
    const guarded = yield* Effect.exit(
      call(
        preCall,
        {
          call: { function_id: tool.id, namespace },
          session_id: session,
        },
        { timeout: timeouts.hook }
      )
    );
    if (Exit.isFailure(guarded)) {
      const code = codeOf(failureOf(guarded));
      log.set({ door: { guard: `unanswered: ${code}` } });
      return `Refused: agent-guard did not answer (${code}), and the door runs nothing it has not checked.`;
    }
    if (guarded.value.decision === "deny") {
      log.set({ door: { guard: "deny" } });
      return `Refused by agent-guard: ${guarded.value.reason ?? `${tool.id} is not for agents on this engine.`}`;
    }
    log.set({ door: { guard: "continue" } });

    // 2. approval-gate. Registered before asking, so a decision that comes at once is kept, and
    // forgotten however it ends.
    const askGate = (decided: Deferred.Deferred<Resolution>) =>
      Effect.gen(function* askGateFor() {
        const gated = yield* Effect.exit(
          call(
            approvalGate,
            {
              call: {
                arguments: args,
                function_id: tool.id,
                id: callId,
                implicit_namespace: namespace,
                namespace,
              },
              depth: 0,
              point: "pre_call",
              session_id: session,
              turn_id: session,
            },
            { timeout: timeouts.hook }
          )
        );
        if (Exit.isFailure(gated)) {
          const code = codeOf(failureOf(gated));
          // No gate on the engine: what changes nothing runs, anything else waits for one.
          if (code === "function_not_found") {
            log.set({ door: { gate: "absent" } });
            return tool.readOnly
              ? undefined
              : `Refused: ${tool.id} may change things, and no approval-gate runs on this engine to ask a person.`;
          }
          log.set({ door: { gate: `unanswered: ${code}` } });
          return `Refused: approval-gate did not answer (${code}), and the door runs nothing it has not checked.`;
        }
        const { decision, reason } = gated.value;
        log.set({ door: { gate: decision } });
        if (decision === "continue") {
          return;
        }
        if (decision === "deny") {
          return `Refused by approval-gate: ${reason ?? "denied"}`;
        }
        // Held: wait for the person, up to the door's call timeout, never longer, then take the
        // call off the person's list. If the engine interrupts the request first, the same
        // happens; whether it does when the http worker gives up was not seen.
        const resolution = yield* Deferred.await(decided).pipe(
          Effect.timeoutOption(timeouts.call),
          // Detached: the interrupted request has nothing left to wait for it.
          Effect.onInterrupt(() =>
            Effect.forkDetach(withdraw(session, callId, timeouts))
          )
        );
        if (Option.isNone(resolution)) {
          log.set({ door: { held: "timeout" } });
          yield* withdraw(session, callId, timeouts);
          return `Not approved in time: ${tool.id} waited ${Duration.format(timeouts.call)} for a person in approval-gate and did not run. It will not run later.`;
        }
        const { outcome, reason: why } = resolution.value;
        log.set({ door: { held: outcome } });
        if (outcome === "allow") {
          return;
        }
        const said = why === undefined ? "" : `: ${why}`;
        return outcome === "deny"
          ? `Not approved: a person denied ${tool.id} in approval-gate${said}.`
          : `Not approved: ${tool.id} left approval-gate's pending list (${outcome}) without an allow${said}.`;
      });
    return yield* Effect.acquireUseRelease(
      expect(session, callId),
      askGate,
      () => forget(session, callId)
    );
  });
