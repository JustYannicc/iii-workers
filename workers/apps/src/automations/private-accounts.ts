// Which account an automation that reads mail and the like may read, by connect's id of it. The card and the
// steps have its name, which another account can get once this one is removed or renamed: so the id is
// kept when the person confirms, and the name has to be that account's still before each read.
import { getAccount, getAccountById } from "connect/contracts";
import { Effect, Predicate } from "effect";
import type { Schema } from "effect";
import { call } from "iii-effect";

import type { Definition } from "./definition.ts";
import type { NextCall } from "./next.ts";
import { inOwnName } from "./outside.ts";
import { accountsRead, isPrivateRead } from "./private-reads.ts";
import type { Run } from "./store.ts";
import { isObject } from "./values.ts";

/** `gmail::work`: a name counts within its service alone. */
const keyOf = (service: string, account: string) => `${service}::${account}`;

/** Where else connect keeps a service's accounts: a token for Jira is one of Atlassian's. */
const ALSO_IN = new Map([["jira", "atlassian-token"]]);

const askConnect = (service: string, account: string) =>
  call(getAccount, { account, service }, { timeout: "10 seconds" }).pipe(
    // A title the person gave it is not the name its mail and its events come under.
    Effect.map((found) =>
      found.account === account ? found.account_id : undefined
    ),
    Effect.catchTags({
      AccountNotFound: () => Effect.undefined,
      UnknownService: () => Effect.undefined,
    })
  );

/** What connect takes for a name at all. */
const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/u;

/** The id of the account a service has under this name now, in the order its worker looks. */
const idNow = (service: string, account: string) =>
  Effect.gen(function* findId() {
    if (!NAME.test(account)) {
      return;
    }
    const also = ALSO_IN.get(service);
    const own = yield* askConnect(service, account);
    return own === undefined && also !== undefined
      ? yield* askConnect(also, account)
      : own;
  });

/** The ids of the accounts a definition names, or why it may not be kept. */
export const findAccounts = (
  definition: Pick<Definition, "steps" | "trigger">
) =>
  Effect.gen(function* findIds() {
    const ids: Record<string, string> = {};
    const problems: string[] = [];
    for (const { names, of } of accountsRead(definition)) {
      for (const name of names) {
        const id = yield* idNow(of, name);
        if (id === undefined) {
          problems.push(
            `There is no account ${name} for ${of}: name it as connect::accounts::list has it in account.`
          );
        } else {
          ids[keyOf(of, name)] = id;
        }
      }
    }
    return { ids, problems };
  });

/** What became of a confirmed account: still that name's, another's or nobody's. */
type Found = "its" | "gone" | "unreadable";

/** Only whether it is still there: which account the run gets, connect says to the run's own call. */
const askById = (service: string, account: string, id: string) =>
  inOwnName(
    call(getAccountById, { account_id: id, service }, { timeout: "10 seconds" })
  ).pipe(
    Effect.map((found): Found => (found.account === account ? "its" : "gone")),
    Effect.catchTags({
      AccountsUnreadable: () => Effect.succeed<Found>("unreadable"),
      ExactAccountRefused: () => Effect.succeed<Found>("gone"),
      UnknownService: () => Effect.succeed<Found>("gone"),
    })
  );

const findById = (service: string, account: string, id: string) =>
  Effect.gen(function* findConfirmed() {
    const also = ALSO_IN.get(service);
    const own = yield* askById(service, account, id);
    return own === "gone" && also !== undefined
      ? yield* askById(also, account, id)
      : own;
  });

const NOT_ITS_ACCOUNT =
  "It was to read an account that is not connected, or not the one you confirmed for it. Nothing was read.";

type Verdict =
  | { readonly kind: "fine" }
  | { readonly kind: "refused"; readonly why: string }
  | { readonly kind: "unknown"; readonly why: string };

/** Whether a run may make this read: its account has to be the very one the person confirmed. */
export const judgeAccount = (
  { accounts = {} }: Run,
  { function: id, payload, title }: NextCall
) =>
  Effect.gen(function* checkAccount() {
    const fine: Verdict = { kind: "fine" };
    if (!isPrivateRead(id)) {
      return fine;
    }
    const service = id.split("::")[0] ?? "";
    const account: Schema.Json | undefined = isObject(payload)
      ? payload.account
      : undefined;
    const confirmed =
      Predicate.isString(account) &&
      Object.hasOwn(accounts, keyOf(service, account))
        ? accounts[keyOf(service, account)]
        : undefined;
    const found =
      !Predicate.isString(account) || confirmed === undefined
        ? "gone"
        : yield* findById(service, account, confirmed);
    if (found === "unreadable") {
      return {
        kind: "unknown",
        why: "The connected accounts cannot be read now.",
      } satisfies Verdict;
    }
    return found === "gone"
      ? ({
          kind: "refused",
          why: `${title}: ${NOT_ITS_ACCOUNT}`,
        } satisfies Verdict)
      : fine;
  });
