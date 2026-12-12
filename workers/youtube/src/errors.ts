/* oxlint-disable max-classes-per-file -- the worker's own failures live together. */
// The worker's own failures, beside connect's: schemas only, so the contracts can name them.
import { Schema } from "effect";

/**
 * The Google account has no YouTube channel, which the call needs. Found by the worker's own
 * check before anything was changed; YouTube itself was not refused.
 */
export class NoChannel extends Schema.TaggedError<NoChannel>()("NoChannel", {
  account: Schema.optionalKey(Schema.String),
}) {
  override get message() {
    const which =
      this.account === undefined
        ? "The default Google account"
        : `The Google account ${this.account}`;
    return `${which} has no YouTube channel, which this needs: the person makes one on youtube.com first. Nothing was changed.`;
  }
}

/**
 * YouTube refused the request for its quota: the project's daily units are spent, or requests
 * came too fast. Told apart by Google's reason code (quotaExceeded, rateLimitExceeded,
 * userRequestsExceedRateLimit), not its wording.
 */
export class QuotaExceeded extends Schema.TaggedError<QuotaExceeded>()(
  "QuotaExceeded",
  {
    code: Schema.String.annotate({
      description: "Google's reason code, such as quotaExceeded.",
    }),
    reason: Schema.String,
  }
) {
  override get message() {
    return `YouTube refused the request for its quota (${this.code}): ${this.reason} The daily quota resets at midnight Pacific time.`;
  }
}

/**
 * This engine's own budget for YouTube today is spent: the request was not sent. The budget is
 * the daily_units and daily_searches settings, and look_share_percent of the units for the look
 * behind the events, counted in iii's state and reset at midnight Pacific time, when YouTube
 * resets its quota.
 */
export class QuotaBudgetSpent extends Schema.TaggedError<QuotaBudgetSpent>()(
  "QuotaBudgetSpent",
  {
    budget: Schema.Int,
    day: Schema.String.annotate({
      description: "The day counted, in Pacific time, as YYYY-MM-DD.",
    }),
    kind: Schema.Literals(["units", "searches", "look_units"]).annotate({
      description:
        "units and searches: the day's budget; look_units: the share of the units the look behind the events may spend.",
    }),
    spent: Schema.Int,
  }
) {
  override get message() {
    const setting =
      this.kind === "look_units"
        ? "the look_share_percent setting of daily_units"
        : `the daily_${this.kind} setting`;
    return `The budget for YouTube on ${this.day} (Pacific time) is spent: ${this.spent} of ${this.budget} ${this.kind}. Nothing was sent. It resets at midnight Pacific time; ${setting} sets it.`;
  }
}

/**
 * The look behind the events could not write the poll's records (its cursor or its due list):
 * iii's state refused it. Nothing is lost: what the look claimed stays due, and the next look goes
 * on from the records.
 */
export class CursorNotRecorded extends Schema.TaggedError<CursorNotRecorded>()(
  "CursorNotRecorded",
  {
    account: Schema.String,
    reason: Schema.String.annotate({
      description: "What iii's state answered.",
    }),
  }
) {
  override get message() {
    return `The look at ${this.account}'s subscriptions could not write the poll's records to iii's state (${this.reason}). Nothing is lost: what it claimed stays due, and the next look goes on from the records.`;
  }
}

/**
 * One of the poll's records for an account (its cursor or its due list) no longer reads (written by another version, or changed by
 * hand). The look raises and records nothing until it is cleared.
 */
export class CursorUnreadable extends Schema.TaggedError<CursorUnreadable>()(
  "CursorUnreadable",
  {
    account: Schema.String,
    key: Schema.String,
    scope: Schema.String,
  }
) {
  override get message() {
    return `The poll's record for ${this.account} in iii's state (scope ${this.scope}, key ${this.key}) no longer reads, or is a due list gone from beside its cursor, so the look raises and records nothing. Clear it, and the other of cursor/<account> and due/<account>, with state::delete on that scope; the next look then starts again from what the channels show, raising nothing for what came before, and says first_look.`;
  }
}

/**
 * A call approved by the person names something other than what it does: the video or channel the
 * id points to is called otherwise than the person read when approving. Nothing was changed.
 */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    approved: Schema.String.annotate({
      description: "The name the person read when approving.",
    }),
    found: Schema.String.annotate({
      description:
        "What YouTube calls the video or channel the id points to; empty when none.",
    }),
    id: Schema.String,
  }
) {
  override get message() {
    const found = this.found === "" ? "nothing YouTube has" : `"${this.found}"`;
    return `${this.id} is ${found}, not "${this.approved}", which the person approved: nothing was changed. Ask again with the name YouTube gives it.`;
  }
}
