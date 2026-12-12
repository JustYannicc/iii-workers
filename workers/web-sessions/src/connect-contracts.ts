/* oxlint-disable max-classes-per-file -- the failures of connect's one function, as connect declares them. */
// The one function of connect's that web-sessions calls: where a web account's session is kept.
// Declared here as connect declares it, so its failures arrive typed; connect owns the contract.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

export class NotAKeeper extends Schema.TaggedError<NotAKeeper>()("NotAKeeper", {
  reason: Schema.String,
}) {}

export class UnknownService extends Schema.TaggedError<UnknownService>()(
  "UnknownService",
  { known: Schema.Array(Schema.String), service: Schema.String }
) {}

export class AccountNotFound extends Schema.TaggedError<AccountNotFound>()(
  "AccountNotFound",
  {
    account: Schema.optionalKey(Schema.String),
    available: Schema.Array(Schema.String),
    service: Schema.String,
    sign_in_url: Schema.String,
  }
) {}

export class ServiceUnavailable extends Schema.TaggedError<ServiceUnavailable>()(
  "ServiceUnavailable",
  { reason: Schema.String, service: Schema.String }
) {}

export const webSession = defineFunction({
  description:
    "Where a web account's session is kept: the name of a secret connect owns, created empty ({}) the first time it is asked for. Only for an account connect keeps, which a person makes by connecting it on connect's page; AccountNotFound otherwise.",
  error: Schema.Union([
    NotAKeeper,
    UnknownService,
    AccountNotFound,
    ServiceUnavailable,
  ]),
  id: "connect::web-sessions::session",
  input: Schema.Struct({ account: Schema.String, site: Schema.String }),
  output: Schema.Struct({
    consumers: Schema.Array(Schema.String),
    secret: Schema.String,
  }),
});
