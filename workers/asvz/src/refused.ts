// The functions that refuse: NotOffered names why and the route it needs; NotPossible says why
// no route will do it for an agent, and where the person does it.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { refusing } from "person-approval";

import {
  NotOffered,
  NotPossible,
  registerForCourse,
  renewMembership,
  showCard,
} from "./contracts.ts";

const noted = (capability: string) =>
  Effect.gen(function* noting() {
    const log = yield* EvlogLogger;
    log.set({ refused: capability });
  });

export const registerForCourseLive = implement(
  registerForCourse,
  refusing(registerForCourse, () => new NotOffered(registerForCourse.plan))
);

export const renewMembershipLive = implement(
  renewMembership,
  refusing(renewMembership, () => new NotOffered(renewMembership.plan))
);

export const showCardLive = implement(showCard, () =>
  noted(showCard.why.capability).pipe(
    Effect.andThen(Effect.fail(new NotPossible(showCard.why)))
  )
);
