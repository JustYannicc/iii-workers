/* oxlint-disable max-classes-per-file -- the ways a call fails, a few lines each, imported from one place. */
// What a home function can fail with. Each says what the caller can do next.
import { Schema } from "effect";

/** What a failure says of an action that was sent and not answered: it is not safe to repeat. */
export const MAY_HAVE_HAPPENED =
  "it may have happened, so look before trying again";

/** The backend is not configured, not reachable, did not answer, or refused the credential. */
export class Unavailable extends Schema.TaggedError<Unavailable>()(
  "Unavailable",
  { reason: Schema.String }
) {
  override get message() {
    // The message reaches the engine's logs: what failed is in `reason`, for the caller.
    return `${this._tag}: the home is not reachable or did not answer; reason says why, and whether an action may have run`;
  }
}

/** No area, device or entity by that id. */
export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  id: Schema.String,
  kind: Schema.Literals(["area", "device", "entity", "action", "backend"]),
}) {
  override get message() {
    return `No such ${this.kind}; id says which`;
  }
}

/** The backend refused the action: wrong data, a device that is off, an unsupported feature. */
export class Refused extends Schema.TaggedError<Refused>()("Refused", {
  reason: Schema.String,
}) {
  override get message() {
    return `${this._tag}: the home refused the call; reason says why`;
  }
}

/** The call touches something that could do harm; it has a function of its own the rules hold. */
export class Sensitive extends Schema.TaggedError<Sensitive>()("Sensitive", {
  matched: Schema.Array(Schema.String).annotate({
    description: "The actions or entities that matched the sensitive setting.",
  }),
  use: Schema.String.annotate({
    description: "The function to call instead.",
  }),
}) {
  override get message() {
    return `${this.matched.length} item(s) need approval. Use ${this.use} and pass its quote and words to smart-home::actions::call-sensitive`;
  }
}

/**
 * A failure a backend names in its own words, with a code of its own (rate_limited,
 * sign_in_required, …): passed through as it is, so a backend is not limited to the three above.
 */
export class BackendFailed extends Schema.TaggedError<BackendFailed>()(
  "BackendFailed",
  {
    backend: Schema.String,
    code: Schema.String.check(
      Schema.isPattern(/^[a-z][a-z0-9_]{0,63}$/u)
    ).annotate({
      description: "The backend's own code for the failure, in snake_case.",
    }),
    reason: Schema.String,
  }
) {
  override get message() {
    return `${this.backend} failed (${this.code}); reason says why`;
  }
}

/**
 * What was asked cannot be done through any function: `reason` says why, and `route`, when there
 * is one, where a person does it instead.
 */
export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  {
    reason: Schema.String,
    route: Schema.NullOr(Schema.String).annotate({
      description: "Where a person does it instead, or null when nowhere.",
    }),
  }
) {
  override get message() {
    return this.route === null
      ? `Not possible: ${this.reason}`
      : `Not possible here: ${this.reason}. Instead: ${this.route}`;
  }
}

/**
 * No rule of the person's lets this call through: the function runs only where the named rule
 * answers continue, and a person changes that rule's setting to allow it.
 */
export class NotAllowed extends Schema.TaggedError<NotAllowed>()("NotAllowed", {
  reason: Schema.String.annotate({
    description: "Why the call was not let through, naming no input.",
  }),
  rule: Schema.String.annotate({
    description: "The rule that alone lets this function run.",
  }),
  setting: Schema.String.annotate({
    description: "Where a person allows it: the rules' settings entry and key.",
  }),
}) {
  override get message() {
    return `Not allowed: only the rule ${this.rule} lets this run, and it did not (${this.reason}). A person allows it in ${this.setting}.`;
  }
}

export const Failure = Schema.Union([
  Unavailable,
  NotFound,
  Refused,
  BackendFailed,
]);
