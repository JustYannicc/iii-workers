// What every call the door makes for an MCP host passes before it runs: a tool, a view's reader,
// an MCP server's tool or reader. Nobody at the door is proven: an MCP host forwards a view's call
// as it forwards the model's, so the door treats each one as an agent's call and asks what the
// agent harness asks, in the same order, each failing closed: agent-guard's pre-call hook, then
// approval-gate's probe `approval::evaluate`, which decides as `approval::gate` does but writes no
// pending record. The door cannot ask a person, so anything but `allow` refuses.
//
// Every refusal and every field it puts on the wide event is a fixed sentence naming only ids:
// a reason from agent-guard or the gate, or another worker's failure text, is never repeated.
import { randomUUID } from "node:crypto";

import { preCall } from "agent-guard/contracts";
import { Clock, Config, Duration, Effect, Exit, Option, Schema } from "effect";
import { call, CallFailed, EvlogLogger } from "iii-effect";

import { approvalEvaluate } from "./engine.ts";

/** The session ids the door asks the hooks under: its own, one per HTTP request. */
export const SESSION_PREFIX = "mcp-apps:";

/** The door's answer when the gate says a person must approve the call. */
export const NEEDS_A_PERSON =
  "This needs a person's approval for this exact call, which the door cannot ask for: do it where the agent harness runs, or in iii's console.";

/** Where the door's calls run: its own namespace, as the SDK routes a call that names none. */
const ownNamespace = Config.String("III_NAMESPACE").pipe(
  Config.withDefault(""),
  Effect.map((named) => (named.trim() === "" ? "default" : named.trim())),
  Effect.orElseSucceed(() => "default")
);

const ID = /^[A-Za-z0-9_.:-]{1,64}$/u;

/** An error code or verdict as the door repeats it: an id, or `unrecognised`. */
export const idOf = (text: string) => (ID.test(text) ? text : "unrecognised");

/** A typed failure as it travelled, `{ _tag, …fields }`: only its tag is read. */
const Tagged = Schema.Struct({ _tag: Schema.String });
const decodeTagged = Schema.decodeUnknownOption(Tagged);

/**
 * A failed call's error code, or a typed failure's tag, never its message or fields; `failed`
 * for a defect.
 */
export const codeOf = <A, E>(exit: Exit.Exit<A, E>) => {
  if (Exit.isSuccess(exit)) {
    return "ok";
  }
  const failure = Option.getOrUndefined(Exit.findErrorOption(exit));
  if (failure instanceof CallFailed) {
    return idOf(failure.code);
  }
  return decodeTagged(failure).pipe(
    Option.match({ onNone: () => "failed", onSome: ({ _tag }) => idOf(_tag) })
  );
};

/** One HTTP request's calls: the door's own session for the hooks, and its one deadline. */
export interface Turn {
  readonly session: string;
  /** When the request's time runs out, in the clock's milliseconds. */
  readonly deadline: number;
  /** The whole request's budget, for the words of a refusal. */
  readonly budget: Duration.Duration;
  /** How long each hook may take, at most; never past the deadline. */
  readonly hook: Duration.Duration;
}

/** The time left before the deadline; none when it has passed. */
export const timeLeft = (turn: Turn) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      const left = turn.deadline - now;
      return left >= 1 ? Option.some(Duration.millis(left)) : Option.none();
    })
  );

/** A hook's limit: its own, or the request's time left when that is shorter. */
interface HookLimit {
  readonly within: Duration.Duration;
  /** Whether it is the request's time left, so reaching it means that the request is out of time. */
  readonly isTheRest: boolean;
}

/**
 * Whether a hook used up the request's time. Told by the limit it ran into, not by the clock: a
 * timer may fire a moment before the clock reaches the deadline.
 */
const usedUpTheTime = <A, E>(limit: HookLimit, answered: Exit.Exit<A, E>) =>
  limit.isTheRest && codeOf(answered) === "TIMEOUT";

