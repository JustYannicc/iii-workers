/* oxlint-disable max-classes-per-file -- the contracts' typed failures read best beside the contracts. */
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

export class NoGrant extends Schema.TaggedError<NoGrant>()("NoGrant", {}) {
  override readonly message =
    "Ask the person to let agents use this account on the Connections page.";
}

export class AccountChanged extends Schema.TaggedError<AccountChanged>()(
  "AccountChanged",
  {}
) {
  override readonly message =
    "The account was signed in again or changed. Ask the person to grant access again.";
}

export class NotSignedIn extends Schema.TaggedError<NotSignedIn>()(
  "NotSignedIn",
  {}
) {
  override readonly message =
    "Ask the person to sign in on the Connections page.";
}

export class Unavailable extends Schema.TaggedError<Unavailable>()(
  "Unavailable",
  {}
) {
  override readonly message =
    "Could not verify or read this account. Try again later.";
}

export class NotAReviewedRead extends Schema.TaggedError<NotAReviewedRead>()(
  "NotAReviewedRead",
  {}
) {
  override readonly message =
    "This tool is outside the reviewed reads for this service.";
}

export class NotMarkedReadOnly extends Schema.TaggedError<NotMarkedReadOnly>()(
  "NotMarkedReadOnly",
  {}
) {
  override readonly message =
    "The registered tool could not be verified as a model-visible read.";
}

export class NotOwner extends Schema.TaggedError<NotOwner>()("NotOwner", {}) {
  override readonly message =
    "Ask the operator to check the broker's access to mcp-client.";
}

export class InvalidEntry extends Schema.TaggedError<InvalidEntry>()(
  "InvalidEntry",
  {}
) {
  override readonly message =
    "Ask the person to check this account's entry on the Connections page.";
}

export class ToolRefused extends Schema.TaggedError<ToolRefused>()(
  "ToolRefused",
  {}
) {
  override readonly message =
    "The MCP client refused the tool on this sign-in. Stop here.";
}

export const read = defineFunction({
  id: "mcp-access::read",
  description:
    "Run a reviewed read on a managed MCP server the person has granted to agents.",
  readOnly: true,
  input: Schema.Struct({
    server: Schema.String,
    tool: Schema.String,
    arguments: Schema.JsonObject,
  }),
  output: Schema.Struct({ result: Schema.Json }),
  error: Schema.Union([
    NoGrant,
    AccountChanged,
    NotSignedIn,
    Unavailable,
    NotAReviewedRead,
    NotMarkedReadOnly,
    NotOwner,
    InvalidEntry,
    ToolRefused,
  ]),
});
