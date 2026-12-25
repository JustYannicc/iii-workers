// apps::list and apps::get: the engine read once, put in words, with this worker's own
// automations beside the engine's apps.
import { Effect, Fiber, Option, Result } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import { AppNotFound, get, list } from "./contracts.ts";
import { describe, summarise } from "./describe.ts";
import { diagramsOf } from "./diagram.ts";
import { readEngine, readInstructions } from "./engine.ts";
import { indexOf } from "./lookup.ts";
import { ownAutomation, ownAutomations } from "./own-automations.ts";
import { summaryOf } from "./shapes.ts";
import type { App, AppSummary } from "./shapes.ts";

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

/** An app the engine knows, whole; none when it knows none of that name. */
const engineApp = (app: string) =>
  Effect.gen(function* readOne() {
    const snapshot = yield* readEngine;
    const described = describe(indexOf(snapshot), app);
    if (described === undefined) {
      return Option.none<App>();
    }
    const instructions = yield* readInstructions(snapshot, app);
    const whole = { ...described, diagrams: diagramsOf(described) };
    return Option.some(
      instructions === undefined ? whole : { ...whole, instructions }
    );
  });

type Read = Result.Result<Option.Option<App>, CallFailed>;

/** What a read found; none when it failed or knows none of that name. */
const foundBy = (read: Read): Option.Option<App> =>
  Result.isSuccess(read) ? read.success : Option.none();

/** The app a read finds, and no answer at all when it finds none: the other one may. */
const onlyFound = (read: Fiber.Fiber<Read>) =>
  Fiber.join(read).pipe(
    Effect.flatMap((result) =>
      Option.match(foundBy(result), {
        onNone: () => Effect.never,
        onSome: (app) => Effect.succeed(app),
      })
    )
  );

export const getLive = implement(get, ({ app }) =>
  Effect.gen(function* getHandler() {
    const log = yield* EvlogLogger;
    log.set({ apps: { app } });
    // Side by side, and whichever has it answers: neither waits for the other's slow neighbour.
    const own = yield* Effect.forkChild(Effect.result(ownAutomation(app)));
    const engine = yield* Effect.forkChild(Effect.result(engineApp(app)));
    const both = Effect.gen(function* readBoth() {
      const [kept, known] = [yield* Fiber.join(own), yield* Fiber.join(engine)];
      const found = Option.orElse(foundBy(kept), () => foundBy(known));
      if (Option.isSome(found)) {
        return found.value;
      }
      // It may be one that could not be read: only when both answered is it said not to be there.
      for (const read of [kept, known]) {
        if (Result.isFailure(read)) {
          return yield* read.failure;
        }
      }
      return yield* new AppNotFound({ app });
    });
    return yield* Effect.raceAllFirst([
      onlyFound(own),
      onlyFound(engine),
      both,
    ]);
  })
);