/** What `admit` decided: run within the time left, or refuse in a fixed sentence. */
export type Admission =
  | { readonly _tag: "run"; readonly within: Duration.Duration }
  | { readonly _tag: "refused"; readonly text: string };

/**
 * Whether the door may call `functionId` with `args` now, in the door's session (one per HTTP
 * request), and for how long.
 */
export const admit = (functionId: string, args: Schema.Json, turn: Turn) =>
  Effect.gen(function* admitCall() {
    const { session } = turn;
    const log = yield* EvlogLogger;
    const namespace = yield* ownNamespace;
    const callId = randomUUID();
    log.set({ door: { call: callId, session } });
    const ids = `Function ${functionId}, session ${session}, call ${callId}.`;
    const refuse = (text: string): Admission => {
      log.set({ door: { refused: text } });
      return { _tag: "refused", text };
    };
    const outOfTime = () =>
      refuse(
        `Refused: this request's ${Duration.format(turn.budget)} ran out before the call could start, so it never ran. ${ids}`
      );
    // Each hook gets its own limit or the time left, whichever is shorter.
    const hookLimit = timeLeft(turn).pipe(
      Effect.map(
        Option.map((left): HookLimit => ({
          isTheRest: Duration.isLessThanOrEqualTo(left, turn.hook),
          within: Duration.min(left, turn.hook),
        }))
      )
    );

    // 1. agent-guard: a deny refuses; no answer, or no guard running, refuses too.
    const guardLimit = yield* hookLimit;
    if (Option.isNone(guardLimit)) {
      return outOfTime();
    }
    const guarded = yield* Effect.exit(
      call(
        preCall,
        { call: { function_id: functionId, namespace }, session_id: session },
        { timeout: guardLimit.value.within }
      )
    );
    if (
      usedUpTheTime(guardLimit.value, guarded) ||
      Option.isNone(yield* timeLeft(turn))
    ) {
      return outOfTime();
    }
    if (Exit.isFailure(guarded)) {
      const code = codeOf(guarded);
      log.set({ door: { guard: `unanswered: ${code}` } });
      return refuse(
        `Refused: agent-guard did not answer (${code}), and the door runs nothing it has not checked. ${ids}`
      );
    }
    if (guarded.value.decision !== "continue") {
      log.set({ door: { guard: "deny" } });
      return refuse(
        `Refused by agent-guard: it does not let agents call this function here. ${ids}`
      );
    }
    log.set({ door: { guard: "continue" } });

    // 2. approval-gate's probe: allow runs; anything else, or no answer, refuses.
    const gateLimit = yield* hookLimit;
    if (Option.isNone(gateLimit)) {
      return outOfTime();
    }
    const evaluated = yield* Effect.exit(
      call(
        approvalEvaluate,
        {
          arguments: args,
          exact: true,
          function_id: functionId,
          implicit_namespace: namespace,
          namespace,
          session_id: session,
        },
        { timeout: gateLimit.value.within }
      )
    );
    if (usedUpTheTime(gateLimit.value, evaluated)) {
      return outOfTime();
    }
    if (Exit.isFailure(evaluated)) {
      const code = codeOf(evaluated);
      log.set({ door: { gate: `unanswered: ${code}` } });
      return refuse(
        `Refused: approval-gate did not answer (${code}), and the door runs nothing it has not checked. ${ids}`
      );
    }
    const verdict = idOf(evaluated.value.verdict);
    log.set({ door: { gate: verdict } });
    if (verdict === "deny") {
      return refuse(
        `Refused by approval-gate: its rules do not let agents call this function. ${ids}`
      );
    }
    if (verdict !== "allow") {
      return refuse(`${NEEDS_A_PERSON} ${ids}`);
    }
    const left = yield* timeLeft(turn);
    return Option.isNone(left)
      ? outOfTime()
      : ({ _tag: "run", within: left.value } satisfies Admission);
  });
