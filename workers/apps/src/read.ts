// apps::list and apps::get: the engine read once, put in words, with this worker's own
// automations beside the engine's apps.
import { Effect, Option, Result } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { AppNotFound, get, list } from "./contracts.ts";
import { describe, summarise } from "./describe.ts";
import { diagramsOf } from "./diagram.ts";
import { readEngine, readInstructions } from "./engine.ts";
import { indexOf } from "./lookup.ts";
import { ownAutomation, ownAutomations } from "./own-automations.ts";
import { summaryOf } from "./shapes.ts";
import type { AppSummary } from "./shapes.ts";

const rank = ({ kind, part_of_iii }: AppSummary) => {
  if (part_of_iii) {
    return 2;
  }
  return kind === "automation" ? 0 : 1;
};

/** Automations first, then apps, then what is part of iii; by title in each. */
const inOrder = (apps: readonly AppSummary[]) =>
  apps.toSorted(
    (a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title, "en")
  );

/** Every app as the list shows it: the engine's still when the automations kept here cannot be read. */
export const readList = Effect.gen(function* readListNow() {
  const [snapshot, own] = yield* Effect.all([readEngine, ownAutomations], {
    concurrency: "unbounded",
  });
  const engines = summarise(indexOf(snapshot));
  return Option.match(own, {
    onNone: () =>
      ({ apps: inOrder(engines), automations_unread: true }) as const,
    onSome: (kept) => ({ apps: inOrder([...kept.map(summaryOf), ...engines]) }),
  });
});

export const listLive = implement(list, () =>
  Effect.gen(function* listHandler() {
    const log = yield* EvlogLogger;
    const answer = yield* readList;
    log.set({ apps: { count: answer.apps.length } });
    return answer;
  })
);

export const getLive = implement(get, ({ app }) =>
  Effect.gen(function* getHandler() {
    const log = yield* EvlogLogger;
    log.set({ apps: { app } });
    const own = yield* Effect.result(ownAutomation(app));
    if (Result.isSuccess(own) && Option.isSome(own.success)) {
      return own.success.value;
    }
    const snapshot = yield* readEngine;
    const described = describe(indexOf(snapshot), app);
    if (described === undefined) {
      // It may be one kept here that could not be read: only a store that answered says it is not.
      return yield* Result.isFailure(own)
        ? own.failure
        : new AppNotFound({ app });
    }
    const instructions = yield* readInstructions(snapshot, app);
    const whole = { ...described, diagrams: diagramsOf(described) };
    return instructions === undefined ? whole : { ...whole, instructions };
  })
);
