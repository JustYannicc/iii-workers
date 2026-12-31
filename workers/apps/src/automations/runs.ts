// Starting a run and following it. A run is a conversation of iii's own agent harness, whose model is
// this worker (`provider.ts`): so each call passes the guard and the approval gate as an agent's
// does, what needs the person waits for them wherever they answer such things, and a run survives a
// restart of anything. This file keeps the record beside it: what started it, and how it ended.
import { createHash, randomUUID } from "node:crypto";

import { Clock, Effect, Option, Predicate, Schedule } from "effect";
import type { Schema } from "effect";
import {
  call,
  EvlogLogger,
  isObserved,
  saidOnce,
  sayingChanges,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import { changed } from "../contracts.ts";
import { announce } from "./announce.ts";
import { ChatCounts } from "./chat-counts.ts";
import type { Automation, RunRow } from "./contracts.ts";
import { startsChats } from "./definition.ts";
import {
  approvalsPending,
  getSession,
  GO_ON,
  harnessRetry,
  harnessSend,
  harnessStatus,
  harnessStop,
  MODEL,
  PROVIDER,
  sessionMessages,
} from "./harness.ts";
import type { Message } from "./message.ts";
import { calledBy, madeAs } from "./next.ts";
import { awayNow } from "./only-reads.ts";
import { Store } from "./store.ts";
import type { Ended, Run } from "./store.ts";
import { readRun } from "./transcript.ts";

export const PREFIX = "automation";
/** The most calls one run makes. */
const MOST_CALLS = 2000;

/** The conversation of a run. Both ids are of `[a-z0-9-]`, so it reads back. */
export const chatOf = (run: { automation: string; id: string }): string =>
  `${PREFIX}_${run.automation}_${run.id}`;

export const runOfChat = (
  chat: string
): { readonly automation: string; readonly id: string } | undefined => {
  const [prefix, automation, id, ...more] = chat.split("_");
  return prefix === PREFIX &&
    automation !== undefined &&
    id !== undefined &&
    more.length === 0
    ? { automation, id }
    : undefined;
};

/** Who asked for a run: its ids are kept apart, so a run by hand never stands in for an event's. */
export type By = "event" | "hand";

/**
 * The run's id: the same for the same change delivered twice, where the event names the change. Two
 * events may name one change alike, such as a mail that arrived and was labelled at once.
 */
const runIdOf = (
  by: By,
  { trigger }: Automation,
  event: Schema.Json
): string => {
  const named =
    Predicate.hasProperty(event, "event_id") &&
    Predicate.isString(event.event_id)
      ? event.event_id
      : undefined;
  return named === undefined
    ? randomUUID()
    : createHash("sha256")
        .update(
          JSON.stringify([
            by,
            trigger.kind === "event" ? trigger.event : trigger.kind,
            named,
          ])
        )
        .digest("hex")
        .slice(0, 32);
};

const send = (run: Run, message: string, key: string) => {
  const chat = chatOf(run);
  return call(
    harnessSend,
    {
      idempotency_key: key,
      message,
      model: MODEL,
      options: {
        // What its steps name, and nothing else on the engine.
        functions: { allow: calledBy(run.steps).map(madeAs), deny: [] },
        max_turns: MOST_CALLS,
        system_prompt: "A saved automation runs here. No model reads this.",
        system_prompt_strategy: "override",
      },
      provider: PROVIDER,
      session: {
        kind: "automation",
        metadata: {
          // What its steps read stands in it, such as a stranger's mail: for whoever reads chats.
          holds_text_of_others: true,
          started_by: { id: run.automation, name: run.name },
        },
        // On an approval card this is what tells a run from a chat.
        title: `Automation: ${run.name}`,
      },
      session_id: chat,
    },
    { timeout: "20 seconds" }
  );
};

/** Whether a run is from before its automation was last switched off, and so is to end. */
export const isToStop = (run: Run, { stoppedAt }: Automation): boolean =>
  run.stopping !== undefined ||
  (stoppedAt !== undefined && run.startedAt <= stoppedAt);

/** The same, looked up: off counts from the moment it is stored, marked on the run or not. */
export const wasStopped = (run: Run) =>
  Effect.gen(function* lookUpOff() {
    const automation = yield* (yield* Store).automation(run.automation);
    return Option.isNone(automation) || isToStop(run, automation.value);
  });

/**
 * Hands a saved run to the harness, trying until it takes it: the harness starts a key once, so
 * trying again after a lost answer starts nothing twice.
 */
export const handOver = (run: Run) =>
  Effect.gen(function* handOverRun() {
    const store = yield* Store;
    // Looked at before every try: one stopped meanwhile is not begun any more.
    const isDue = yield* store.run(run).pipe(
      Effect.flatMap((found) =>
        Option.isNone(found)
          ? Effect.succeed(false)
          : Effect.map(wasStopped(found.value), (isOff) => !isOff)
      ),
      sayingChanges("looking up a run to start")
    );
    if (isDue) {
      yield* send(run, `Run ${run.name}`, chatOf(run)).pipe(
        // Around this alone, and each run by itself: that one was taken says nothing of another.
        sayingChanges(
          `handing run ${run.id} of ${run.automation} to the harness`
        )
      );
      yield* store
        .taken(run)
        .pipe(sayingChanges("noting that a run was started"));
      if (yield* isObserved(changed)) {
        // By then it did its first steps, or waits for the person, and the page can say so.
        yield* Effect.sleep("2 seconds");
        yield* announce;
      }
    }
  }).pipe(
    Effect.retry(
      Schedule.min([
        Schedule.exponential("1 second"),
        Schedule.spaced("30 seconds"),
      ])
    )
  );

/** A run as it is saved before anything else, since the engine delivers an event once. */
export const newRun = (automation: Automation, event: Schema.Json, by: By) =>
  Effect.gen(function* makeRun() {
    const run: Run = {
      automation: automation.id,
      event,
      id: runIdOf(by, automation, event),
      name: automation.name,
      // Started by hand after it was switched off, however soon after.
      startedAt: Math.max(
        yield* Clock.currentTimeMillis,
        (automation.stoppedAt ?? 0) + 1
      ),
      state: "starting",
      steps: automation.steps,
    };
    (yield* EvlogLogger).set({
      automation: { id: automation.id, run: run.id },
    });
    return run;
  });

/** The harness's ids of what it delivers for a question card: its answer, and that its time is over. */
const ANSWER = /^e_idem_ask~3a/iu;
const EXPIRED = /^e_idem_ask-expiry~3a/iu;

/** Every message of a run's conversation. */
export const messagesOf = (
  chat: string
): Effect.Effect<readonly Message[], CallFailed, IIIWorker> =>
  Effect.gen(function* readMessages() {
    const found: Message[] = [];
    const first = {
      include_image_data: false,
      limit: 200,
      session_id: chat,
    };
    let cursor: string | undefined;
    do {
      const page = yield* call(
        sessionMessages,
        cursor === undefined ? first : { ...first, cursor },
        { timeout: "20 seconds" }
      );
      for (const { entry_id = "", message, origin = null } of page.messages) {
        if (message !== undefined) {
          // The answer of a question card is the person's, though the harness delivers it.
          const byHarness =
            (origin !== null && !ANSWER.test(entry_id)) ||
            EXPIRED.test(entry_id);
          found.push(byHarness ? { ...message, byHarness } : message);
        }
      }
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined);
    return found;
  });

export const SWITCHED_OFF = "It was switched off.";
const STOPPED = "It was stopped.";

/** Whether a run ended before its end, by nobody's wish, and it starts chats: some may be missing. */
const lacksChats = (run: Run, why: string | undefined): boolean =>
  why !== undefined &&
  why !== SWITCHED_OFF &&
  why !== STOPPED &&
  startsChats(run.steps);

/** Writes how a run ended. */
export const finish = (run: Run, why?: string) =>
  Effect.gen(function* finishRun() {
    const at = yield* Clock.currentTimeMillis;
    if (lacksChats(run, why)) {
      // Before its end is written: a stop between the two tells of it twice at worst, never not at all.
      yield* (yield* ChatCounts).leaveOut(run.automation, at, run.id);
    }
    yield* (yield* Store).end(run, at, why);
    yield* announce;
  });

/**
 * Stops a run. From the mark on it makes no call: whatever the harness still asks for, the answer is
 * that the run is over. It is only over once the harness ended the conversation, since a call that
 * waits there for the person would still be made on their yes; one the harness did not take yet is
 * stopped again by `lookAfter`. The harness is asked for one it never told us it has, too.
 */
export const stop = (key: Run, why: string) =>
  Effect.gen(function* stopRun() {
    const marked = yield* (yield* Store).markStopping(key, why);
    if (Option.isSome(marked)) {
      const run = marked.value;
      const stopped = yield* call(
        harnessStop,
        { quiet_deadlines: true, session_id: chatOf(run) },
        { timeout: "10 seconds" }
      ).pipe(sayingChanges("stopping a run in the harness"), Effect.option);
      if (Option.isSome(stopped)) {
        yield* finish(run, run.stopping ?? why);
      }
    }
  });

const MINUTE = 60_000;
/** With an hour between the last ones, about a day. */
const MOST_RETRIES = 30;
/**
 * Failures no later try gets past. Every other one is tried again, also those the harness calls
 * lasting: a router or a worker that starts anew at the wrong moment looks like that to it.
 */
const LASTS = new Set([
  "harness.budget_exceeded",
  "harness.context_overflow",
  "router/context_overflow",
]);

/** Another turn for a run whose last one is over: once for each, however often it is asked for. */
const goOn = (run: Run, turn: string) =>
  send(run, GO_ON, `${chatOf(run)}/${turn}`);

/** Goes on with a run the harness gave up on, more and more seldom, and not for ever. */
const tryAgain = (
  run: Run,
  { failure, turn_id }: NonNullable<typeof harnessStatus.output.Type>
) =>
  Effect.gen(function* tryRunAgain() {
    const code = failure?.code ?? "no reason given";
    const now = yield* Clock.currentTimeMillis;
    const { at = 0, times: before = 0 } = run.retried ?? {};
    const pauseAfter = (times: number) =>
      times === 0 ? 0 : Math.min(2 ** (times - 1), 60) * MINUTE;
    // Long after the last try was due it had got on: this failure is a new one.
    const times = now > at + pauseAfter(before) + 60 * MINUTE ? 0 : before;
    if (LASTS.has(code) || times >= MOST_RETRIES) {
      const away = yield* awayNow(run.steps).pipe(
        saidOnce("a given up run's functions"),
        Effect.map(Option.getOrElse(() => []))
      );
      yield* finish(
        run,
        [`The harness could not go on with it (${code}).`, ...away].join(" ")
      );
      return;
    }
    // A little early counts: it is looked at once a minute.
    if (now < at + pauseAfter(times) - MINUTE / 2) {
      return;
    }
    const store = yield* Store;
    // Counted before anything that may fail: a record nobody can read ends the run too, in the end.
    if (yield* store.keepRetried(run, { at: now, times: times + 1 })) {
      // The turn is over, so a call it left without an answer gets none any more, and a retry would
      // not say so: told to go on, the run takes that call for lost.
      const { isCalling } = readRun(yield* messagesOf(chatOf(run)));
      yield* isCalling
        ? goOn(run, turn_id ?? "")
        : call(harnessRetry, { session_id: chatOf(run) });
    }
  });

/** It got on, or to a step that waits for the person: what goes wrong from here on is new. */
const gotOn = (run: Run) =>
  Effect.gen(function* forgetTroubles() {
    const store = yield* Store;
    if (run.waitsForNothing !== undefined) {
      yield* store.keepWaiting(run, undefined);
    } else if (run.retried !== undefined) {
      yield* store.keepRetried(run, undefined);
    }
  });

/** How long a call may take that nobody is asked about. */
const LONGEST_CALL = 30 * MINUTE;
const LOST =
  "iii stopped while this step's call was being made, and its answer was lost. It may have happened: look before you run it again.";

/**
 * A harness that stops in the middle of a call the person allowed waits for its answer for ever, with
 * nothing left to allow. The call is not made again: the run ends and says so.
 */
const looksLost = (run: Run) =>
  Effect.gen(function* lookForCard() {
    const store = yield* Store;
    const session_id = chatOf(run);
    const { pending } = yield* call(approvalsPending, { session_id });
    if (pending.some((held) => held.session_id === session_id)) {
      yield* gotOn(run);
      return;
    }
    const found = yield* call(harnessStatus, { session_id, verbose: true });
    const calls = (found?.pending_function_calls ?? []).join(" ");
    const now = yield* Clock.currentTimeMillis;
    const waits = run.waitsForNothing;
    if (waits?.calls !== calls) {
      yield* store.keepWaiting(run, { calls, since: now });
    } else if (now - waits.since > LONGEST_CALL) {
      yield* stop(run, LOST);
    }
  });

const QUESTION_LOST =
  "iii stopped hard while this run's question was open, and the question was lost. Run it again to be asked again.";

/**
 * The harness knows nothing of a conversation that was deleted, nor of one whose turn it had not saved
 * when everything stopped hard: `state` saves every few seconds, the conversation itself at once. That
 * one goes on from what stands in it. A call without an answer there may have happened, so it counts as
 * lost and is not made again.
 */
const isForgotten = (run: Run) =>
  Effect.gen(function* lookForConversation() {
    const session_id = chatOf(run);
    if ((yield* call(getSession, { session_id })) === null) {
      yield* finish(run, "Its conversation was deleted.");
      return;
    }
    const messages = yield* messagesOf(session_id);
    if (readRun(messages).question === "waiting") {
      yield* finish(run, QUESTION_LOST);
      return;
    }
    // A key of its own each time: the conversation is longer once this message stands in it.
    yield* goOn(run, `forgotten-${messages.length}`);
  });

/**
 * Looks after a run the harness has: one it gave up on while this worker or the router was away goes
 * on, one whose turn ended early gets another, and one that can no longer go on is over. A run that
 * ended by its own steps has its end written down and is not looked at.
 */
export const lookAfter = (run: Run) =>
  Effect.gen(function* lookAfterRun() {
    const chat = chatOf(run);
    const found = yield* call(harnessStatus, { session_id: chat });
    if (found === null) {
      yield* isForgotten(run);
    } else if (found.status === "cancelled") {
      yield* finish(run, STOPPED);
    } else if (found.status === "failed") {
      yield* tryAgain(run, found);
    } else if (found.status === "completed" && (found.open_asks ?? 0) === 0) {
      // Once per turn that ended, however often it is looked at.
      yield* goOn(run, found.turn_id ?? "");
    } else if (found.status === "awaiting_functions") {
      yield* looksLost(run);
    } else if (found.status !== "running") {
      yield* gotOn(run);
    } else if (run.waitsForNothing !== undefined) {
      yield* (yield* Store).keepWaiting(run, undefined);
    }
  });

type Row = typeof RunRow.Type;

export const rowOfEnded = (run: Ended): Row => {
  const row = {
    automation: run.automation,
    chat: chatOf(run),
    endedAt: run.endedAt,
    run: run.id,
    startedAt: run.startedAt,
    state: run.state,
  };
  if (run.why === SWITCHED_OFF) {
    // The person's own doing, not a failure.
    return { ...row, state: "stopped", why: run.why };
  }
  return run.why === undefined ? row : { ...row, why: run.why };
};

/** A run under way as a person sees it: the harness is asked, since only it knows of a wait. */
export const rowOf = (run: Run) =>
  Effect.gen(function* describeRun() {
    const chat = chatOf(run);
    const row: Row = {
      automation: run.automation,
      chat,
      run: run.id,
      startedAt: run.startedAt,
      state: run.state,
    };
    if (run.stopping !== undefined) {
      const isOff = run.stopping === SWITCHED_OFF;
      const how: Row = { ...row, state: isOff ? "stopped" : "failed" };
      return { ...how, why: run.stopping };
    }
    if (run.state === "starting") {
      return row;
    }
    const status = yield* call(
      harnessStatus,
      { session_id: chat },
      { timeout: "2 seconds" }
    ).pipe(Effect.orElseSucceed(() => null));
    if (status === null) {
      return row;
    }
    const waits =
      (status.open_asks ?? 0) > 0 || status.status === "awaiting_functions";
    return waits ? { ...row, state: "waitingForYou" as const } : row;
  });

/** The latest run of an automation, under way or over; none when it never ran. */
export const lastRunOf = (automation: string) =>
  Effect.gen(function* findLatest() {
    const store = yield* Store;
    const [live, last] = yield* Effect.all(
      [store.live(automation), store.last(automation)],
      { concurrency: "unbounded" }
    );
    const [newest] = live.toSorted((a, b) => b.startedAt - a.startedAt);
    if (
      newest !== undefined &&
      (Option.isNone(last) || newest.startedAt >= last.value.startedAt)
    ) {
      return Option.some(yield* rowOf(newest));
    }
    return last.pipe(Option.map((ended) => rowOfEnded(ended)));
  });

/** The same for a list: one that cannot be read in time is left out, and the list stands. */
export const lastRunShown = (automation: string) =>
  lastRunOf(automation).pipe(
    Effect.timeout("3 seconds"),
    saidOnce(`reading the last run of ${automation}`),
    Effect.map(Option.flatten),
    Effect.catchCause((cause) =>
      Effect.logWarning(
        `The last run of ${automation} cannot be read`,
        cause
      ).pipe(Effect.as(Option.none<Row>()))
    )
  );
