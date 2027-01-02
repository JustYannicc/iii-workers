// The step of a run that is being served, for the functions only a run's own step may use and for the
// guard, which asks before a call is made. Nothing
// is taken from the call but which conversation it is about: the run has to be under way here, iii's
// own harness has to run its conversation, and that has to hold this very call, unanswered. What the
// step then says or asks is worked out from the run again, never read from the call.
import { Effect, Option, Schema } from "effect";
import { call, EvlogLogger } from "iii-effect";

import { getSession } from "./harness.ts";
import type { Message } from "./message.ts";
import { madeAs, nextOf } from "./next.ts";
import type { NextCall, Result } from "./next.ts";
import { messagesOf, runOfChat, wasStopped } from "./runs.ts";
import { callersChat } from "./session.ts";
import { Store } from "./store.ts";
import type { Run } from "./store.ts";
import { readRun } from "./transcript.ts";
import { triedAgain } from "./tried.ts";

/** What session-manager calls the harness that is iii's own. */
const OWN_HARNESS = "iii";

export interface UnderWay {
  /** What the run's earlier calls answered, by their ids. */
  readonly done: ReadonlyMap<string, Result>;
  readonly next: NextCall;
  readonly run: Run;
}

const Wrapped = Schema.Struct({ function: Schema.String });
const readWrapped = Schema.decodeUnknownOption(Wrapped);

/** The function that the conversation's latest call of this id names. */
const namedBy = (
  messages: readonly Message[],
  callId: string
): string | undefined => {
  const made = messages
    .flatMap(({ content, role }) => (role === "assistant" ? content : []))
    .findLast(({ id, type }) => type === "function_call" && id === callId);
  return Option.getOrUndefined(readWrapped(made?.arguments))?.function;
};

/** The step whose call is open in the run's conversation `chat`; none where it is no run's or has none. */
export const openStepOf = (chat: string) =>
  Effect.gen(function* findStep() {
    const key = runOfChat(chat);
    if (key === undefined) {
      return Option.none<UnderWay>();
    }
    const run = yield* (yield* Store).run(key);
    // One switched off meanwhile does nothing more.
    if (Option.isNone(run) || (yield* wasStopped(run.value))) {
      return Option.none<UnderWay>();
    }
    (yield* EvlogLogger).set({
      automation: { id: key.automation, run: key.id },
    });
    const [session, messages] = yield* Effect.all(
      [
        call(getSession, { session_id: chat }, { timeout: "20 seconds" }),
        messagesOf(chat),
      ],
      { concurrency: "unbounded" }
    ).pipe(
      // Only read, so every failure may be tried again: the run would end over a short outage.
      triedAgain(() => true)
    );
    // One that does not say which harness runs it is refused too.
    if (session?.meta.harness !== OWN_HARNESS) {
      return Option.none<UnderWay>();
    }
    const { open, results } = readRun(messages);
    // An earlier call whose answer was lost stays failed, as it was when the run went on past it.
    const done = new Map([...results].filter(([callId]) => !open.has(callId)));
    const next = nextOf(run.value.steps, run.value.event, done);
    return next.kind !== "call" ||
      !open.has(next.callId) ||
      namedBy(messages, next.callId) !== madeAs(next.function)
      ? Option.none<UnderWay>()
      : Option.some<UnderWay>({ done, next, run: run.value });
  });

/** The run's step that `named` is being called for; none when there is no such call of a run. */
export const stepUnderWay = (named: string) =>
  Effect.gen(function* findCallersStep() {
    const chat = yield* callersChat;
    const found =
      chat === undefined ? Option.none<UnderWay>() : yield* openStepOf(chat);
    return found.pipe(Option.filter(({ next }) => next.function === named));
  });
