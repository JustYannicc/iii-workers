import { AccountLabel, serviceContract } from "connect/service-contract";
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

export const named = { id: "npm", name: "npm" } as const;
const { account, Failure } = serviceContract(named);

export const accountStatus = defineFunction({
  description:
    "Read the saved state of a named or default npm account in Connect. This makes no registry request and says nothing about publishing rights.",
  error: Failure,
  id: "npm::account::status",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    account: AccountLabel,
    checked_at: Schema.optionalKey(Schema.String),
    has_check_error: Schema.Boolean,
    status: Schema.Literals(["connected", "needs_sign_in", "unchecked"]),
  }),
  readOnly: true,
});
