// The failure of a call made while the machine names no egress route for LinkedIn and has not
// allowed the engine's own address: nothing is sent.
import { Schema } from "effect";

/** No egress route is named and the engine's own address is not allowed, so nothing is sent. */
export class ExitNodeRequired extends Schema.TaggedError<ExitNodeRequired>()(
  "ExitNodeRequired",
  { variable: Schema.Literal("LINKEDIN_EGRESS_ROUTE") }
) {
  override get message() {
    return `LinkedIn is reached only through an egress route, and none is named: whoever runs the machine sets ${this.variable} in the linkedin worker's environment to a route's name, or LINKEDIN_ALLOW_ENGINE_ADDRESS=1 to let LinkedIn see the engine's own address. Nothing was sent.`;
  }
}
