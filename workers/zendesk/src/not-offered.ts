// A capability a person has in Zendesk that this worker does not carry out yet, or cannot. Its
// function takes and answers what it will once built, so a caller's code does not change when
// the route lands; until then it fails with NotOffered, which names the route.
import { Schema } from "effect";

import { service } from "./service.ts";

const SAYS = {
  needs_connect: (capability: string, route: string) =>
    `${capability} waits on connect: ${route}.`,
  not_in_api: (capability: string, route: string) =>
    `Zendesk's API does not offer ${capability}; planned route: ${route}.`,
  not_possible: (capability: string, route: string) =>
    `${capability} cannot be done by a function: ${route}.`,
  other_api: (capability: string, route: string) =>
    `${capability} is another Zendesk API, not built yet: ${route}.`,
} as const;

export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  route: Schema.String,
  why: Schema.Literals([
    // Zendesk's API has no call for it; another route reaches it.
    "not_in_api",
    // Zendesk's API has it, but carrying it out needs something connect does not do yet.
    "needs_connect",
    // Another Zendesk API, with its own host and key: a second service on connect.
    "other_api",
    // Nothing a function could do: it happens in the person's own browser or device.
    "not_possible",
  ]),
}) {
  override get message() {
    return SAYS[this.why](this.capability, this.route);
  }
}

/** A function whose route is not built: its contract as it will be, failing with NotOffered. */
export const refusing = (description: string) => ({
  description: `${description} Not carried out yet: fails with NotOffered, which names the route.`,
  error: Schema.Union([service.Failure, NotOffered]),
});
