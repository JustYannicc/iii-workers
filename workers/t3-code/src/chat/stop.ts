// A person's Stop. It holds until T3 has it: a run T3 has not shown yet, a T3 that is away and a
// restart of this worker only delay it. It is about what was sent before it was pressed; whatever
// somebody starts later goes on.
import { Clock, Effect, Schedule } from "effect";

import { idFor } from "../ids.ts";
import type { T3Away, T3Refused } from "../t3/failures.ts";
import { BROKE } from "../t3/link.ts";
import type { T3Link } from "../t3/link.ts";
import { isHeld, isOver, say } from "./chat.ts";
import type { Chat, Stop } from "./chat.ts";
import { entryFromChat, entryOf, isMadeHere, messageFromChat } from "./ids.ts";
import { dropStop, keepStop } from "./record.ts";
import { isWaitingBehind, isWorking, runOfMessage } from "./thread.ts";
import type { Run, ThreadView } from "./thread.ts";

/** Said about a message that still waited when a person stopped the agent. */
export const NOT_SENT =
  "Your message was not sent, because you stopped the agent. Send it again if you still want it.";

const isOpen = (run: Run) => !isOver(run) && !isHeld(run);

/** Takes note of a Stop pressed now, and of what it is about. */
export const stopNow = (chat: Chat, turnId: string) =>
  Effect.gen(function* stopping() {
    const at = yield* Clock.currentTimeMillis;
    chat.stoppedAt = at;
    chat.stop = {
      at,
      isBlind: chat.view === undefined,
      left: new Set(),
      // An earlier one may still wait for its message.
      entryId:
        (chat.turn?.id === turnId ? chat.turn.entryId : undefined) ??
        chat.stop?.entryId,
      runs: new Set(
        [...(chat.view?.runs.values() ?? [])].flatMap((run) =>
          isOpen(run) ? [run.id] : []
        )
      ),
      settled: new Set(),
      turnId,
    };
  });

/** Writes it down, so that a restart does not lose it. */
export const rememberStop = (chat: Chat) =>
  Effect.gen(function* remembering() {
    const { stop } = chat;
    if (stop === undefined) {
      return;
    }
    yield* keepStop(chat.sessionId, stop);
    if (chat.stop === undefined) {
      // Carried out while it was being written down.
      yield* dropStop(chat.sessionId);
    }
  });

/** T3 took it or refused it; false when T3 did not answer and has to be asked again. */
const answered = <R>(asked: Effect.Effect<unknown, T3Away | T3Refused, R>) =>
  asked.pipe(
    Effect.as("taken" as const),
    Effect.tapError(({ message }) =>
      Effect.logWarning(`a stop did not reach its run: ${message}`)
    ),
    Effect.catchTags({
      T3Away: () => Effect.succeed("open" as const),
      T3Refused: ({ refusal }) =>
        Effect.succeed(
          refusal === BROKE ? ("open" as const) : ("refused" as const)
        ),
    })
  );

/** Whether the Stop is about this run: one it was pressed for, or T3 going on with one by itself. */
const isMeant = ({ at, isBlind, left, runs }: Stop, run: Run) =>
  !left.has(run.id) &&
  (runs.has(run.id) ||
    runs.has(run.restartContinuationOfRunId ?? "") ||
    (isBlind &&
      run.requestedAt !== undefined &&
      Date.parse(run.requestedAt) <= at));

/**
 * How long T3 may take to go on by itself with a run its own restart ended. Its tries are at most
 * three minutes apart.
 */
const GOES_ON = 600_000;

/**
 * Whether T3 may still go on with a run by itself: one that is over, but not by this Stop. That
 * includes a completed one, whose work in the background T3 still waited for.
 */
const mayGoOn = (stop: Stop, view: ThreadView) =>
  [...stop.runs].some((id) => {
    const run = view.runs.get(id);
    return run !== undefined && isOver(run) && !stop.settled.has(id);
  });

/** Messages written in T3 that wait behind a run. */
const waitingThere = (view: ThreadView) =>
  [...view.runs.values()].filter(
    (run) =>
      isWaitingBehind(run) && entryFromChat(run.userMessageId) === undefined
  );

/**
 * Asks T3 to stop one run, once for each state it is in: T3 may start a message that waited while
 * it is being taken back, and then it is a run to interrupt.
 */
