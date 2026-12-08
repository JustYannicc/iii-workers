// What every function not built yet shares: the failure it refuses with, and its description.
import { Schema } from "effect";

import { Failure, Most, PageToken } from "../shared.ts";

export { NextPage } from "../shared.ts";

/** The function's route is not built: Google's API lacks it, or connect cannot carry it yet. */
// The same shape as google-photos' and google-meet's NotOffered; here it is always not_in_api.
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  route: Schema.String,
  why: Schema.Literals(["not_in_api", "needs_connect"]),
}) {
  override get message() {
    return this.why === "not_in_api"
      ? `Google's API does not offer ${this.capability}; planned route: ${this.route}.`
      : `${this.capability} waits on connect: ${this.route}.`;
  }
}

/**
 * A function whose route is not built: it takes and answers what it will once built, so a
 * caller's code does not change when the route lands, and fails with NotOffered until then.
 */
export const refusing = (description: string) => ({
  description: `${description} Not built yet: fails with NotOffered, which names the planned route.`,
  error: Schema.Union([Failure, NotOffered]),
});

/** A list's paging, as every built list takes it. */
export const paging = (most: number) => ({
  limit: Schema.optionalKey(Most(most)),
  page_token: PageToken,
});
