// Starting a run and following it. A run is a conversation of iii's own agent harness, whose model is
// this worker (`provider.ts`): so each call passes the guard and the approval gate as an agent's
// does, what needs the person waits for them wherever they answer such things, and a run survives a
// restart of anything. This file keeps the record beside it: what started it, and how it ended.
import { createHash, randomUUID } from "node:crypto";

import { Clock, Effect, Option, Predicate, Schedule } from "effect";
import type { Schema } from "effect";
import { call, EvlogLogger } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import type { Automation, RunRow } from "./contracts.ts";
import { everyStep } from "./definition.ts";
import type { Step } from "./definition.ts";
import {
  harnessRetry,
  harnessSend,
  harnessStatus,
  MODEL,
  PROVIDER,
  sessionMessages,
} from "./harness.ts";
import { functionOf } from "./next.ts";
import { Store } from "./store.ts";
import type { Run } from "./store.ts";
import type { Message } from "./transcript.ts";

const PREFIX = "automation";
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

/** The run's id: the same for the same change delivered twice, where the event names the change. */
const runIdOf = (event: Schema.Json): string => {
  const named =
    Predicate.hasProperty(event, "event_id") &&
    Predicate.isString(event.event_id)
      ? event.event_id
      : undefined;
  return named === undefined
    ? randomUUID()
    : createHash("sha256").update(named).digest("hex").slice(0, 32);
};

/** All a run may call: what its steps name, nothing else on the engine. */
export const allowedFor = (steps: readonly Step[]): readonly string[] => [
  ...new Set(
    everyStep(steps).flatMap((step) =>
      step.kind === "ask" || step.kind === "call" || step.kind === "think"
        ? [functionOf(step)]
        : []
    )
  ),
];

const send = (run: Run) => {
  const chat = chatOf(run);
  return call(
    harnessSend,
    {
      idempotency_key: chat,
      message: `Run ${run.name}`,
      model: MODEL,
      options: {
        functions: { allow: allowedFor(run.steps), deny: [] },
        max_turns: MOST_CALLS,
        system_prompt: "A saved automation runs here. No model reads this.",
        system_prompt_strategy: "override",
      },
      provider: PROVIDER,
      session: {
        kind: "automation",
        metadata: { started_by: { id: run.automation, name: run.name } },
        title: run.name,
      },
      session_id: chat,
    },
    { timeout: "20 seconds" }
  );
};

/**
 * Hands a saved run to the harness, trying until it takes it: the harness starts a key once, so
 * trying again after a lost answer starts nothing twice.
 */
export const handOver = (run: Run) =>
  Effect.gen(function* handOverRun() {
    const store = yield* Store;
    yield* send(run).pipe(
      Effect.tapError((failed) =>
        Effect.logWarning(
          `The harness did not take run ${run.id} of ${run.automation} yet (${failed.code}).`
        )
      ),
      Effect.retry(
        Schedule.min([
          Schedule.exponential("1 second"),
          Schedule.spaced("30 seconds"),
        ])
      )
    );
    yield* store.move(run, { ...run, state: "running" });
  });

/** Saves a run before anything else, since the engine delivers an event once. None: it was there. */
export const begin = (automation: Automation, event: Schema.Json) =>
  Effect.gen(function* beginRun() {
    const store = yield* Store;
    const run: Run = {
      automation: automation.id,
      event,
      id: runIdOf(event),
      name: automation.name,
      startedAt: yield* Clock.currentTimeMillis,
      state: "starting",
      steps: automation.steps,
    };
    (yield* EvlogLogger).set({
      automation: { id: automation.id, run: run.id },
    });
    return (yield* store.begin(run)) ? Option.some(run) : Option.none<Run>();
  });

/** Every message of a run's conversation. */
export const messagesOf = (
  chat: string
): Effect.Effect<readonly Message[], CallFailed, IIIWorker> =>
  Effect.gen(function* readMessages() {
    const found: Message[] = [];
    const first = { include_image_data: false, session_id: chat };
    let cursor: string | undefined;
    do {
      const page = yield* call(
        sessionMessages,
        cursor === undefined ? first : { ...first, cursor },
        { timeout: "20 seconds" }
      );
      found.push(...page.messages.map(({ message }) => message));
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined);
    return found;
  });

/** Writes how a run ended, whatever state it was in; a second end changes nothing. */
export const finish = (run: Run, why?: string) =>
  Effect.gen(function* finishRun() {
    const store = yield* Store;
    const now = yield* Clock.currentTimeMillis;
    for (let round = 0; round < 5; round += 1) {
      const found = yield* store.run(run.automation, run.id);
      if (Option.isNone(found) || found.value.endedAt !== undefined) {
        return;
      }
      const done: Run = { ...found.value, endedAt: now, state: "done" };
      const ended: Run =
        why === undefined ? done : { ...done, state: "failed", why };
      if (yield* store.move(found.value, ended)) {
        return;
      }
    }
  });

/**
 * A run the harness gave up on while this worker was away goes on: a run that failed by its own
 * steps has its end written down, so one without an end only lost its model for a while.
 */
export const revive = (run: Run) =>
  Effect.gen(function* reviveRun() {
    const chat = chatOf(run);
    const { status } = yield* call(harnessStatus, { session_id: chat });
    if (status === "failed") {
      yield* call(harnessRetry, { session_id: chat });
    } else if (status === "cancelled") {
      yield* finish(run, "It was stopped.");
    }
  }).pipe(
    Effect.catchTag("CallFailed", (failed) =>
      Effect.logWarning(
        `Run ${run.id} of ${run.automation} could not be looked at (${failed.code})`
      )
    )
  );

type Row = typeof RunRow.Type;

const WAITS: ReadonlySet<string> = new Set(["awaiting_functions"]);
const OVER: ReadonlySet<string> = new Set(["cancelled", "failed"]);

/** A run as a person sees it: one the harness has is asked about, since only it knows of a wait. */
export const rowOf = (run: Run) =>
  Effect.gen(function* describeRun() {
    const row: Row = {
      automation: run.automation,
      chat: chatOf(run),
      run: run.id,
      startedAt: run.startedAt,
      state: run.state,
    };
    if (run.endedAt !== undefined) {
      const over = { ...row, endedAt: run.endedAt };
      return run.why === undefined ? over : { ...over, why: run.why };
    }
    if (run.state !== "running") {
      return row;
    }
    const status = yield* call(
      harnessStatus,
      { session_id: row.chat },
      { timeout: "2 seconds" }
    ).pipe(Effect.option);
    if (Option.isNone(status)) {
      return row;
    }
    if (OVER.has(status.value.status)) {
      return {
        ...row,
        state: "failed" as const,
        why: status.value.result_error ?? "It was stopped.",
      };
    }
    return WAITS.has(status.value.status) || (status.value.open_asks ?? 0) > 0
      ? { ...row, state: "waitingForYou" as const }
      : row;
  });