const reach = (
  chat: Chat,
  view: ThreadView,
  link: T3Link,
  stop: Stop,
  run: Run
) =>
  Effect.gen(function* reaching() {
    const { threadId } = chat;
    const state = `${run.id} ${run.status}`;
    const isWaiting = isWaitingBehind(run);
    if (stop.settled.has(run.id) || stop.settled.has(state)) {
      return;
    }
    if (isWaiting && entryFromChat(run.userMessageId) === undefined) {
      // Written in T3: it waits there for a person, once the run before it is stopped.
      return;
    }
    const answer = yield* answered(
      link.dispatch(
        isWaiting
          ? {
              commandId: idFor("take-back", stop.turnId, run.id),
              runId: run.id,
              threadId,
              type: "queued-run.cancel",
            }
          : {
              commandId: idFor("stop", stop.turnId, state),
              // As T3's own Stop: what waits behind the run stays waiting.
              holdQueue: true,
              runId: run.id,
              threadId,
              type: "run.interrupt",
            }
      )
    );
    if (answer === "open") {
      return;
    }
    stop.settled.add(answer === "taken" ? run.id : state);
    if (answer === "taken" && !isWaiting) {
      // T3 holds them from the same moment on.
      for (const { id } of waitingThere(view)) {
        stop.left.add(id);
      }
    }
    const own = entryFromChat(run.userMessageId) ?? "";
    const note = entryOf(own, "not-sent");
    if (
      answer === "taken" &&
      isWaiting &&
      !chat.deleted &&
      // Once for each message that was written here; T3 can name any number of others so.
      !isMadeHere(own) &&
      chat.shown?.has(own) === true &&
      !chat.shown.has(note)
    ) {
      yield* say(chat, note, NOT_SENT);
    }
  });

/** What the Stop is about in `view`, still open; what is found on the way is noted in it. */
const openOnes = (stop: Stop, view: ThreadView) => {
  if (stop.entryId !== undefined) {
    const own = runOfMessage(view, messageFromChat(stop.entryId));
    if (own !== undefined) {
      stop.runs.add(own.id);
      stop.entryId = undefined;
    }
  }
  const open: Run[] = [];
  // In T3's order, so that a run that goes on with one that went on is found as well.
  for (const run of [...view.runs.values()].toSorted(
    (one, other) => one.ordinal - other.ordinal
  )) {
    if (isHeld(run)) {
      stop.left.add(run.id);
    } else if (isMeant(stop, run)) {
      stop.runs.add(run.id);
      if (isOpen(run)) {
        open.push(run);
      }
    }
  }
  return open;
};

/**
 * Carries out a Stop as far as `view` shows it. It is over when nothing it is about is open, nor may
 * be taken up again by T3 itself.
 */
export const applyStop = (chat: Chat, view: ThreadView, link: T3Link) =>
  Effect.gen(function* applying() {
    const { stop } = chat;
    if (stop === undefined) {
      return;
    }
    const now = yield* Clock.currentTimeMillis;
    const isExpired = stop.until !== undefined && now >= stop.until;
    const { size } = stop.left;
    const open = isExpired ? [] : openOnes(stop, view);
    for (const run of open) {
      yield* reach(chat, view, link, stop, run);
    }
    if (open.length > 0) {
      stop.until = undefined;
    } else if (!isExpired && mayGoOn(stop, view)) {
      stop.until ??= now + GOES_ON;
    }
    // Another Stop may have come meanwhile.
    if (chat.stop !== stop) {
      return;
    }
    if (
      isExpired ||
      (open.length === 0 &&
        stop.until === undefined &&
        stop.entryId === undefined)
    ) {
      chat.stop = undefined;
      yield* dropStop(chat.sessionId);
    } else if (stop.left.size > size) {
      yield* rememberStop(chat);
    }
  });

/** How long a new message waits for the Stop before it: the harness waits ten seconds for both. */
const PATIENCE = "3 seconds";

/**
 * Lets a Stop reach T3 before the person's next message does: T3 would hand that one to the very
 * run that is about to be stopped.
 */
export const stopFirst = (chat: Chat) =>
  Effect.sync(() => {
    const { stop, view } = chat;
    return (
      stop === undefined ||
      (view !== undefined &&
        [...view.runs.values()].every(
          (run) =>
            !isWorking(run) || !isMeant(stop, run) || stop.settled.has(run.id)
        ))
    );
  }).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("100 millis"),
      until: (isDone) => isDone,
    }),
    Effect.timeoutOption(PATIENCE),
    Effect.asVoid
  );
