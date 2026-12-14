// The scheduled look at every sign-in's accounts and roles. AWS pushes nothing about assignments,
// so every hour the worker reads again those not read for check_every_hours, raising
// aws::on-accounts-changed for what changed, and drops the approvals an earlier version prepared.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { EvlogLogger } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";

/** What one look does; given by the worker, so this file names no handler. */
export class Checker extends Context.Service<
  Checker,
  { readonly check: Effect.Effect<void, never, EvlogLogger> }
>()("aws/Checker") {}

// The job's function is built by the schedule adapter, which needs Node, so it is not among the
// contracts the console page loads; callers import it from here.
const name = "aws";

export const checkJob = schedule(
  {
    cron: "17 * * * *",
    description:
      "Reads again the accounts and roles of every sign-in not read for check_every_hours, raises aws::on-accounts-changed for what changed, and drops the approvals an earlier version prepared. Runs every hour; call it with {} to look now.",
    id: `${name}::accounts::check`,
    // A look by hand is offered (its description says so) and harmless: it runs early what the
    // schedule would run anyway.
    manual: "allow",
    missed: { run: "once", scope: "aws" },
  },
  () =>
    Effect.gen(function* lookNow() {
      const checker = yield* Checker;
      yield* checker.check;
    })
);

/** The check's function, for callers: `{}` looks now. */
export const checkAccounts = checkJob.spec;
