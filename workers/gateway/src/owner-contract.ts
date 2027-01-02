import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { ReadFailure } from "./failures.ts";

const Family = Schema.Struct({
  id: Schema.Literals(["claude-code", "codex"]),
  name: Schema.String,
  multi: Schema.Boolean,
  runs: Schema.Array(Schema.String),
  sign_in: Schema.Array(Schema.Never),
  can: Schema.Struct({
    add: Schema.Literal(false),
    set_default: Schema.Literal(false),
    update: Schema.Literal(false),
    remove: Schema.Literal(false),
    sign_out: Schema.Literal(false),
    rules: Schema.Literal(false),
    usage: Schema.Literal(true),
    pin: Schema.Array(Schema.Never),
  }),
});

const Usage = Schema.Struct({
  as_of_ms: Schema.Int,
  windows: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["five_hour", "week"]),
      model: Schema.optionalKey(Schema.String),
      used_percent: Schema.Finite,
      resets_at_ms: Schema.NullOr(Schema.Int),
    })
  ),
});

const Account = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  color: Schema.String,
  builtin: Schema.Boolean,
  state: Schema.Literals(["ok", "at_limit"]),
  usage: Schema.NullOr(Usage),
  used_by: Schema.Struct({ conversations: Schema.Int, windows: Schema.Int }),
});

const Description = Schema.Struct({
  contract: Schema.Literal(1),
  owner: Schema.Boolean,
  can_own: Schema.Boolean,
  families: Schema.Array(Family),
});

const Listing = Schema.Struct({
  contract: Schema.Literal(1),
  harnesses: Schema.Array(
    Schema.Struct({
      ...Family.fields,
      owner: Schema.String,
      state: Schema.Literal("ready"),
      default: Schema.Null,
      revision: Schema.Int,
      accounts: Schema.Array(Account),
      sign_ins: Schema.Array(Schema.Never),
    })
  ),
});

export const claudeAccountsDescribe = defineFunction({
  id: "gateway::claude::accounts::describe",
  description: "Describes the read-only Claude Code account family.",
  readOnly: true,
  input: Schema.Struct({}),
  output: Description,
});

export const claudeAccountsList = defineFunction({
  id: "gateway::claude::accounts::list",
  description:
    "Lists Claude Code accounts and their last observed usage on the first proxy.",
  readOnly: true,
  input: Schema.Struct({
    harness: Schema.optionalKey(Schema.Literal("claude-code")),
  }),
  output: Listing,
  error: ReadFailure,
});

export const codexAccountsDescribe = defineFunction({
  id: "gateway::codex::accounts::describe",
  description: "Describes the read-only Codex account family.",
  readOnly: true,
  input: Schema.Struct({}),
  output: Description,
});

export const codexAccountsList = defineFunction({
  id: "gateway::codex::accounts::list",
  description:
    "Lists Codex accounts and their last observed usage on the first proxy.",
  readOnly: true,
  input: Schema.Struct({
    harness: Schema.optionalKey(Schema.Literal("codex")),
  }),
  output: Listing,
  error: ReadFailure,
});
