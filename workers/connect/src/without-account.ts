// A service that works in part without an account (`connecting.without`): whose the read that says so
// must be, and what it says now. Only connect's own page is told, so only its list asks: every
// worker at once, and one that does not answer costs its own row alone.
import { Effect, Option } from "effect";
import { callerName, CurrentInvocation } from "iii-effect";

import type { listServices, Service } from "./contracts.ts";
import { Declaring } from "./declared-entries.ts";
import { LastAnswers, readOf } from "./last-answers.ts";
import { rereadPages } from "./pages-reread.ts";
import { say } from "./said.ts";
import type { Said } from "./said.ts";
import type { Worked } from "./shared-answers.ts";

type Shown = NonNullable<
  (typeof listServices.output.Type)["services"][number]["without"]
>;

/**
 * Why the read a service names cannot be taken from this caller, if it cannot. A handler run outside
 * any invocation, as tests do, has no caller; one the engine names nobody for is refused by `claim`.
 */
export const whyNotOwnRead = Effect.fnUntraced(function* whyNotOwnRead({
  connecting,
}: Service) {
  const read = connecting?.without?.read;
  if (read === undefined) {
    return;
  }
  if (yield* Declaring) {
    return say("connecting.without-declared");
  }
  if ((yield* CurrentInvocation) === undefined) {
    return;
  }
  const caller = yield* callerName;
  const why: Said | undefined =
    caller === undefined || read.startsWith(`${caller}::`)
      ? undefined
      : say("connecting.without-read");
  return why;
});

const stateOf = (answer: Worked): Shown["state"] => {
  if (answer.works) {
    return "working";
  }
  return answer.answered ? "not_working" : "cant_check";
};

/**
 * What works without an account, by service, as far as connect knows, unless `fresh` asks to wait. Each
 * service's own worker alone is asked.
 */
export const workingWithout = Effect.fnUntraced(function* workingWithout(
  known: readonly Service[],
  owners: ReadonlyMap<string, string>,
  fresh: boolean
) {
  const { reads } = yield* LastAnswers;
  const said = yield* Effect.forEach(
    known,
    ({ connecting, id }) =>
      Effect.gen(function* askedOne() {
        const without = connecting?.without;
        if (without === undefined) {
          return [];
        }
        const { has, read } = without;
        const worker = owners.get(id);
        if (worker === undefined || !read.startsWith(`${worker}::`)) {
          return [[id, { has, state: "cant_check" } satisfies Shown] as const];
        }
        const question = readOf({ read, worker }, "services", {
          tell: rereadPages,
          words: stateOf,
        });
        const answered = fresh
          ? Option.some(yield* reads.anew(question))
          : yield* reads.last(question);
        const shown = Option.match(answered, {
          // A page from before reads it as one that could not be checked, until it reads again.
          onNone: (): Shown => ({ checking: true, has, state: "cant_check" }),
          onSome: (answer): Shown => ({ has, state: stateOf(answer) }),
        });
        return [[id, shown] as const];
      }),
    { concurrency: "unbounded" }
  );
  return new Map(said.flat());
});
