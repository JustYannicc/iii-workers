// An authorization server connect could not ask. Built only by failures.ts, from its own words.
import { Schema } from "effect";

import { SaidReason, SaidSpec } from "./said-spec.ts";

/** The authorization server could not be asked, or did not give a usable answer. Try again later. */
export class OAuthUnavailable extends Schema.TaggedError<OAuthUnavailable>()(
  "OAuthUnavailable",
  { reason: SaidReason, said: Schema.optionalKey(SaidSpec) }
) {}
