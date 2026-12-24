// Whose a time log is, read from Zoho before anything changes it. An id says nothing about its
// owner, and Zoho does not document whether it refuses the id of somebody else's time log, so the
// worker reads the log and refuses unless Zoho names the person expected.
import { Effect, Schema } from "effect";

import { Row, idOf, string } from "./answers.ts";
import { ask, emailOf } from "./people.ts";
import { service } from "./service.ts";
import { NotTheirTime } from "./shapes.ts";

const Details = Schema.Struct({
  response: Schema.Struct({ result: Schema.optionalKey(Schema.Array(Row)) }),
});

const sameEmail = (one: string, other: string) =>
  one.trim().toLowerCase() === other.trim().toLowerCase();

/**
 * The time log, once Zoho said it is the employee's, or without one the person's the account
 * signed in as. Anything short of that fails: an answer without the log or without its owner too.
 * https://www.zoho.com/people/api/timesheet/timelog-details.html
 */
export const timeLogOwnedBy = Effect.fn("zoho-people.timeLogOwnedBy")(
  function* timeLogOwnedBy(input: {
    readonly account: string | undefined;
    readonly employee?: string | undefined;
    readonly id: string;
  }) {
    const expected = yield* emailOf(input.account, input.employee);
    const body = yield* ask({
      account: input.account,
      method: "GET",
      path: "/people/api/timetracker/gettimelogdetails",
      query: { timelogId: input.id },
    }).pipe(service.as(Details));
    const row = body.response.result?.find(
      (each) => idOf(each.timelogId) === input.id
    );
    const owner = string(row?.employeeMailId);
    if (row === undefined || owner === undefined) {
      return yield* new NotTheirTime({
        time_log_id: input.id,
        why: "owner_not_said",
      });
    }
    if (!sameEmail(owner, expected)) {
      return yield* new NotTheirTime({
        time_log_id: input.id,
        why: "somebody_else",
      });
    }
    return row;
  }
);

/** Fails unless it is the person's own timer, running or paused: a time log of theirs a timer made. */
export const ownTimer = Effect.fn("zoho-people.ownTimer")(
  function* ownTimer(input: {
    readonly account?: string;
    readonly time_log_id: string;
  }) {
    const row = yield* timeLogOwnedBy({
      account: input.account,
      id: input.time_log_id,
    });
    // Zoho's type 2 is a time log made by a timer.
    const timed =
      row.timerLog === true ||
      String(row.type) === "2" ||
      row.isCurrentlyRunning === true;
    if (!timed) {
      return yield* new NotTheirTime({
        time_log_id: input.time_log_id,
        why: "not_a_timer",
      });
    }
  }
);
