// A person's Stop. It holds until T3 has it: a run T3 has not shown yet, a T3 that is away and a
// restart of this worker only delay it. It reaches what was at work or waited when it was pressed,
// and the message of the stopped turn; whatever somebody starts later is not its concern.
import { Clock, Effect } from "effect";

import { idFor } from "../ids.ts";
import type { T3Away, T3Refused } from "../t3/failures.ts";
import { BROKE } from "../t3/link.ts";
import type { T3Link } from "../t3/link.ts";
import { isHeld, isOver, remark } from "./chat.ts";
import type { Chat, Stop } from "./chat.ts";
import { entryFromChat, entryOf, messageFromChat } from "./ids.ts";
import { dropStop, keepStop } from "./record.ts";
import { isWaitingBehind, isWorking, runOfMessage } from "./thread.ts";
import type { Run, ThreadView } from "./thread.ts";

/** Said about a message that still waited when a person stopped the agent. */
export const NOT_SENT =
  "Your message was not sent, because you stopped the agent. Send it again if you still want it.";

const openRuns = (view: ThreadView) =>
  new Set(
    [...view.runs.values()].flatMap((run) => (isOver(run) ? [] : [run.id]))
  );

/** Takes note of a Stop pressed now, and of what it is about. */
export const stopNow = (chat: Chat, turnId: string) =>
  Effect.gen(function* stopping() {
    chat.stoppedAt = yield* Clock.currentTimeMillis;
    chat.stop = {
      // An earlier one may still wait for its message.
      entryId:
        (chat.turn?.id === turnId ? chat.turn.entryId : undefined) ??
        chat.stop?.entryId,
      runs: chat.view === undefined ? undefined : openRuns(chat.view),
      turnId,
    };
  });

/** Writes down what is left of it, so that a restart does not lose it. */
export const rememberStop = (chat: Chat) =>
  Effect.gen(function* remembering() {
    const { stop } = chat;
    if (stop !== undefined) {
      yield* keepStop(chat.sessionId, stop);
      stop.isKept = true;
    }
  });

/** T3 took it, or says there is nothing to stop; false when it has to be asked again. */
const isTaken = <R>(asked: Effect.Effect<unknown, T3Away | T3Refused, R>) =>
  asked.pipe(
    Effect.as(true),
    Effect.tapError(({ message }) =>
      Effect.logWarning(`a stop did not reach its run: ${message}`)
    ),
    Effect.catchTags({
      T3Away: () => Effect.succeed(false),
      T3Refused: ({ refusal }) => Effect.succeed(refusal !== BROKE),
    })
  );

/** Stops one run the Stop is about; false while it has to be looked at again. */
const reach = (chat: Chat, link: T3Link, stop: Stop, run: Run) =>
  Effect.gen(function* reaching() {
    const { threadId } = chat;
    if (isWorking(run)) {
      return yield* isTaken(
        link.dispatch({
          commandId: idFor("stop", stop.turnId, run.id),
          // As T3's own Stop: what waits behind the run stays waiting.
          holdQueue: true,
          runId: run.id,
          threadId,
          type: "run.interrupt",
        })
      );
    }
    if (!isWaitingBehind(run)) {
      return true;
    }
    if (entryFromChat(run.userMessageId) === undefined) {
      // Written in T3: it waits there for a person, once the run before it is stopped.
      return isHeld(run);
    }
    const isBack = yield* isTaken(
      link.dispatch({
        commandId: idFor("take-back", run.id),
        runId: run.id,
        threadId,
        type: "queued-run.cancel",
      })
    );
    if (isBack && !chat.deleted) {
      yield* remark(chat, entryOf(run.id, "not-sent"), NOT_SENT);
    }
    return isBack;
  });

/** Carries out what is left of a Stop, as far as `view` shows it. */
export const applyStop = (chat: Chat, view: ThreadView, link: T3Link) =>
  Effect.gen(function* applying() {
    const { stop } = chat;
    if (stop === undefined) {
      return;
    }
    stop.runs ??= openRuns(view);
    if (stop.entryId !== undefined) {
      const own = runOfMessage(view, messageFromChat(stop.entryId));
      if (own !== undefined) {
        stop.runs.add(own.id);
        stop.entryId = undefined;
      }
    }
    for (const id of stop.runs) {
      const run = view.runs.get(id);
      if (run === undefined || (yield* reach(chat, link, stop, run))) {
        stop.runs.delete(id);
      }
    }
    // Another Stop may have come meanwhile.
    if (
      stop.runs.size === 0 &&
      stop.entryId === undefined &&
      chat.stop === stop
    ) {
      chat.stop = undefined;
      if (stop.isKept === true) {
        yield* dropStop(chat.sessionId);
      }
    }
  });
