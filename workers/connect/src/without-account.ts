// A service that works in part without an account (`connecting.without`): whose the read that says so
// must be, and what it says now. Only connect's own page is told, so only its list asks: every
// worker at once, and one that does not answer costs its own row alone.
import { Effect, Option } from "effect";
import { callerName, CurrentInvocation } from "iii-effect";

import type { listServices, Service } from "./contracts.ts";
import { Declaring } from "./declared-entries.ts";
import { say } from "./said.ts";
import type { Said } from "./said.ts";
import { SharedAnswers } from "./shared-answers.ts";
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

const stateOf = (answer: Option.Option<Worked>): Shown["state"] => {
  if (Option.isNone(answer)) {
    return "cant_check";
  }
  if (answer.value.works) {
    return "working";
  }
  return answer.value.answered ? "not_working" : "cant_check";
};

/** What works without an account now, by service, each asked of the service's own worker alone. */
export const workingWithout = Effect.fnUntraced(function* workingWithout(
  known: readonly Service[],
  owners: ReadonlyMap<string, string>
) {
  const { works } = yield* SharedAnswers;
  const said = yield* Effect.forEach(
    known,
    ({ connecting, id }) =>
      Effect.gen(function* askedOne() {
        const without = connecting?.without;
        if (without === undefined) {
          return [];
        }
        const owner = owners.get(id);
        const answer =
          owner === undefined
            ? Option.none()
            : yield* works(owner, without.read);
        const shown: Shown = { has: without.has, state: stateOf(answer) };
        return [[id, shown] as const];
      }),
    { concurrency: "unbounded" }
  );
  return new Map(said.flat());
});
