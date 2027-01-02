// Whether a call that the harness is about to make is the open step of a run that reads mail, tickets
// or a calendar. agent-guard asks, and lets it pass where no other turn without a person may. The yes is for
// this one call, once, and only while the automation is the one the person confirmed.
import { Effect, Option } from "effect";
import { call, callerIs, EvlogLogger, implement } from "iii-effect";

import { settings } from "../settings.ts";
import { canonical, sumOf } from "./confirmed.ts";
import { openStep } from "./contracts.ts";
import { harnessStatus } from "./harness.ts";
import { isPrivateRead } from "./private-reads.ts";
import { runProblems } from "./private-run.ts";
import { Store } from "./store.ts";
import type { Run } from "./store.ts";
import { openStepOf } from "./under-way.ts";

const GUARD = "agent-guard";
/** The guard waits a second, and takes no answer for a no. */
const LONGEST = "900 millis";
/** What the harness calls its own namespace, which a step leaves out. */
const OWN_NAMESPACE = "default";

type Asked = typeof openStep.input.Type;
type Answer = typeof openStep.output.Type;

const closed: Answer = { open: false };

const calledAs = ({ function_id: id, namespace }: Asked): string =>
  namespace === undefined || namespace === null || namespace === OWN_NAMESPACE
    ? id
    : `${namespace}/${id}`;

/** Whether the saved automation and the run's copy of it are both what the person confirmed. */
const isConfirmed = (run: Run) =>
  Effect.gen(function* compareSums() {
    const saved = Option.getOrUndefined(
      yield* (yield* Store).automation(run.automation)
    );
    return (
      saved?.confirmed !== undefined &&
      run.trigger !== undefined &&
      saved.confirmed === sumOf(saved) &&
      saved.confirmed === sumOf({ ...run, trigger: run.trigger })
    );
  });

/** Whether this is the turn that runs in the chat, by the harness's own word. */
const isItsTurn = ({ session_id, turn_id }: Asked) =>
  call(harnessStatus, { session_id }).pipe(
    Effect.map((found) => found?.turn_id === turn_id)
  );

const look = (asked: Asked) =>
  Effect.gen(function* lookAtStep() {
    const found = Option.getOrUndefined(yield* openStepOf(asked.session_id));
    if (found === undefined) {
      return closed;
    }
    const { next, run } = found;
    const isThisCall =
      isPrivateRead(next.function) &&
      next.callId === asked.function_call_id &&
      next.function === calledAs(asked) &&
      canonical(next.payload) === canonical(asked.arguments);
    if (!isThisCall || run.revision === undefined) {
      return closed;
    }
    // The shipped settings would say that it only reads, whatever the person chose.
    const isFine =
      (yield* settings.loaded) &&
      runProblems(run).length === 0 &&
      (yield* isConfirmed(run)) &&
      (yield* isItsTurn(asked));
    // Last, since it is kept: this call gets no second yes.
    if (!isFine || !(yield* (yield* Store).allow(run, next.callId))) {
      return closed;
    }
    (yield* EvlogLogger).set({
      automation: {
        allowedBy: "the saved definition",
        id: run.automation,
        step: next.step,
      },
    });
    const { onlyReads } = yield* settings.get;
    return {
      automation: run.automation,
      only_reads: onlyReads,
      open: true,
      revision: run.revision,
    } satisfies Answer;
  });

export const openStepLive = implement(openStep, (asked) =>
  Effect.gen(function* answerGuard() {
    const isGuard = yield* callerIs((worker) => worker === GUARD);
    const answer = isGuard
      ? yield* look(asked).pipe(
          Effect.timeout(LONGEST),
          Effect.orElseSucceed(() => closed)
        )
      : closed;
    (yield* EvlogLogger).set({
      automation: { chat: asked.session_id, isGuard, open: answer.open },
    });
    return answer;
  })
);
