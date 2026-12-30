// Which Atlassian account a call means: one a person signed in (suite.ts), or one that is an API
// token (token.ts). Connect keeps the two apart, since one suite has one kind of sign-in, so what a
// worker asks of its accounts is asked of both here. A name both have is the signed-in one, and
// the site lookup refuses a call that names it.
import {
  listAccounts,
  isServiceAccount,
  UnknownService,
} from "connect/contracts";
import type { Account } from "connect/contracts";
import { AccountNotFound } from "connect/service";
import type { defineService } from "connect/service";
import { Effect } from "effect";
import { call } from "iii-effect";

import { TOKEN_SERVICE } from "./suite.ts";
import { tokenAccounts } from "./token.ts";

type Kit = ReturnType<typeof defineService>;
type Row = typeof Account.Type;

/** Whether an account is an API token rather than a sign-in. */
export const isTokenAccount = ({ service }: Pick<Row, "service">) =>
  service === TOKEN_SERVICE;

const suiteOf = ({ id, service }: Pick<Kit, "id" | "service">) =>
  service.suite?.id ?? id;

const listedFor = (service: string) =>
  call(listAccounts, { service }).pipe(
    Effect.map(({ accounts }) =>
      accounts
        .filter(isServiceAccount)
        .filter((each) => isTokenAccount(each) === (service === TOKEN_SERVICE))
    )
  );

/** The accounts of the product's suite, whatever they have on, then those that are tokens. */
export const everyAccount = (kit: Pick<Kit, "id" | "service">) =>
  Effect.all([listedFor(suiteOf(kit)), listedFor(TOKEN_SERVICE)], {
    concurrency: "unbounded",
  }).pipe(Effect.map((both) => both.flat()));

/** The accounts with the product on: signed in with it, or a token, which serves every product. */
export const accountsOn = (kit: Pick<Kit, "id" | "service">) =>
  everyAccount(kit).pipe(
    Effect.map((rows) =>
      rows.filter(
        (each) => isTokenAccount(each) || each.services.includes(kit.id)
      )
    )
  );

/** The names of the accounts connected with the product on, as the kit's `connected` answers them. */
export const connectedNames = (kit: Pick<Kit, "connected">) =>
  Effect.all([kit.connected, tokenAccounts.connected]).pipe(
    Effect.map((both) => [...new Set(both.flat())])
  );

/** No account of either kind: every name there is, and the token's link when there is none. */
const neither = (missing: AccountNotFound, token: AccountNotFound) => {
  const said = {
    available: [...missing.available, ...token.available],
    service: missing.service,
    sign_in_url:
      missing.available.length === 0 ? token.sign_in_url : missing.sign_in_url,
  };
  return new AccountNotFound(
    missing.account === undefined ? said : { ...said, account: missing.account }
  );
};

/**
 * The account a call would use, as the kit's `find` answers it, and else the token of that name or
 * the default one. With no account at all, the link leads to where a token is pasted, which needs
 * no OAuth app.
 */
export const findAccount =
  (kit: Pick<Kit, "find">) => (account: string | undefined) =>
    kit.find(account).pipe(
      Effect.catchTag("AccountNotFound", (missing) =>
        tokenAccounts.find(account).pipe(
          Effect.catchTag("AccountNotFound", (token) =>
            Effect.fail(neither(missing, token))
          ),
          // Connect knows no such service: the worker that registers it does not run here.
          Effect.catchDefect((defect) =>
            defect instanceof UnknownService
              ? Effect.fail(missing)
              : Effect.die(defect)
          )
        )
      )
    );
