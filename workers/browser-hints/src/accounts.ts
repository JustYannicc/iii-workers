import { ListedAccount, listAccounts } from "connect/contracts";
import { Schema, Struct } from "effect";
import { defineFunction } from "iii-effect/contract";

// Connect's own fields, but only those used here. No names of accounts survive the refresh.
const [ordinary] = ListedAccount.members;
const row = Schema.Struct(
  Struct.pick(ordinary.fields, [
    "account",
    "apis_off",
    "default",
    "delivers",
    "delivery_pending",
    "proof",
    "proved_at",
    "removing",
    "service",
    "services",
    "site",
    "site_blocked",
    "status",
    "trouble",
  ])
);
export type Account = typeof row.Type;

// connect::services::list names no sign-in a worker drives itself, so such a row is left out.
const driven = Schema.Struct({ account: Schema.String });

export const accounts = defineFunction({
  id: listAccounts.id,
  description: "Accounts, and what shows that each works.",
  input: listAccounts.input,
  output: Schema.Struct({
    accounts: Schema.Array(Schema.Union([row, driven])),
  }),
  readOnly: true,
});

export const ordinaryOf = ({
  accounts: listed,
}: typeof accounts.output.Type): readonly Account[] =>
  listed.filter((account) => "services" in account);

// A check that got no answer says nothing against an account that worked before, unless Connect
// names a trouble, such as a credential it may no longer read.
const proved = ({ proof, proved_at, trouble }: Account) =>
  proof === "proved" ||
  (proof === "unreachable" && proved_at !== undefined && trouble === undefined);

/** Whether a call of this service would work with the account, as far as Connect knows. */
export const works = (account: Account, service: string) =>
  account.status === "connected" &&
  account.removing !== true &&
  account.site_blocked !== true &&
  account.services.includes(service) &&
  account.apis_off?.services.includes(service) !== true &&
  proved(account);
