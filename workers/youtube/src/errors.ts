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
 * The playlist is not called, or not open to, what the person approving its deletion read. Nothing
 * was deleted. It holds no name, since a failure ends up in traces.
 */
export class NotThatPlaylist extends Schema.TaggedError<NotThatPlaylist>()(
  "NotThatPlaylist",
  { id: Schema.String }
) {
  override get message() {
    return `The playlist ${this.id} has another name or privacy than the person read, or is gone: nothing was deleted. Read it again with youtube::playlists::get.`;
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
