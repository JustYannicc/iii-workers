// The connected accounts as the sources of a page: each belongs to one GitLab, and what one of them sees
// is never asked of another GitLab.
import { createHash } from "node:crypto";

import { isServiceAccount, listAccounts } from "connect/contracts";
import { Effect } from "effect";
import { call } from "iii-effect";

import { ItemsFailed } from "../contracts/items-format.ts";
import { service } from "../service.ts";
import { keepOnly } from "./desk.ts";
import type { Who } from "./problems.ts";

/**
 * What a page calls it: the same after a restart, and another one when somebody else signs in under the
 * same name, so that nobody is given what the one before had read.
 */
const sourceOf = (site: string, person: string, account: string) =>
  createHash("sha256")
    .update(`${site.toLowerCase()}/${person}/${account}`)
    .digest("hex")
    .slice(0, 16);

export interface Account extends Who {
  /** Set while it waits for a person. */
  readonly failure?: ItemsFailed;
}

/** Every GitLab account, the default first. */
export const accounts = call(listAccounts, { service: service.id }).pipe(
  Effect.mapError(
    () =>
      new ItemsFailed({
        code: "unavailable",
        said: "The connected accounts could not be read just now.",
      })
  ),
  Effect.map(({ accounts: all }) =>
    all
      .filter(isServiceAccount)
      .filter((each) => each.services.includes(service.id))
      .toSorted((a, b) => Number(b.default) - Number(a.default))
      .flatMap((each): Account[] => {
        const { account, identity, sign_in_url, site, status } = each;
        if (site === undefined) {
          return [];
        }
        const who = {
          account,
          host: site.toLowerCase(),
          me: identity.name,
          source: sourceOf(site, identity.id, account),
        };
        return [
          status === "connected"
            ? who
            : {
                ...who,
                failure: new ItemsFailed({
                  account,
                  code: "not_signed_in",
                  said: `The GitLab account ${account} waits for a person to sign in again.`,
                  sign_in_url,
                  source: who.source,
                }),
              },
        ];
      })
  ),
  Effect.tap((all) =>
    keepOnly(
      new Set(
        all
          .filter(({ failure }) => failure === undefined)
          .map(({ source }) => source)
      )
    )
  )
);

/** The accounts that can be asked on a host. */
export const signedInOn = (all: readonly Account[], host: string) =>
  all.filter((each) => each.host === host && each.failure === undefined);
