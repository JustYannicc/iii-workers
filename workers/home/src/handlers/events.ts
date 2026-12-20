// home::on-change: every state change a backend reports, raised as an iii event in layer ids.
import { Effect } from "effect";
import { CurrentInvocation, EvlogLogger, implement, raise } from "iii-effect";

import { Refused } from "../contracts/errors.ts";
import { onChange } from "../contracts/events.ts";
import { reportChanges } from "../contracts/provider.ts";
import { HomeMachine } from "../machine.ts";
import { kindOfId, worthRaising } from "../model.ts";
import { backends, changeIn } from "../router.ts";
import { settings } from "../settings.ts";
import { isWithheld } from "../withheld.ts";

/** What observers receive is what was raised. */
export const onChangeLive = implement(onChange, (change) =>
  Effect.succeed(change)
);

/** Raises home::on-change for each reported change worth raising. A failed raise is logged. */
export const reportChangesLive = implement(reportChanges, ({ changes }) =>
  Effect.gen(function* report() {
    // The backend is the worker that called, as the engine names it, and it must serve the
    // backend contract: a worker cannot report changes as another backend, or as one at all
    // when it is none.
    const invocation = yield* CurrentInvocation;
    const backend = invocation?.caller?.worker ?? "";
    const known = yield* backends.pipe(Effect.orElseSucceed(() => []));
    const { backends: named } = yield* HomeMachine;
    if (
      !named.includes(backend) ||
      !known.some((each) => each.backend === backend)
    ) {
      return yield* new Refused({
        reason:
          "home::changes::report takes changes from a backend worker only",
      });
    }
    const current = yield* settings.get;
    const raising = changes
      .map((change) => changeIn(backend, change))
      .filter(
        (change) =>
          !isWithheld(current.withheld, change.entity) &&
          worthRaising(change, current)
      );
    // Raised through the engine, at most once each; a raise that fails is lost, and says so.
    const raised = yield* Effect.forEach(
      raising,
      (change) =>
        raise(onChange, change).pipe(
          Effect.as({ code: null }),
          // The engine's message may quote the change: the code alone.
          Effect.catch(({ code }) =>
            Effect.logWarning(
              `home::on-change was not raised for a ${kindOfId(change.entity)} (${code})`
            ).pipe(Effect.as({ code }))
          )
        ),
      { concurrency: 16 }
    );
    const failed = raised.flatMap(({ code }) => (code === null ? [] : [code]));
    const log = yield* EvlogLogger;
    log.set({
      home: {
        backend,
        notRaised: failed.length,
        notRaisedCodes: [...new Set(failed)],
        raised: raised.length - failed.length,
        reported: changes.length,
      },
    });
    return { raised: raised.length - failed.length };
  })
);
