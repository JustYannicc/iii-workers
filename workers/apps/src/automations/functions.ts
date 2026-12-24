// The functions a person's page and an agent use beside save: list, get, switch, run, and the
// thinking step.
import { Clock, Effect, Layer, Option, Schema } from "effect";
import { LanguageModel } from "effect/ai";
import { CurrentInvocation, EvlogLogger, implement, serve } from "iii-effect";
import * as IiiLanguageModel from "iii-effect-adapters/language-model";

import { change, existing, startedBy } from "./changing.ts";
import {
  getAutomation,
  listAutomations,
  NoAnswer,
  NotStarted,
  runAutomation,
  switchAutomation,
  think,
} from "./contracts.ts";
import type { Automation } from "./contracts.ts";
import { diagramOf } from "./diagram.ts";
import { thinkingModel } from "./model.ts";
import { chatOf, rowOf, rowOfEnded, runOfChat } from "./runs.ts";
import { describeSaveLive, saveLive } from "./save.ts";
import { Store } from "./store.ts";
import { startRun } from "./triggers.ts";

const listLive = implement(listAutomations, ({ removed = false }) =>
  Effect.gen(function* list() {
    const all = yield* (yield* Store).automations;
    const automations = all
      .filter((automation) => automation.removed === removed)
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .map((automation) => {
        const row = {
          description: automation.description,
          id: automation.id,
          name: automation.name,
          on: automation.on,
          removed: automation.removed,
          startedBy: startedBy(automation),
        };
        const { stoppedBecause } = automation;
        return stoppedBecause === undefined ? row : { ...row, stoppedBecause };
      });
    return { automations };
  })
);

/** The runs `get` shows. */
const SHOWN = 20;

const getLive = implement(getAutomation, ({ id }) =>
  Effect.gen(function* get() {
    const automation = yield* existing(id);
    const store = yield* Store;
    const live = yield* store.live(id);
    const latest = [...live, ...(yield* store.over(id))]
      .toSorted((a, b) => b.startedAt - a.startedAt)
      .slice(0, SHOWN);
    return {
      automation,
      diagram: diagramOf(automation),
      runs: yield* Effect.forEach(
        latest,
        (run) =>
          "endedAt" in run ? Effect.succeed(rowOfEnded(run)) : rowOf(run),
        { concurrency: 10 }
      ),
    };
  })
);

const switchLive = implement(switchAutomation, ({ id, to }) =>
  Effect.gen(function* switchOne() {
    (yield* EvlogLogger).set({ automation: { id, to } });
    const was = yield* existing(id);
    // Whoever switches it has seen why it was stopped.
    const { stoppedBecause: _seen, ...kept } = was;
    const now: Automation = {
      ...kept,
      changedAt: yield* Clock.currentTimeMillis,
      on: to === "on",
      removed: to === "remove",
      revision: was.revision + 1,
    };
    // It gets a whole hour's starts again: the ones before are what stopped it.
    yield* (yield* Store).forgetStarts(id);
    yield* change(was, now);
    return { on: now.on, removed: now.removed };
  })
);

const runLive = implement(runAutomation, ({ event = null, id }) =>
  Effect.gen(function* runNow() {
    const started = yield* startRun(yield* existing(id), event, "hand");
    return started.kind === "started"
      ? { chat: chatOf(started.run), run: started.run.id }
      : yield* new NotStarted({ id, reason: started.kind });
  })
);

const Stamp = Schema.Struct({ __harness_session: Schema.String });
const readStamp = Schema.decodeUnknownOption(Stamp);

const thinkLive = implement(think, ({ answer, prompt }) =>
  Effect.gen(function* thinkOnce() {
    const invocation = yield* CurrentInvocation;
    const stamp = readStamp(invocation?.metadata);
    if (
      invocation?.caller?.worker !== "harness" ||
      Option.isNone(stamp) ||
      runOfChat(stamp.value.__harness_session) === undefined
    ) {
      return yield* new NoAnswer({
        reason: "Only a step of a running automation can ask this.",
      });
    }
    const choice = yield* thinkingModel.pipe(
      Effect.mapError(
        (failed) =>
          new NoAnswer({ reason: `No model could be found (${failed.code}).` })
      )
    );
    if (choice === undefined) {
      return yield* new NoAnswer({
        reason: "No model is set up on this engine.",
      });
    }
    const fields = Object.entries(answer).map(
      ([name, what]) =>
        [name, Schema.String.annotate({ description: what })] as const
    );
    const response = yield* LanguageModel.generateObject({
      objectName: "answer",
      prompt,
      schema: Schema.Struct(Object.fromEntries(fields)),
    }).pipe(
      Effect.provide(
        IiiLanguageModel.layer({
          ...choice,
          sessionId: stamp.value.__harness_session,
        })
      ),
      Effect.mapError(
        (failed) =>
          new NoAnswer({
            reason: `The model did not answer: ${failed.reason._tag}`,
          })
      )
    );
    return response.value;
  })
);

export const automationFunctions = Layer.mergeAll(
  serve(saveLive, describeSaveLive, listLive, getLive),
  serve(switchLive, runLive, thinkLive)
);
