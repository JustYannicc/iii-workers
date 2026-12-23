// Whether each service's sign-in can start from the Connections page, for every row in one call:
// the page asks for all of them together, and what they share (whether iii's browser takes connect's
// path, whether a keeper of web sessions runs) is asked of the engine once.
import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { services } from "./accounts.ts";
import { signInReadiness } from "./contracts.ts";
import { SharedAnswers } from "./shared-answers.ts";
import { browserRefusal, hereAnswer, hereBase } from "./sign-in-here.ts";
import { keeperLists } from "./web-homes.ts";
import { keeperServes, webAnswer } from "./web-sign-in.ts";

/** Services answered at once: each reads connect's own records, a website also asks its keeper. */
const AT_ONCE = 8;

export const signInReadinessLive = implement(
  signInReadiness,
  ({ here = [], web = [] }) =>
    Effect.gen(function* signInReadinessHandler() {
      const refusal = yield* Effect.cached(
        hereBase.pipe(Effect.flatMap((base) => browserRefusal(base)))
      );
      const { listing, site } = yield* SharedAnswers;
      const asks = {
        listing,
        lists: yield* Effect.cached(keeperLists),
        serves: yield* Effect.cached(keeperServes),
        site,
      };
      const known = new Map(
        (yield* services.list).map((service) => [service.id, service])
      );
      const each = <A extends object, E, R>(
        ids: readonly string[],
        answer: (
          service: NonNullable<ReturnType<typeof known.get>>
        ) => Effect.Effect<A, E, R>
      ) =>
        Effect.forEach(
          [...new Set(ids)],
          (id) => {
            const service = known.get(id);
            // One no longer registered, or not signed in that way, is left out.
            return service === undefined
              ? Effect.succeedNone
              : answer(service).pipe(
                  Effect.map((said) => ({ ...said, service: id })),
                  Effect.option
                );
          },
          { concurrency: AT_ONCE }
        ).pipe(Effect.map((all) => all.flatMap((one) => Option.toArray(one))));
      const [hereAnswers, webAnswers] = yield* Effect.all(
        [
          each(here, (service) => hereAnswer(service, refusal)),
          each(web, (service) => webAnswer(service, asks)),
        ],
        { concurrency: 2 }
      );
      (yield* EvlogLogger).set({
        connect: {
          here_ready: hereAnswers.filter(({ ready }) => ready).length,
          here_services: hereAnswers.length,
          web_ready: webAnswers.filter(({ ready }) => ready).length,
          web_services: webAnswers.length,
        },
      });
      return { here: hereAnswers, web: webAnswers };
    })
);
