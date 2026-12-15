// The authorization server's lasting refusal. Built only by failures.ts, from connect's own words.
import { Schema } from "effect";

import { SaidReason, SaidSpec } from "./said-spec.ts";

/** The authorization server said no for good: the grant, the client or the person's consent. */
export class OAuthRejected extends Schema.TaggedError<OAuthRejected>()(
  "OAuthRejected",
  {
    code: Schema.String,
    reason: SaidReason,
    said: Schema.optionalKey(SaidSpec),
  }
) {}
