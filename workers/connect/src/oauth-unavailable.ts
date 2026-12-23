// An authorization server connect could not ask. Built only by failures.ts, from its own words.
import { Schema } from "effect";

import { SaidReason, SaidSpec } from "./said-spec.ts";

/**
 * The authorization server could not be asked, or did not give a usable answer. Try again later.
 * `refusal` when it did answer, with a no that names no error that ends a sign-in
 * (renewal-answer.ts): one may pass, so it counts only when it is said again (credentials.ts).
 */
export class OAuthUnavailable extends Schema.TaggedError<OAuthUnavailable>()(
  "OAuthUnavailable",
  {
    reason: SaidReason,
    refusal: Schema.optionalKey(Schema.Literals(["bare_403", "refused"])),
    said: Schema.optionalKey(SaidSpec),
  }
) {}
