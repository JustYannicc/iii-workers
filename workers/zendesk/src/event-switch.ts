// The switch of the ticket event: off until a person turns it on, since checking an account's
// tickets needs the yes of whoever owns that Zendesk account (README, "Before you turn it on").
//
// While it is off nobody can observe the event, Zendesk is asked nothing, and nothing is kept.
import { Effect, Schedule } from "effect";
import { call, refuseObservers, sayingChanges } from "iii-effect";
import type { ObserverRefusal } from "iii-effect";
import { dropLock, withLock } from "iii-effect-adapters/lock";
import { stateKeys, stateTake } from "iii-effect/state";

import { ticketChanged } from "./event-contracts.ts";
import { settings } from "./settings.ts";

/** What whoever tries to observe the event is told, and who asks for a check, while it is off. */
export const SWITCHED_OFF: ObserverRefusal = {
  code: "SWITCHED_OFF",
  message:
    "Zendesk ticket events are off until a person turns on \"Report ticket changes\" in the zendesk worker's settings in iii's console, which the owner of the Zendesk account has to agree to first.",
};

export const isOn = settings.get.pipe(
  Effect.map(({ reportTicketChanges }) => reportTicketChanges)
);

// Where changes() keeps, for each account, a bookmark and beside it the changes still to be sent, and
// the lock of a check at it (packages/iii-effect-adapters/README.md, "Changes").
const KEPT = "changes";
const LOCKS = "changes-looking";
const PREFIX = `${ticketChanged.id}/`;
const DUE = "#due";

const ownKeys = (scope: string) =>
  call(stateKeys, { scope }).pipe(
    Effect.map(({ keys }) => keys.filter((key) => key.startsWith(PREFIX)))
  );

/**
 * An account's two records, the bookmark first: cut short after it, the next check starts from now,
 * where a bookmark without its list would stop every check until somebody clears it.
 */
const deleteRecords = (key: string) =>
  call(stateTake, { key, scope: KEPT }).pipe(
    Effect.andThen(call(stateTake, { key: `${key}${DUE}`, scope: KEPT }))
  );

/**
 * Deletes everything the event keeps, whichever account it was read from. Each account's under its
 * lock: a check under way could else write one record after its other was deleted. A lock whose
 * holder died is taken over once its lease, two and a half minutes at most, is over. It is deleted
 * too, being named after its account.
 */
const forget = Effect.gen(function* forgetAll() {
  const records = yield* ownKeys(KEPT);
  const accounts = new Set([
    ...records.map((key) =>
      key.endsWith(DUE) ? key.slice(0, -DUE.length) : key
    ),
    ...(yield* ownKeys(LOCKS)),
  ]);
  for (const key of accounts) {
    yield* deleteRecords(key).pipe(
      withLock(key, { lease: "1 minute", scope: LOCKS, timeout: "3 minutes" }),
      Effect.andThen(dropLock(key, LOCKS))
    );
  }
}).pipe(
  sayingChanges("deleting what the ticket event kept"),
  Effect.retry(Schedule.spaced("30 seconds"))
);

/** Lets observers in or turns them away, as the switch stands. */
export const setObservable = (on: boolean) =>
  refuseObservers(ticketChanged, on ? undefined : SWITCHED_OFF);

/** What a turn of the switch does, whichever way. */
export const turned = (on: boolean) =>
  Effect.gen(function* turn() {
    if (on) {
      // Turned on before turning off was through: nobody is let in, so no check begins, until what
      // was kept is gone.
      yield* forget;
      yield* setObservable(true);
      return;
    }
    yield* setObservable(false);
    // Again for three minutes: a check under way still takes the locks of the accounts it has left.
    yield* forget.pipe(
      Effect.repeat({ schedule: Schedule.spaced("1 minute"), times: 3 })
    );
  });
