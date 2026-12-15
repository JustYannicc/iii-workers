// The tool calls approval-gate holds for a person, while the door waits for the decision: one
// Deferred per call, released by approval-gate's `approval::on-pending-resolved` event through the
// door's own observer. In memory: a door that restarts forgets them, and their callers time out.
import { randomUUID } from "node:crypto";

import { Context, Deferred, Effect, Layer } from "effect";
import { CurrentInvocation, EvlogLogger, implement, observe } from "iii-effect";

import { approvalResolved } from "./contracts.ts";

/** How a held call left approval-gate's pending list. */
export interface Resolution {
  readonly outcome: string;
  readonly reason: string | undefined;
}

export class HeldCalls extends Context.Service<
  HeldCalls,
  {
    /** The door's observer of approval-gate's event: only its deliveries release a call. */
    readonly observerId: string;
    readonly waiting: Map<string, Deferred.Deferred<Resolution>>;
  }
>()("mcp-apps/HeldCalls") {}

/** The session ids the door asks approval-gate under: its own, one per HTTP request. */
export const SESSION_PREFIX = "mcp-apps:";

export const heldCallsLayer = Layer.sync(HeldCalls, () =>
  HeldCalls.of({
    // A fresh id each start, so no other worker can claim it first.
    observerId: `mcp-apps::approvals::${randomUUID()}`,
    waiting: new Map(),
  })
);

const keyOf = (session: string, callId: string) => `${session}/${callId}`;

/**
 * Wait for the person's decision on a held call: register before asking the gate, so a decision
 * that comes at once is not missed, and forget it whatever happens.
 */
export const expect = (session: string, callId: string) =>
  Effect.gen(function* expectDecision() {
    const { waiting } = yield* HeldCalls;
    const decided = yield* Deferred.make<Resolution>();
    waiting.set(keyOf(session, callId), decided);
    return decided;
  });

export const forget = (session: string, callId: string) =>
  Effect.gen(function* forgetCall() {
    const { waiting } = yield* HeldCalls;
    waiting.delete(keyOf(session, callId));
  });

/** approval-gate's event: an activation of the door's observer names it as the calling function. */
export const RESOLVED_EVENT = "approval::on-pending-resolved";

export const approvalResolvedLive = implement(
  approvalResolved,
  ({ input: event }) =>
    Effect.gen(function* release() {
      const log = yield* EvlogLogger;
      const { observerId, waiting } = yield* HeldCalls;
      const invocation = yield* CurrentInvocation;
      log.set({
        held: { outcome: event.outcome, session: event.session_id },
      });
      // Anyone can call this function; only approval-gate's event, delivered through the door's
      // own observer, may release a call. The engine sets an activation's observer, and names the
      // observed function as its caller (worker `iii-engine` on 0.27.1); only the worker hosting
      // that function may call through the observer itself, and the observer's id is new each start.
      if (
        invocation?.observer !== observerId ||
        invocation.caller?.function !== RESOLVED_EVENT
      ) {
        log.set({
          held: {
            refused:
              `${invocation?.caller?.worker ?? "unnamed"} ${invocation?.caller?.function ?? ""}`.trim(),
          },
        });
        return { released: false };
      }
      const decided = waiting.get(
        keyOf(event.session_id, event.function_call_id)
      );
      if (decided === undefined) {
        return { released: false };
      }
      yield* Deferred.succeed(decided, {
        outcome: event.outcome,
        reason: event.reason ?? undefined,
      });
      return { released: true };
    })
);

/**
 * The door's observer of approval-gate's resolutions, of its own sessions only. A failure to set
 * it up is logged and stops nothing: a held call then waits out the door's timeout and is refused.
 */
export const observeResolutions = Layer.effectDiscard(
  Effect.gen(function* observeApprovals() {
    const { observerId } = yield* HeldCalls;
    yield* observe(
      {
        capture: ["input"],
        filters: { "input.session_id": { $prefix: SESSION_PREFIX } },
        function_id: RESOLVED_EVENT,
      },
      approvalResolved,
      { id: observerId }
    ).pipe(
      Effect.tapError((failed) =>
        Effect.logWarning(
          `the door does not observe approval-gate's resolutions, so a held call is refused when it times out: ${failed.message}`
        )
      ),
      Effect.ignore
    );
  })
);
