// What the functions share: finding an automation, and what follows a change of one.
import { Effect, Option } from "effect";
import { isObserved, raise, saidOnce } from "iii-effect";

import { changed } from "../contracts.ts";
import { ChangedMeanwhile, NoSuchAutomation } from "./contracts.ts";
import type { Automation } from "./contracts.ts";
import type { Definition } from "./definition.ts";
import { isToStop, stop, SWITCHED_OFF } from "./runs.ts";
import { Store } from "./store.ts";
import { Triggers } from "./triggers.ts";

export const existing = (id: string) =>
  Effect.gen(function* findOne() {
    const found = yield* (yield* Store).automation(id);
    return Option.isSome(found)
      ? found.value
      : yield* new NoSuchAutomation({ id });
  });

/** The page reads the apps again. It is only its news: a save stands whether or not this got out. */
const announce = Effect.gen(function* announceChange() {
  if (yield* isObserved(changed)) {
    const all = yield* (yield* Store).automations;
    yield* raise(changed, { apps: all.length });
  }
}).pipe(saidOnce("telling the page that an automation changed"));

export const follow = (now: Automation) =>
  Effect.gen(function* followOne() {
    const watching = yield* (yield* Triggers).follow(now);
    yield* announce;
    return watching;
  });

export const change = (was: Automation, now: Automation) =>
  Effect.gen(function* changeOne() {
    if (!(yield* (yield* Store).replace(was, now))) {
      return yield* new ChangedMeanwhile({ id: was.id });
    }
    const watching = yield* follow(now);
    if (now.stoppedAt !== undefined && now.stoppedAt !== was.stoppedAt) {
      // Nothing new starts from here on. Should this end half-way, `lookAfterAll` goes on with it.
      yield* Effect.forEach(
        (yield* (yield* Store).live(now.id)).filter((run) =>
          isToStop(run, now)
        ),
        (run) => stop(run, SWITCHED_OFF),
        { concurrency: 10, discard: true }
      );
    }
    return watching;
  });

export const startedBy = ({ trigger }: Pick<Definition, "trigger">): string => {
  if (trigger.kind === "event") {
    return trigger.event;
  }
  return trigger.kind === "schedule"
    ? `${trigger.at} (${trigger.timezone})`
    : "by hand";
};
